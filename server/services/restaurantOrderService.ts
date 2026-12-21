import crypto from 'node:crypto';
import { db, withTransaction } from '../db.ts';
import { broadcastStoreEvent } from './realtimeService.ts';

export type RestaurantOrderStatus = 'new' | 'preparing' | 'ready' | 'delivered';

export const LIBYA_TIMEZONE = 'Africa/Tripoli';
export const KITCHEN_PARALLEL_CAPACITY = 3;
export const DEFAULT_ITEM_PREP_MINUTES = 10;

export interface RestaurantOrderInputItem {
  productId: number;
  productName: string;
  quantity: number;
  unitPrice: number;
  notes?: string;
}

export interface CreateRestaurantOrderInput {
  saleId?: number | null;
  invoiceNumber?: string;
  clientTxId?: string;
  tableOrLabel?: string;
  assignedChefId?: number | null;
  notes?: string;
  totalAmount?: number;
  items: RestaurantOrderInputItem[];
}

export interface KitchenEtaResult {
  estimatedWaitMinutes: number;
  estimatedPrepMinutes: number;
  estimatedDeliveryMinutes: number;
  estimatedReadyAt: string;
  activeOrdersCount: number;
  isApproximate: boolean;
  missingPrepCount: number;
  kitchenCapacity: number;
}

