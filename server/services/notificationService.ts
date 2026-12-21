import { db } from '../db.ts';

export interface NotificationSettingsRecord {
  store_id: number;
  enable_low_stock: number;
  enable_out_of_stock: number;
  enable_expiry_soon: number;
  enable_expired: number;
  enable_unsold: number;
  enable_sale_completed: number;
  enable_return_completed: number;
  enable_print_failed: number;
  enable_backup_failed: number;
  low_stock_threshold_override: number;
  expiry_warning_days: number;
  unsold_days_threshold: number;
  updated_at: string;
}

export function getNotificationSettings(storeId: number): NotificationSettingsRecord {
  db.prepare(`INSERT OR IGNORE INTO notification_settings (store_id) VALUES (?)`).run(storeId);
  return db
    .prepare(`SELECT * FROM notification_settings WHERE store_id = ?`)
    .get(storeId) as unknown as NotificationSettingsRecord;
}

export function updateNotificationSettings(
  storeId: number,
  input: Partial<{
    enable_low_stock: boolean | number;
    enable_out_of_stock: boolean | number;
    enable_expiry_soon: boolean | number;
    enable_expired: boolean | number;
    enable_unsold: boolean | number;
    enable_sale_completed: boolean | number;
    enable_return_completed: boolean | number;
    enable_print_failed: boolean | number;
    enable_backup_failed: boolean | number;
    low_stock_threshold_override: number;
    expiry_warning_days: number;
    unsold_days_threshold: number;
  }>
): NotificationSettingsRecord {
  getNotificationSettings(storeId);
  db.prepare(
    `UPDATE notification_settings
     SET enable_low_stock = COALESCE(?, enable_low_stock),
         enable_out_of_stock = COALESCE(?, enable_out_of_stock),
         enable_expiry_soon = COALESCE(?, enable_expiry_soon),
         enable_expired = COALESCE(?, enable_expired),
         enable_unsold = COALESCE(?, enable_unsold),
         enable_sale_completed = COALESCE(?, enable_sale_completed),
         enable_return_completed = COALESCE(?, enable_return_completed),
         enable_print_failed = COALESCE(?, enable_print_failed),
         enable_backup_failed = COALESCE(?, enable_backup_failed),
         low_stock_threshold_override = COALESCE(?, low_stock_threshold_override),
         expiry_warning_days = COALESCE(?, expiry_warning_days),
         unsold_days_threshold = COALESCE(?, unsold_days_threshold),
         updated_at = datetime('now')
     WHERE store_id = ?`
  ).run(
    input.enable_low_stock !== undefined ? (input.enable_low_stock ? 1 : 0) : null,
    input.enable_out_of_stock !== undefined ? (input.enable_out_of_stock ? 1 : 0) : null,
    input.enable_expiry_soon !== undefined ? (input.enable_expiry_soon ? 1 : 0) : null,
    input.enable_expired !== undefined ? (input.enable_expired ? 1 : 0) : null,
    input.enable_unsold !== undefined ? (input.enable_unsold ? 1 : 0) : null,
    input.enable_sale_completed !== undefined ? (input.enable_sale_completed ? 1 : 0) : null,
    input.enable_return_completed !== undefined ? (input.enable_return_completed ? 1 : 0) : null,
    input.enable_print_failed !== undefined ? (input.enable_print_failed ? 1 : 0) : null,
    input.enable_backup_failed !== undefined ? (input.enable_backup_failed ? 1 : 0) : null,
    input.low_stock_threshold_override !== undefined
      ? Math.max(0, Number(input.low_stock_threshold_override) || 0)
      : null,
    input.expiry_warning_days !== undefined ? Math.max(1, Number(input.expiry_warning_days) || 60) : null,
    input.unsold_days_threshold !== undefined ? Math.max(1, Number(input.unsold_days_threshold) || 30) : null,
    storeId
  );
  return getNotificationSettings(storeId);
}