export function getLibyaDateString(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: LIBYA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function parseDbTimestamp(raw: unknown): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // SQLite datetime('now') produces 'YYYY-MM-DD HH:MM:SS' in UTC without trailing 'Z'
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed.replace(' ', 'T')}Z`);
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/** Schedule task durations on parallel stations (min-heap simulated via sorted small array) and return finish times. */
function scheduleParallelStations(initialLoads: number[], taskDurations: number[]): {
  loads: number[];
  maxFinish: number;
} {
  const loads = [...initialLoads];
  let maxFinish = loads.length > 0 ? Math.max(...loads) : 0;
  // Longest-processing-time-first gives tighter, realistic parallel kitchen scheduling
  const sorted = [...taskDurations].filter((d) => d > 0).sort((a, b) => b - a);
  for (const duration of sorted) {
    let minIdx = 0;
    for (let i = 1; i < loads.length; i++) {
      if (loads[i] < loads[minIdx]) minIdx = i;
    }
    loads[minIdx] = loads[minIdx] + duration;
    if (loads[minIdx] > maxFinish) maxFinish = loads[minIdx];
  }
  return { loads, maxFinish };
}

function resolveKitchenCapacity(storeId: number): number {
  const activeChefRow = db
    .prepare(`SELECT COUNT(*) as c FROM users WHERE store_id = ? AND role = 'chef' AND status = 'active'`)
    .get(storeId) as { c: number } | undefined;
  const chefCount = Number(activeChefRow?.c || 0);
  // Each active kitchen operates at least KITCHEN_PARALLEL_CAPACITY parallel stations; extra chefs expand capacity
  return Math.max(KITCHEN_PARALLEL_CAPACITY, chefCount * 2);
}

/**
 * Calculates parallel kitchen ETA using:
 * - Current line items' configured `prep_time_minutes` (with conservative approximate fallback if unset)
 * - Active non-completed orders (`status IN ('new', 'preparing')`) minus elapsed time since `received_at || created_at`
 * - Parallel station scheduling so concurrent dishes don't naively sum end-to-end
 */
export function calculateKitchenEta(
  storeId: number,
  items: Array<{ productId: number; quantity: number }>,
  now: Date = new Date(),
  overrideCapacity?: number
): KitchenEtaResult {
  const kitchenCapacity = Math.max(1, overrideCapacity ?? resolveKitchenCapacity(storeId));
  const nowMs = now.getTime();

  const productIds = Array.from(new Set(items.map((i) => Number(i.productId)).filter((id) => Number.isFinite(id) && id > 0)));
  const prepByProduct = new Map<number, number | null>();
  if (productIds.length > 0) {
    const placeholders = productIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT id, prep_time_minutes FROM products WHERE store_id = ? AND id IN (${placeholders})`)
      .all(storeId, ...productIds) as Array<{ id: number; prep_time_minutes: number | null }>;
    for (const row of rows) {
      const val = row.prep_time_minutes !== null && row.prep_time_minutes !== undefined ? Number(row.prep_time_minutes) : null;
      prepByProduct.set(Number(row.id), val && Number.isFinite(val) && val > 0 ? val : null);
    }
  }

  let missingPrepCount = 0;
  let configuredPrepCount = 0;
  const newOrderTasks: number[] = [];

  for (const item of items) {
    const qty = Math.max(1, Math.ceil(Number(item.quantity) || 1));
    const configured = prepByProduct.get(Number(item.productId)) ?? null;
    if (configured && configured > 0) {
      configuredPrepCount++;
      // Multiple identical units of the same meal share prep setup slightly (diminishing overhead after unit 1)
      for (let u = 0; u < Math.min(qty, 20); u++) {
        newOrderTasks.push(u === 0 ? configured : Math.max(1, configured * 0.65));
      }
      if (qty > 20) {
        newOrderTasks.push((qty - 20) * Math.max(1, configured * 0.5));
      }
    } else {
      missingPrepCount++;
      for (let u = 0; u < Math.min(qty, 20); u++) {
        newOrderTasks.push(u === 0 ? DEFAULT_ITEM_PREP_MINUTES : DEFAULT_ITEM_PREP_MINUTES * 0.5);
      }
    }
  }

  if (newOrderTasks.length === 0) {
    newOrderTasks.push(DEFAULT_ITEM_PREP_MINUTES);
    missingPrepCount = 1;
  }

  const soloSim = scheduleParallelStations(new Array(kitchenCapacity).fill(0), newOrderTasks);
  const estimatedPrepMinutes = Math.max(1, Math.ceil(soloSim.maxFinish));

  // Read strictly active orders ('new', 'preparing'). Exclude 'ready', 'delivered', 'cancelled'.
  const activeOrders = db
    .prepare(
      `SELECT id, estimated_prep_minutes, estimated_delivery_minutes, received_at, created_at
       FROM restaurant_orders
       WHERE store_id = ? AND status IN ('new', 'preparing')
       ORDER BY id ASC`
    )
    .all(storeId) as Array<{
    id: number;
    estimated_prep_minutes: number;
    estimated_delivery_minutes: number;
    received_at: string | null;
    created_at: string | null;
  }>;

  const remainingActiveLoads: number[] = [];
  for (const ord of activeOrders) {
    const basePrep = Math.max(
      1,
      Number(ord.estimated_prep_minutes || 0) || Number(ord.estimated_delivery_minutes || 0) || DEFAULT_ITEM_PREP_MINUTES
    );
    const startMs = parseDbTimestamp(ord.received_at) ?? parseDbTimestamp(ord.created_at) ?? nowMs;
    const elapsedMin = Math.max(0, (nowMs - startMs) / 60_000);
    const remaining = Math.max(0, basePrep - elapsedMin);
    if (remaining > 0.25) {
      remainingActiveLoads.push(remaining);
    }
  }

  const activeSim = scheduleParallelStations(new Array(kitchenCapacity).fill(0), remainingActiveLoads);
  const estimatedWaitMinutes = Math.max(0, Math.round(Math.min(...activeSim.loads)));

  const combinedSim = scheduleParallelStations(activeSim.loads, newOrderTasks);
  const estimatedDeliveryMinutes = Math.max(
    estimatedPrepMinutes,
    Math.ceil(combinedSim.maxFinish)
  );
  const estimatedReadyAt = new Date(nowMs + estimatedDeliveryMinutes * 60_000).toISOString();

  return {
    estimatedWaitMinutes,
    estimatedPrepMinutes,
    estimatedDeliveryMinutes,
    estimatedReadyAt,
    activeOrdersCount: activeOrders.length,
    isApproximate: missingPrepCount > 0 || configuredPrepCount === 0,
    missingPrepCount,
    kitchenCapacity,
  };
}

export function estimateRestaurantOrderEta(
  storeId: number,
  items: Array<{ productId: number; quantity: number }>
): KitchenEtaResult {
  return calculateKitchenEta(storeId, items || [], new Date());
}

/**
 * Atomically allocates the next daily sequential order number for a store in Libya timezone (`Africa/Tripoli`).
 * Must be called inside `withTransaction` (`BEGIN IMMEDIATE`) so concurrent cashiers never collide.
 */
function allocateNextDailyOrderNumberInTx(storeId: number, orderDate: string): number {
  db.prepare(
    `INSERT OR IGNORE INTO restaurant_daily_counters (store_id, order_date, last_seq)
     VALUES (?, ?, 0)`
  ).run(storeId, orderDate);
  db.prepare(
    `UPDATE restaurant_daily_counters
     SET last_seq = last_seq + 1
     WHERE store_id = ? AND order_date = ?`
  ).run(storeId, orderDate);
  const row = db
    .prepare(
      `SELECT last_seq FROM restaurant_daily_counters
       WHERE store_id = ? AND order_date = ?`
    )
    .get(storeId, orderDate) as { last_seq: number };
  return Number(row.last_seq);
}

function enrichOrderWithLiveRemaining(order: Record<string, unknown>, nowMs: number) {
  const status = String(order.status || 'new');
  const snapDelivery = Number(order.estimated_delivery_minutes || 0);
  const snapPrep = Number(order.estimated_prep_minutes || 0);
  if (status === 'ready' || status === 'delivered' || status === 'cancelled') {
    return { ...order, remaining_minutes: 0 };
  }
  const base = snapDelivery > 0 ? snapDelivery : snapPrep > 0 ? snapPrep : DEFAULT_ITEM_PREP_MINUTES;
  const startMs = parseDbTimestamp(order.created_at) ?? parseDbTimestamp(order.received_at) ?? nowMs;
  const elapsedMin = Math.max(0, (nowMs - startMs) / 60_000);
  const remainingMinutes = Math.max(0, Math.ceil(base - elapsedMin));
  return { ...order, remaining_minutes: remainingMinutes };
}

export function listStoreChefs(storeId: number) {
  return db
    .prepare(
      `SELECT id, store_id, name, email, phone, role, status, last_login_at, created_at
       FROM users
       WHERE store_id = ? AND role = 'chef'
       ORDER BY id ASC`
    )
    .all(storeId);
}

export function listRestaurantOrders(storeId: number, statusFilter?: string) {
  let sql = `SELECT * FROM restaurant_orders WHERE store_id = ?`;
  const params: Array<string | number> = [storeId];

  if (statusFilter && ['new', 'preparing', 'ready', 'delivered'].includes(statusFilter)) {
    sql += ` AND status = ?`;
    params.push(statusFilter);
  }
  sql += ` ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'preparing' THEN 1 WHEN 'ready' THEN 2 ELSE 3 END, id DESC LIMIT 150`;

  const orders = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  if (orders.length === 0) return [];

  const orderIds = orders.map((o) => Number(o.id));
  const placeholders = orderIds.map(() => '?').join(',');
  const items = db
    .prepare(`SELECT * FROM restaurant_order_items WHERE order_id IN (${placeholders}) ORDER BY id ASC`)
    .all(...orderIds) as Array<Record<string, unknown>>;

  const itemsByOrder = new Map<number, Array<Record<string, unknown>>>();
  for (const item of items) {
    const oid = Number(item.order_id);
    const arr = itemsByOrder.get(oid) ?? [];
    arr.push(item);
    itemsByOrder.set(oid, arr);
  }

  const nowMs = Date.now();
  return orders.map((o) => ({
    ...enrichOrderWithLiveRemaining(o, nowMs),
    items: itemsByOrder.get(Number(o.id)) ?? [],
  }));
}