export function emitStoreNotification(
  storeId: number,
  systemType: 'food' | 'pharmacy',
  event: {
    eventKey: string;
    category: 'sale_completed' | 'return_completed' | 'print_failed' | 'backup_failed';
    title: string;
    message: string;
    severity?: 'info' | 'warning' | 'danger';
    entityType?: string;
    entityId?: string;
    targetTab?: string;
  }
): void {
  const cfg = getNotificationSettings(storeId);
  if (event.category === 'sale_completed' && !cfg.enable_sale_completed) return;
  if (event.category === 'return_completed' && !cfg.enable_return_completed) return;
  if (event.category === 'print_failed' && !cfg.enable_print_failed) return;
  if (event.category === 'backup_failed' && !cfg.enable_backup_failed) return;

  db.prepare(
    `INSERT OR IGNORE INTO notifications
     (store_id, system_type, event_key, category, title, message, severity, entity_type, entity_id, target_tab)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    storeId,
    systemType,
    event.eventKey,
    event.category,
    event.title,
    event.message,
    event.severity || 'info',
    event.entityType || '',
    event.entityId || '',
    event.targetTab || 'pos'
  );
}

function upsertConditionNotification(
  storeId: number,
  systemType: 'food' | 'pharmacy',
  params: {
    eventKey: string;
    category: string;
    title: string;
    message: string;
    severity: 'info' | 'warning' | 'danger';
    entityType: string;
    entityId: string;
    batchNumber?: string;
    expiryDate?: string;
    targetTab: string;
  }
): void {
  db.prepare(
    `INSERT INTO notifications
     (store_id, system_type, event_key, category, title, message, severity, entity_type, entity_id, batch_number, expiry_date, target_tab)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(store_id, event_key) DO UPDATE SET
       title = excluded.title,
       message = excluded.message,
       severity = excluded.severity`
  ).run(
    storeId,
    systemType,
    params.eventKey,
    params.category,
    params.title,
    params.message,
    params.severity,
    params.entityType,
    params.entityId,
    params.batchNumber || '',
    params.expiryDate || '',
    params.targetTab
  );
}

export function syncStoreNotifications(storeId: number, systemType: 'food' | 'pharmacy'): void {
  const cfg = getNotificationSettings(storeId);
  const todayIso = new Date().toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const activeEventKeys = new Set<string>();

  if (systemType === 'food') {
    const prods = db
      .prepare(
        `SELECT p.id, p.name, p.stock_qty, p.min_stock, p.expiry_date,
                MAX(CASE WHEN s.status = 'completed' THEN s.created_at ELSE NULL END) as last_sale_at,
                p.created_at
         FROM products p
         LEFT JOIN sale_items si ON si.product_id = p.id
         LEFT JOIN sales s ON s.id = si.sale_id AND s.store_id = p.store_id
         WHERE p.store_id = ? AND p.is_active = 1
         GROUP BY p.id`
      )
      .all(storeId) as Array<{
      id: number;
      name: string;
      stock_qty: number;
      min_stock: number;
      expiry_date: string | null;
      last_sale_at: string | null;
      created_at: string;
    }>;

    for (const p of prods) {
      const threshold = cfg.low_stock_threshold_override > 0 ? cfg.low_stock_threshold_override : p.min_stock;
      if (cfg.enable_out_of_stock && p.stock_qty <= 0) {
        const key = `food:out:${p.id}`;
        activeEventKeys.add(key);
        upsertConditionNotification(storeId, 'food', {
          eventKey: key,
          category: 'out_of_stock',
          title: `نفاد منتج: ${p.name}`,
          message: `الرصيد الحالي (${p.stock_qty}) — يرجى إعادة التوريد.`,
          severity: 'danger',
          entityType: 'product',
          entityId: String(p.id),
          targetTab: 'products',
        });
      } else if (cfg.enable_low_stock && p.stock_qty > 0 && p.stock_qty <= threshold) {
        const key = `food:low:${p.id}`;
        activeEventKeys.add(key);
        upsertConditionNotification(storeId, 'food', {
          eventKey: key,
          category: 'low_stock',
          title: `قرب نفاد: ${p.name}`,
          message: `الكمية المتبقية ${p.stock_qty} (الحد الأدنى ${threshold}).`,
          severity: 'warning',
          entityType: 'product',
          entityId: String(p.id),
          targetTab: 'products',
        });
      }

      if (p.expiry_date && p.stock_qty > 0) {
        const expMs = Date.parse(`${p.expiry_date.slice(0, 10)}T00:00:00Z`);
        if (!Number.isNaN(expMs)) {
          const days = Math.floor((expMs - todayMs) / 86_400_000);
          if (cfg.enable_expired && days < 0) {
            const key = `food:expired:${p.id}:${p.expiry_date}`;
            activeEventKeys.add(key);
            upsertConditionNotification(storeId, 'food', {
              eventKey: key,
              category: 'expired',
              title: `منتج منتهي الصلاحية: ${p.name}`,
              message: `انتهت الصلاحية بتاريخ ${p.expiry_date} (الكمية: ${p.stock_qty}).`,
              severity: 'danger',
              entityType: 'product',
              entityId: String(p.id),
              expiryDate: p.expiry_date,
              targetTab: 'inventory',
            });
          } else if (cfg.enable_expiry_soon && days >= 0 && days <= cfg.expiry_warning_days) {
            const key = `food:expiring:${p.id}:${p.expiry_date}`;
            activeEventKeys.add(key);
            upsertConditionNotification(storeId, 'food', {
              eventKey: key,
              category: 'expiry_soon',
              title: `قرب انتهاء صلاحية: ${p.name}`,
              message: `تنتهي الصلاحية خلال ${days} يوم (${p.expiry_date}).`,
              severity: 'warning',
              entityType: 'product',
              entityId: String(p.id),
              expiryDate: p.expiry_date,
              targetTab: 'inventory',
            });
          }
        }
      }

      if (cfg.enable_unsold && p.stock_qty > 0) {
        const refDate = p.last_sale_at || p.created_at;
        const refMs = Date.parse(refDate);
        if (!Number.isNaN(refMs)) {
          const unsoldDays = Math.floor((Date.now() - refMs) / 86_400_000);
          if (unsoldDays >= cfg.unsold_days_threshold) {
            const key = `food:unsold:${p.id}`;
            activeEventKeys.add(key);
            upsertConditionNotification(storeId, 'food', {
              eventKey: key,
              category: 'unsold',
              title: `صنف راكد: ${p.name}`,
              message: `لم يُبع منذ ${unsoldDays} يوم والكمية المتوفرة ${p.stock_qty}.`,
              severity: 'info',
              entityType: 'product',
              entityId: String(p.id),
              targetTab: 'reports',
            });
          }
        }
      }
    }
  } else {
    // PHARMACY: batch-level expiry tracking + drug valid stock tracking
    const drugs = db
      .prepare(
        `SELECT d.id, d.name, d.min_stock, d.created_at,
                COALESCE(SUM(CASE WHEN date(b.expiry_date) >= date(?) THEN b.quantity ELSE 0 END), 0) as valid_qty,
                MAX(CASE WHEN s.status = 'completed' THEN s.created_at ELSE NULL END) as last_sale_at
         FROM pharmacy_drugs d
         LEFT JOIN pharmacy_batches b ON b.drug_id = d.id AND b.store_id = d.store_id
         LEFT JOIN pharmacy_sale_items si ON si.drug_id = d.id
         LEFT JOIN pharmacy_sales s ON s.id = si.sale_id AND s.store_id = d.store_id
         WHERE d.store_id = ? AND d.is_active = 1
         GROUP BY d.id`
      )
      .all(todayIso, storeId) as Array<{
      id: number;
      name: string;
      min_stock: number;
      created_at: string;
      valid_qty: number;
      last_sale_at: string | null;
    }>;

    for (const d of drugs) {
      const threshold = cfg.low_stock_threshold_override > 0 ? cfg.low_stock_threshold_override : d.min_stock;
      if (cfg.enable_out_of_stock && d.valid_qty <= 0) {
        const key = `pharma:out:${d.id}`;
        activeEventKeys.add(key);
        upsertConditionNotification(storeId, 'pharmacy', {
          eventKey: key,
          category: 'out_of_stock',
          title: `نفاد دواء: ${d.name}`,
          message: `الرصيد الصالح المتاح يساوي 0 — يرجى التوريد أو مراجعة التشغيلات.`,
          severity: 'danger',
          entityType: 'pharmacy_drug',
          entityId: String(d.id),
          targetTab: 'drugs',
        });
      } else if (cfg.enable_low_stock && d.valid_qty > 0 && d.valid_qty <= threshold) {
        const key = `pharma:low:${d.id}`;
        activeEventKeys.add(key);
        upsertConditionNotification(storeId, 'pharmacy', {
          eventKey: key,
          category: 'low_stock',
          title: `انخفاض رصيد دواء: ${d.name}`,
          message: `الرصيد الصالح ${d.valid_qty} عبوة (الحد الأدنى ${threshold}).`,
          severity: 'warning',
          entityType: 'pharmacy_drug',
          entityId: String(d.id),
          targetTab: 'drugs',
        });
      }

      if (cfg.enable_unsold && d.valid_qty > 0) {
        const refDate = d.last_sale_at || d.created_at;
        const refMs = Date.parse(refDate);
        if (!Number.isNaN(refMs)) {
          const unsoldDays = Math.floor((Date.now() - refMs) / 86_400_000);
          if (unsoldDays >= cfg.unsold_days_threshold) {
            const key = `pharma:unsold:${d.id}`;
            activeEventKeys.add(key);
            upsertConditionNotification(storeId, 'pharmacy', {
              eventKey: key,
              category: 'unsold',
              title: `دواء راكد: ${d.name}`,
              message: `لم يُصرف منذ ${unsoldDays} يوم والرصيد الصالح ${d.valid_qty}.`,
              severity: 'info',
              entityType: 'pharmacy_drug',
              entityId: String(d.id),
              targetTab: 'reports',
            });
          }
        }
      }
    }

    // Batch-level checks (each batch triggers its own distinct notification if expiring/expired)
    const batches = db
      .prepare(
        `SELECT b.id as batch_id, b.drug_id, b.batch_number, b.expiry_date, b.quantity, d.name as drug_name
         FROM pharmacy_batches b
         JOIN pharmacy_drugs d ON d.id = b.drug_id
         WHERE b.store_id = ? AND d.is_active = 1 AND b.quantity > 0`
      )
      .all(storeId) as Array<{
      batch_id: number;
      drug_id: number;
      batch_number: string;
      expiry_date: string;
      quantity: number;
      drug_name: string;
    }>;

    for (const b of batches) {
      const expMs = Date.parse(`${b.expiry_date.slice(0, 10)}T00:00:00Z`);
      if (Number.isNaN(expMs)) continue;
      const days = Math.floor((expMs - todayMs) / 86_400_000);

      if (cfg.enable_expired && days < 0) {
        const key = `pharma:batch_expired:${b.batch_id}`;
        activeEventKeys.add(key);
        upsertConditionNotification(storeId, 'pharmacy', {
          eventKey: key,
          category: 'expired',
          title: `تشغيلة منتهية: ${b.drug_name}`,
          message: `تشغيلة (${b.batch_number}) انتهت بتاريخ ${b.expiry_date} — الكمية: ${b.quantity}.`,
          severity: 'danger',
          entityType: 'pharmacy_batch',
          entityId: String(b.drug_id),
          batchNumber: b.batch_number,
          expiryDate: b.expiry_date,
          targetTab: 'alerts',
        });
      } else if (cfg.enable_expiry_soon && days >= 0 && days <= cfg.expiry_warning_days) {
        const key = `pharma:batch_expiring:${b.batch_id}`;
        activeEventKeys.add(key);
        upsertConditionNotification(storeId, 'pharmacy', {
          eventKey: key,
          category: 'expiry_soon',
          title: `تشغيلة قريبة الانتهاء: ${b.drug_name}`,
          message: `تشغيلة (${b.batch_number}) تنتهي خلال ${days} يوم (${b.expiry_date}) — الكمية: ${b.quantity}.`,
          severity: 'warning',
          entityType: 'pharmacy_batch',
          entityId: String(b.drug_id),
          batchNumber: b.batch_number,
          expiryDate: b.expiry_date,
          targetTab: 'alerts',
        });
      }
    }
  }

  // Clean up stale stock/expiry notifications whose condition has resolved
  const conditionCategories = ['out_of_stock', 'low_stock', 'expiry_soon', 'expired', 'unsold'];
  const existingConditionRows = db
    .prepare(
      `SELECT id, event_key FROM notifications
       WHERE store_id = ? AND system_type = ? AND category IN (${conditionCategories.map(() => '?').join(',')})`
    )
    .all(storeId, systemType, ...conditionCategories) as Array<{ id: number; event_key: string }>;

  for (const row of existingConditionRows) {
    if (!activeEventKeys.has(row.event_key)) {
      db.prepare(`DELETE FROM notifications WHERE id = ?`).run(row.id);
    }
  }
}

export function listStoreNotifications(storeId: number, systemType: 'food' | 'pharmacy') {
  syncStoreNotifications(storeId, systemType);
  const items = db
    .prepare(
      `SELECT * FROM notifications
       WHERE store_id = ? AND system_type = ? AND is_dismissed = 0
       ORDER BY is_read ASC, id DESC
       LIMIT 100`
    )
    .all(storeId, systemType) as Array<Record<string, unknown>>;

  const unreadCount = items.filter((n) => Number(n.is_read) === 0).length;
  return { items, unreadCount };
}

export function markNotificationRead(storeId: number, notificationId?: number) {
  if (notificationId) {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND store_id = ?`).run(notificationId, storeId);
  } else {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE store_id = ? AND is_dismissed = 0`).run(storeId);
  }
}

export function dismissNotification(storeId: number, notificationId: number) {
  db.prepare(`UPDATE notifications SET is_dismissed = 1, is_read = 1 WHERE id = ? AND store_id = ?`).run(
    notificationId,
    storeId
  );
}