export function getRestaurantOrderById(storeId: number, orderId: number) {
  const order = db
    .prepare(`SELECT * FROM restaurant_orders WHERE store_id = ? AND id = ?`)
    .get(storeId, orderId) as Record<string, unknown> | undefined;
  if (!order) return null;
  const items = db
    .prepare(`SELECT * FROM restaurant_order_items WHERE order_id = ? ORDER BY id ASC`)
    .all(orderId);
  return { ...enrichOrderWithLiveRemaining(order, Date.now()), items };
}

export function createRestaurantOrder(
  storeId: number,
  cashierUserId: number,
  cashierName: string,
  input: CreateRestaurantOrderInput,
  nowOverride?: Date
) {
  if (!input.items || input.items.length === 0) {
    throw new Error('لا يمكن إرسال طلب فارغ إلى المطبخ.');
  }

  const now = nowOverride ?? new Date();
  const orderDate = getLibyaDateString(now);
  const clientTxId = input.clientTxId?.trim() || crypto.randomUUID();

  const result = withTransaction(() => {
    const existing = db
      .prepare(`SELECT id FROM restaurant_orders WHERE store_id = ? AND client_tx_id = ?`)
      .get(storeId, clientTxId) as { id: number } | undefined;
    if (existing) {
      return { order: getRestaurantOrderById(storeId, existing.id), duplicate: true };
    }

    let chefId: number | null = input.assignedChefId ? Number(input.assignedChefId) : null;
    let chefName = '';

    if (!chefId) {
      const settingsRow = db
        .prepare(`SELECT restaurant_default_chef_id FROM store_settings WHERE store_id = ?`)
        .get(storeId) as { restaurant_default_chef_id?: number | null } | undefined;
      if (settingsRow?.restaurant_default_chef_id) {
        chefId = Number(settingsRow.restaurant_default_chef_id);
      }
    }

    if (chefId) {
      const chef = db
        .prepare(`SELECT id, name, status FROM users WHERE id = ? AND store_id = ? AND role = 'chef'`)
        .get(chefId, storeId) as { id: number; name: string; status: string } | undefined;
      if (chef && chef.status === 'active') {
        chefName = chef.name;
      } else {
        chefId = null;
      }
    }

    if (!chefId) {
      const activeChefs = db
        .prepare(`SELECT id, name FROM users WHERE store_id = ? AND role = 'chef' AND status = 'active' ORDER BY id ASC`)
        .all(storeId) as Array<{ id: number; name: string }>;
      if (activeChefs.length > 0) {
        const orderCount = (
          db.prepare(`SELECT COUNT(*) as c FROM restaurant_orders WHERE store_id = ?`).get(storeId) as { c: number }
        ).c;
        const picked = activeChefs[orderCount % activeChefs.length];
        chefId = picked.id;
        chefName = picked.name;
      }
    }

    // Calculate kitchen load & ETA snapshot BEFORE inserting this order
    const eta = calculateKitchenEta(
      storeId,
      input.items.map((it) => ({ productId: Number(it.productId), quantity: Number(it.quantity) })),
      now
    );

    // Atomic daily sequential order number scoped to store + Libya calendar day
    const dailySeq = allocateNextDailyOrderNumberInTx(storeId, orderDate);
    const orderNumber = String(dailySeq);
    const totalAmount =
      input.totalAmount !== undefined
        ? Number(input.totalAmount)
        : Number(input.items.reduce((s, it) => s + Number(it.unitPrice) * Number(it.quantity), 0).toFixed(2));

    const info = db
      .prepare(
        `INSERT INTO restaurant_orders
         (store_id, order_number, order_date, daily_order_number, sale_id, invoice_number, client_tx_id, table_or_label, status,
          assigned_chef_id, assigned_chef_name, notes, cashier_user_id, cashier_name, total_amount,
          estimated_wait_minutes, estimated_prep_minutes, estimated_delivery_minutes, estimated_ready_at, is_eta_approximate,
          created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        storeId,
        orderNumber,
        orderDate,
        dailySeq,
        input.saleId ?? null,
        input.invoiceNumber || orderNumber,
        clientTxId,
        input.tableOrLabel?.trim() || '',
        chefId,
        chefName,
        input.notes?.trim() || '',
        cashierUserId,
        cashierName,
        totalAmount,
        eta.estimatedWaitMinutes,
        eta.estimatedPrepMinutes,
        eta.estimatedDeliveryMinutes,
        eta.estimatedReadyAt,
        eta.isApproximate ? 1 : 0,
        now.toISOString(),
        now.toISOString()
      );

    const orderId = Number(info.lastInsertRowid);
    const insertItem = db.prepare(
      `INSERT INTO restaurant_order_items (order_id, product_id, product_name, quantity, unit_price, notes)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const item of input.items) {
      insertItem.run(
        orderId,
        Number(item.productId),
        String(item.productName || ''),
        Number(item.quantity),
        Number(item.unitPrice || 0),
        String(item.notes || '').trim()
      );
    }

    return { order: getRestaurantOrderById(storeId, orderId), duplicate: false };
  });

  if (result.order && !result.duplicate) {
    broadcastStoreEvent(storeId, 'order:created', { order: result.order });
  }

  return result.order;
}

export function updateRestaurantOrderStatus(
  storeId: number,
  actorUserId: number,
  actorName: string,
  actorRole: string,
  orderId: number,
  nextStatus: RestaurantOrderStatus
) {
  if (!['new', 'preparing', 'ready', 'delivered'].includes(nextStatus)) {
    throw new Error('حالة الطلب غير صالحة.');
  }

  const existing = db
    .prepare(`SELECT * FROM restaurant_orders WHERE store_id = ? AND id = ?`)
    .get(storeId, orderId) as Record<string, unknown> | undefined;
  if (!existing) {
    throw new Error('الطلب غير موجود.');
  }

  const updates: string[] = [`status = ?`, `updated_at = datetime('now')`];
  const params: Array<string | number | null> = [nextStatus];

  if (actorRole === 'chef') {
    updates.push(`assigned_chef_id = ?`, `assigned_chef_name = ?`);
    params.push(actorUserId, actorName);
  }

  if (nextStatus === 'preparing' && !existing.received_at) {
    updates.push(`received_at = datetime('now')`);
  }
  if (nextStatus === 'ready') {
    if (!existing.received_at) {
      updates.push(`received_at = datetime('now')`);
    }
    updates.push(`completed_at = datetime('now')`);
  }
  if (nextStatus === 'delivered') {
    updates.push(`delivered_at = datetime('now')`);
  }

  params.push(storeId, orderId);
  db.prepare(`UPDATE restaurant_orders SET ${updates.join(', ')} WHERE store_id = ? AND id = ?`).run(...params);

  const updated = getRestaurantOrderById(storeId, orderId);
  if (updated) {
    broadcastStoreEvent(storeId, 'order:updated', {
      order: updated,
      status: nextStatus,
      actorName,
    });
  }
  return updated;
}

export function assignRestaurantOrderChef(storeId: number, orderId: number, chefId: number) {
  const chef = db
    .prepare(`SELECT id, name, status FROM users WHERE id = ? AND store_id = ? AND role = 'chef'`)
    .get(chefId, storeId) as { id: number; name: string; status: string } | undefined;
  if (!chef || chef.status !== 'active') {
    throw new Error('حساب الشيف غير موجود أو غير نشط.');
  }
  db.prepare(
    `UPDATE restaurant_orders
     SET assigned_chef_id = ?, assigned_chef_name = ?, updated_at = datetime('now')
     WHERE store_id = ? AND id = ?`
  ).run(chef.id, chef.name, storeId, orderId);

  const updated = getRestaurantOrderById(storeId, orderId);
  if (updated) {
    broadcastStoreEvent(storeId, 'order:updated', { order: updated });
  }
  return updated;
}
