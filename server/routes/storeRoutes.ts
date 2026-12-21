import { Router } from 'express';
import { db } from '../db.ts';
import { requireActiveStore, requireAuth } from '../middleware/authMiddleware.ts';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.ts';
import { createStoreSubUser, updateStoreSubUserPermissions } from '../services/accountService.ts';
import {
  createItemWithBarcodeFromSettings,
  deleteBarcodeTemplate,
  generateStandaloneUniqueBarcode,
  listBarcodeTemplates,
  upsertBarcodeTemplate,
} from '../services/barcodeService.ts';
import {
  emitStoreNotification,
  dismissNotification,
  getNotificationSettings,
  listStoreNotifications,
  markNotificationRead,
  updateNotificationSettings,
} from '../services/notificationService.ts';
import {
  getStoreCashBalance,
  listFoodReturns,
  processFoodReturn,
} from '../services/returnsService.ts';
import {
  cancelSale,
  closeDay,
  createExpense,
  createHeldInvoice,
  createPurchase,
  createSale,
  deleteExpense,
  deleteHeldInvoice,
  deleteProduct,
  exportStoreBackup,
  getReportsSummary,
  listDailyClosings,
  listExpenses,
  listHeldInvoices,
  listInventoryMovements,
  listProducts,
  listPurchases,
  listSales,
  listSuppliers,
  performStocktake,
  recordSupplierPayment,
  restoreStoreBackup,
  upsertProduct,
  upsertSupplier,
} from '../services/foodBusinessService.ts';
import { processSyncBatch } from '../services/syncService.ts';
import {
  broadcastStoreEvent,
  getConnectedClientsCount,
  registerStoreStreamClient,
  removeStoreStreamClient,
} from '../services/realtimeService.ts';
import {
  assignRestaurantOrderChef,
  createRestaurantOrder,
  estimateRestaurantOrderEta,
  listRestaurantOrders,
  listStoreChefs,
  updateRestaurantOrderStatus,
  type RestaurantOrderStatus,
} from '../services/restaurantOrderService.ts';
import {
  deleteStoreMediaFile,
  sanitizeCashierVisualConfig,
  sanitizeProductImageUrl,
  saveStoreImageFromDataUrl,
} from '../services/mediaService.ts';

export const storeRouter = Router();

storeRouter.use(requireAuth, requireActiveStore);

function hasPerm(req: AuthenticatedRequest, key: string, defaultAllow = false): boolean {
  if (req.auth!.role === 'store_owner') return true;
  if (req.auth!.role === 'chef') return false;
  const val = req.auth!.permissions[key];
  return val === undefined ? defaultAllow : Boolean(val);
}

function requireNonPharmacy(req: AuthenticatedRequest, res: import('express').Response, next: import('express').NextFunction): void {
  const store = db
    .prepare(`SELECT system_type FROM stores WHERE id = ?`)
    .get(req.auth!.storeId!) as { system_type: string } | undefined;
  const requested = String(req.headers['x-active-module'] || '').trim().toLowerCase();
  const effectiveModule = requested || store?.system_type || '';
  if (!effectiveModule || effectiveModule === 'pharmacy') {
    res.status(403).json({ error: 'هذا المسار غير متاح لحسابات منظومة الصيدليات. استخدم مسار الصيدلية.' });
    return;
  }
  if (!req.auth!.allowedModules.includes(effectiveModule)) {
    res.status(403).json({ error: 'ليست لديك صلاحية للوصول إلى هذه المنظومة.' });
    return;
  }
  next();
}

function requireRestaurantModule(req: AuthenticatedRequest, res: import('express').Response, next: import('express').NextFunction): void {
  if (!req.auth!.allowedModules.includes('restaurant')) {
    res.status(403).json({ error: 'ليست لديك صلاحية للوصول إلى منظومة المطاعم وطلبات المطبخ.' });
    return;
  }
  next();
}

// Products
storeRouter.get('/products', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  res.json(listProducts(req.auth!.storeId!));
});

storeRouter.post('/products', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'products', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية إضافة المنتجات.' });
    return;
  }
  try {
    const product = upsertProduct(req.auth!.storeId!, req.auth!.userId, {
      ...req.body,
      image_url: sanitizeProductImageUrl(req.body?.image_url, req.auth!.storeId!),
    });
    res.status(201).json(product);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ المنتج.' });
  }
});

storeRouter.put('/products/:id', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'products', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل المنتجات.' });
    return;
  }
  try {
    const product = upsertProduct(req.auth!.storeId!, req.auth!.userId, {
      ...req.body,
      id: Number(req.params.id),
      image_url:
        req.body?.image_url !== undefined
          ? sanitizeProductImageUrl(req.body.image_url, req.auth!.storeId!)
          : undefined,
    });
    res.json(product);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث المنتج.' });
  }
});

storeRouter.delete('/products/:id', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'products', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف المنتجات.' });
    return;
  }
  const deleted = deleteProduct(req.auth!.storeId!, req.auth!.userId, Number(req.params.id));
  if (!deleted) {
    res.status(404).json({ error: 'المنتج غير موجود في هذا المحل.' });
    return;
  }
  res.json({ success: true });
});

// Sales / POS
storeRouter.get('/sales', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'pos', true) && !hasPerm(req, 'reports', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض المبيعات.' });
    return;
  }
  const search = String(req.query.search || '');
  const date = String(req.query.date || '');
  res.json(listSales(req.auth!.storeId!, search, date));
});

storeRouter.post('/sales', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'pos', true)) {
    res.status(403).json({ error: 'لا تملك صلاحية إتمام البيع في الكاشير.' });
    return;
  }
  try {
    const sale = createSale(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(sale);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إتمام البيع.' });
  }
});

storeRouter.post('/sales/:id/cancel', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  try {
    if (!hasPerm(req, 'cancelSale', false)) {
      res.status(403).json({ error: 'لا تملك صلاحية إلغاء الفواتير.' });
      return;
    }
    const result = cancelSale(req.auth!.storeId!, req.auth!.userId, Number(req.params.id), req.body.reason || '');
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إلغاء الفاتورة.' });
  }
});

// Real-time SSE stream for multi-device sync & instant Restaurant Chef notifications
storeRouter.get('/stream', (req: AuthenticatedRequest, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const storeId = req.auth!.storeId!;
  const client = registerStoreStreamClient(storeId, req.auth!.userId, req.auth!.role, res);

  res.write(
    `event: connected\ndata: ${JSON.stringify({
      storeId,
      connectedDevices: getConnectedClientsCount(storeId),
      serverTime: new Date().toISOString(),
    })}\n\n`
  );

  const keepAlive = setInterval(() => {
    try {
      res.write(`: ping\n\n`);
    } catch {
      clearInterval(keepAlive);
      removeStoreStreamClient(client);
    }
  }, 25_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    removeStoreStreamClient(client);
  });
});

// Multi-device registration & status
storeRouter.get('/devices', (req: AuthenticatedRequest, res) => {
  const storeId = req.auth!.storeId!;
  const devices = db
    .prepare(
      `SELECT id, device_id, device_name, user_id, user_name, last_seen_at, created_at
       FROM store_devices
       WHERE store_id = ?
       ORDER BY last_seen_at DESC
       LIMIT 30`
    )
    .all(storeId);
  res.json({ devices, connectedClients: getConnectedClientsCount(storeId) });
});

storeRouter.post('/devices/heartbeat', (req: AuthenticatedRequest, res) => {
  const storeId = req.auth!.storeId!;
  const { deviceId, deviceName } = req.body as { deviceId?: string; deviceName?: string };
  const cleanId = (deviceId || '').trim();
  if (!cleanId) {
    res.status(400).json({ error: 'معرف الجهاز مطلوب.' });
    return;
  }
  const cleanName = (deviceName || 'جهاز كاشير').trim().slice(0, 80);
  db.prepare(
    `INSERT INTO store_devices (store_id, device_id, device_name, user_id, user_name, last_seen_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(store_id, device_id) DO UPDATE SET
       device_name = excluded.device_name,
       user_id = excluded.user_id,
       user_name = excluded.user_name,
       last_seen_at = datetime('now')`
  ).run(storeId, cleanId, cleanName, req.auth!.userId, req.auth!.name);

  res.json({
    ok: true,
    connectedClients: getConnectedClientsCount(storeId),
    serverTime: new Date().toISOString(),
  });
});

// Held Invoices
storeRouter.get('/held-invoices', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'pos', true)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض الفواتير المعلقة.' });
    return;
  }
  res.json(listHeldInvoices(req.auth!.storeId!));
});

storeRouter.post('/held-invoices', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'pos', true)) {
    res.status(403).json({ error: 'لا تملك صلاحية تعليق الفواتير.' });
    return;
  }
  const { label, items, totalAmount } = req.body as { label: string; items: unknown[]; totalAmount: number };
  const held = createHeldInvoice(req.auth!.storeId!, req.auth!.userId, label, items || [], Number(totalAmount) || 0);
  broadcastStoreEvent(req.auth!.storeId!, 'held:updated', { action: 'create' });
  res.status(201).json(held);
});

storeRouter.delete('/held-invoices/:id', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'pos', true)) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف أو استرجاع الفواتير المعلقة.' });
    return;
  }
  deleteHeldInvoice(req.auth!.storeId!, Number(req.params.id));
  broadcastStoreEvent(req.auth!.storeId!, 'held:updated', { action: 'delete' });
  res.json({ success: true });
});

// Restaurant Chefs & Real-Time Kitchen Orders
storeRouter.get('/chefs', requireNonPharmacy, requireRestaurantModule, (req: AuthenticatedRequest, res) => {
  res.json(listStoreChefs(req.auth!.storeId!));
});

storeRouter.get('/orders', requireNonPharmacy, requireRestaurantModule, (req: AuthenticatedRequest, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  res.json(listRestaurantOrders(req.auth!.storeId!, status));
});

storeRouter.post('/orders/estimate', requireNonPharmacy, requireRestaurantModule, (req: AuthenticatedRequest, res) => {
  try {
    const items = Array.isArray(req.body?.items)
      ? (req.body.items as Array<{ productId: number; quantity: number }>)
      : [];
    const eta = estimateRestaurantOrderEta(req.auth!.storeId!, items);
    res.json(eta);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حساب الوقت المتوقع.' });
  }
});

storeRouter.post('/orders', requireNonPharmacy, requireRestaurantModule, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'pos', true)) {
    res.status(403).json({ error: 'لا تملك صلاحية إرسال الطلبات إلى المطبخ.' });
    return;
  }
  try {
    const order = createRestaurantOrder(req.auth!.storeId!, req.auth!.userId, req.auth!.name, req.body);
    res.status(201).json(order);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إرسال الطلب إلى الشيف.' });
  }
});

storeRouter.patch('/orders/:id/status', requireNonPharmacy, requireRestaurantModule, (req: AuthenticatedRequest, res) => {
  try {
    const { status } = req.body as { status: RestaurantOrderStatus };
    const updated = updateRestaurantOrderStatus(
      req.auth!.storeId!,
      req.auth!.userId,
      req.auth!.name,
      req.auth!.role,
      Number(req.params.id),
      status
    );
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث حالة الطلب.' });
  }
});

storeRouter.patch('/orders/:id/assign', requireNonPharmacy, requireRestaurantModule, (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.settings && !req.auth!.permissions.pos) {
      res.status(403).json({ error: 'لا تملك صلاحية تعيين الشيف للطلب.' });
      return;
    }
    const { chefId } = req.body as { chefId: number };
    const updated = assignRestaurantOrderChef(req.auth!.storeId!, Number(req.params.id), Number(chefId));
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تعيين الشيف.' });
  }
});

// Suppliers
storeRouter.get('/suppliers', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'suppliers', false) && !hasPerm(req, 'products', false) && !hasPerm(req, 'purchases', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض الموردين.' });
    return;
  }
  res.json(listSuppliers(req.auth!.storeId!));
});

storeRouter.post('/suppliers', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'suppliers', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية إدارة الموردين.' });
    return;
  }
  try {
    res.status(201).json(upsertSupplier(req.auth!.storeId!, req.auth!.userId, req.body));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ المورد.' });
  }
});

storeRouter.put('/suppliers/:id', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'suppliers', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل الموردين.' });
    return;
  }
  try {
    res.json(upsertSupplier(req.auth!.storeId!, req.auth!.userId, { ...req.body, id: Number(req.params.id) }));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث المورد.' });
  }
});

storeRouter.post('/suppliers/:id/payments', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'suppliers', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية تسجيل دفعات الموردين.' });
    return;
  }
  try {
    const result = recordSupplierPayment(req.auth!.storeId!, req.auth!.userId, {
      supplierId: Number(req.params.id),
      amount: Number(req.body.amount),
      paymentMethod: req.body.paymentMethod,
      notes: req.body.notes,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تسجيل الدفعة.' });
  }
});

// Purchases
storeRouter.get('/purchases', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'purchases', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض المشتريات.' });
    return;
  }
  res.json(listPurchases(req.auth!.storeId!));
});

storeRouter.post('/purchases', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'purchases', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية إضافة المشتريات.' });
    return;
  }
  try {
    const purchase = createPurchase(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(purchase);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ فاتورة الشراء.' });
  }
});

// Inventory & Stocktakes
storeRouter.get('/inventory/movements', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'inventory', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض حركة المخزون.' });
    return;
  }
  res.json(listInventoryMovements(req.auth!.storeId!));
});

storeRouter.get('/inventory/stocktakes', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'inventory', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض الجرد.' });
    return;
  }
  res.json(
    db
      .prepare(`SELECT * FROM stocktakes WHERE store_id = ? ORDER BY id DESC LIMIT 50`)
      .all(req.auth!.storeId!)
  );
});

storeRouter.post('/inventory/stocktakes', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'inventory', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية تنفيذ الجرد الفعلي.' });
    return;
  }
  try {
    const result = performStocktake(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ الجرد الفعلي.' });
  }
});

// Expenses
storeRouter.get('/expenses', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'expenses', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض المصروفات.' });
    return;
  }
  res.json(listExpenses(req.auth!.storeId!));
});

storeRouter.post('/expenses', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'expenses', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية إضافة المصروفات.' });
    return;
  }
  try {
    res.status(201).json(createExpense(req.auth!.storeId!, req.auth!.userId, req.body));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إضافة المصروف.' });
  }
});

storeRouter.delete('/expenses/:id', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'expenses', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف المصروفات.' });
    return;
  }
  deleteExpense(req.auth!.storeId!, req.auth!.userId, Number(req.params.id));
  res.json({ success: true });
});

// Reports & Daily Closing
storeRouter.get('/reports', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'reports', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض التقارير والأرباح.' });
    return;
  }
  const periodParam = String(req.query.period || 'daily');
  const period =
    periodParam === 'weekly' || periodParam === 'monthly' || periodParam === 'yearly'
      ? periodParam
      : 'daily';
  res.json(getReportsSummary(req.auth!.storeId!, period));
});

storeRouter.get('/daily-closings', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'reports', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض إقفال اليوم.' });
    return;
  }
  res.json(listDailyClosings(req.auth!.storeId!));
});

storeRouter.post('/daily-closings', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'reports', false)) {
    res.status(403).json({ error: 'لا تملك صلاحية تنفيذ إقفال اليوم.' });
    return;
  }
  res.status(201).json(closeDay(req.auth!.storeId!, req.auth!.userId, req.body.notes || ''));
});

// Settings & Sub-users (shared with Pharmacy for theme/window settings)
storeRouter.get('/settings', (req: AuthenticatedRequest, res) => {
  const settings = db
    .prepare(`SELECT * FROM store_settings WHERE store_id = ?`)
    .get(req.auth!.storeId!);
  const canSeeUsers = req.auth!.role === 'store_owner' || Boolean(req.auth!.permissions.settings);
  const users = canSeeUsers
    ? db
        .prepare(
          `SELECT id, name, email, phone, role, permissions_json, status, last_login_at, created_at
           FROM users WHERE store_id = ? ORDER BY id ASC`
        )
        .all(req.auth!.storeId!)
    : [];
  res.json({ settings, users });
});

storeRouter.put('/settings', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.settings) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل الإعدادات.' });
    return;
  }
  const b = req.body as {
    shop_name?: string;
    logo_data_url?: string;
    phone?: string;
    address?: string;
    currency?: string;
    printer_name?: string;
    receipt_size?: string;
    auto_print_enabled?: boolean | number;
    barcode_prefix?: string;
    auto_barcode_enabled?: boolean | number;
    show_manual_products_in_pos?: boolean | number;
    auto_backup_enabled?: boolean | number;
    backup_interval_hours?: number;
    theme_id?: string;
    theme_primary_color?: string;
    theme_accent_color?: string;
    theme_bg_color?: string;
    theme_surface_color?: string;
    manual_panel_position?: string;
    manual_panel_size?: string;
    cashier_layouts_json?: string;
    cashier_visual_config_json?: string;
    clothing_attributes_mode?: string;
    restaurant_default_chef_id?: number | null;
  };
  const safePosition =
    b.manual_panel_position && ['bottom', 'right', 'left'].includes(b.manual_panel_position)
      ? b.manual_panel_position
      : null;
  const safeSize =
    b.manual_panel_size && ['compact', 'medium', 'large', 'fullscreen'].includes(b.manual_panel_size)
      ? b.manual_panel_size
      : null;
  const safeClothingMode =
    b.clothing_attributes_mode && ['both', 'color_only', 'size_only', 'none'].includes(b.clothing_attributes_mode)
      ? b.clothing_attributes_mode
      : null;

  let safeLayoutsJson: string | null = null;
  if (typeof b.cashier_layouts_json === 'string') {
    try {
      const parsed = JSON.parse(b.cashier_layouts_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const sanitized: Record<string, { position: string; size: string }> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (!v || typeof v !== 'object') continue;
          const entry = v as { position?: unknown; size?: unknown };
          const pos = typeof entry.position === 'string' && ['bottom', 'right', 'left'].includes(entry.position)
            ? entry.position
            : 'bottom';
          const sz = typeof entry.size === 'string' && ['compact', 'medium', 'large'].includes(entry.size)
            ? entry.size
            : entry.size === 'fullscreen'
              ? 'large'
              : 'medium';
          sanitized[String(k).slice(0, 80)] = { position: pos, size: sz };
        }
        safeLayoutsJson = JSON.stringify(sanitized);
      }
    } catch {
      safeLayoutsJson = null;
    }
  }

  let safeVisualConfigJson: string | null = null;
  if (typeof b.cashier_visual_config_json === 'string') {
    safeVisualConfigJson = sanitizeCashierVisualConfig(b.cashier_visual_config_json, req.auth!.storeId!);
  }

  db.prepare(
    `UPDATE store_settings
     SET shop_name = COALESCE(?, shop_name),
         logo_data_url = COALESCE(?, logo_data_url),
         phone = COALESCE(?, phone),
         address = COALESCE(?, address),
         currency = COALESCE(?, currency),
         printer_name = COALESCE(?, printer_name),
         receipt_size = COALESCE(?, receipt_size),
         auto_print_enabled = COALESCE(?, auto_print_enabled),
         barcode_prefix = COALESCE(?, barcode_prefix),
         auto_barcode_enabled = COALESCE(?, auto_barcode_enabled),
         show_manual_products_in_pos = COALESCE(?, show_manual_products_in_pos),
         auto_backup_enabled = COALESCE(?, auto_backup_enabled),
         backup_interval_hours = COALESCE(?, backup_interval_hours),
         theme_id = COALESCE(?, theme_id),
         theme_primary_color = COALESCE(?, theme_primary_color),
         theme_accent_color = COALESCE(?, theme_accent_color),
         theme_bg_color = COALESCE(?, theme_bg_color),
         theme_surface_color = COALESCE(?, theme_surface_color),
         manual_panel_position = COALESCE(?, manual_panel_position),
         manual_panel_size = COALESCE(?, manual_panel_size),
         cashier_layouts_json = COALESCE(?, cashier_layouts_json),
         cashier_visual_config_json = COALESCE(?, cashier_visual_config_json),
         clothing_attributes_mode = COALESCE(?, clothing_attributes_mode),
         restaurant_default_chef_id = CASE WHEN ? THEN ? ELSE restaurant_default_chef_id END,
         updated_at = datetime('now')
     WHERE store_id = ?`
  ).run(
    b.shop_name ?? null,
    b.logo_data_url ?? null,
    b.phone ?? null,
    b.address ?? null,
    b.currency ?? null,
    b.printer_name ?? null,
    b.receipt_size ?? null,
    b.auto_print_enabled !== undefined ? (b.auto_print_enabled ? 1 : 0) : null,
    b.barcode_prefix ?? null,
    b.auto_barcode_enabled !== undefined ? (b.auto_barcode_enabled ? 1 : 0) : null,
    b.show_manual_products_in_pos !== undefined ? (b.show_manual_products_in_pos ? 1 : 0) : null,
    b.auto_backup_enabled !== undefined ? (b.auto_backup_enabled ? 1 : 0) : null,
    b.backup_interval_hours !== undefined ? Number(b.backup_interval_hours) : null,
    b.theme_id ?? null,
    b.theme_primary_color ?? null,
    b.theme_accent_color ?? null,
    b.theme_bg_color ?? null,
    b.theme_surface_color ?? null,
    safePosition,
    safeSize,
    safeLayoutsJson,
    safeVisualConfigJson,
    safeClothingMode,
    b.restaurant_default_chef_id !== undefined ? 1 : 0,
    b.restaurant_default_chef_id !== undefined && b.restaurant_default_chef_id !== null
      ? Number(b.restaurant_default_chef_id)
      : null,
    req.auth!.storeId!
  );
  const updatedSettings = db.prepare(`SELECT * FROM store_settings WHERE store_id = ?`).get(req.auth!.storeId!);
  broadcastStoreEvent(req.auth!.storeId!, 'settings:updated', {});
  res.json(updatedSettings);
});

// Durable store media upload/delete (shared across modules including Pharmacy logo)
storeRouter.post('/media/upload', (req: AuthenticatedRequest, res) => {
  if (
    req.auth!.role !== 'store_owner' &&
    !hasPerm(req, 'products', false) &&
    !hasPerm(req, 'settings', false)
  ) {
    res.status(403).json({ error: 'لا تملك صلاحية رفع الصور.' });
    return;
  }
  try {
    const dataUrl = String(req.body?.dataUrl || '');
    const saved = saveStoreImageFromDataUrl(req.auth!.storeId!, dataUrl);
    res.status(201).json(saved);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر رفع الصورة.' });
  }
});

storeRouter.delete('/media', (req: AuthenticatedRequest, res) => {
  if (
    req.auth!.role !== 'store_owner' &&
    !hasPerm(req, 'products', false) &&
    !hasPerm(req, 'settings', false)
  ) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف الصور.' });
    return;
  }
  try {
    const target = String(req.body?.url || req.query?.url || '');
    if (!target) {
      res.status(400).json({ error: 'مسار الصورة مطلوب.' });
      return;
    }
    const deleted = deleteStoreMediaFile(req.auth!.storeId!, target);
    res.json({ success: true, deleted });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'تعذر حذف الصورة.' });
  }
});

storeRouter.post('/users', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner') {
      res.status(403).json({ error: 'إضافة الموظفين متاحة لمالك المحل فقط.' });
      return;
    }
    const created = createStoreSubUser(req.auth!.storeId!, req.body, req.auth!.userId);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إضافة الموظف.' });
  }
});

storeRouter.put('/users/:id/permissions', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner') {
      res.status(403).json({ error: 'تعديل الصلاحيات متاح لمالك المحل فقط.' });
      return;
    }
    const updated = updateStoreSubUserPermissions(
      req.auth!.storeId!,
      Number(req.params.id),
      req.body.permissions || {}
    );
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث الصلاحيات.' });
  }
});

storeRouter.patch('/users/:id/status', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner') {
    res.status(403).json({ error: 'صلاحية مالك المحل مطلوبة.' });
    return;
  }
  const { status } = req.body as { status: 'active' | 'suspended' };
  db.prepare(`UPDATE users SET status = ? WHERE id = ? AND store_id = ? AND role != 'store_owner'`).run(
    status,
    Number(req.params.id),
    req.auth!.storeId!
  );
  res.json({ success: true });
});

// Code 128 Barcode Generation & Label Templates
storeRouter.post('/barcodes/generate', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && req.auth!.permissions.barcodes === false && req.auth!.permissions.products === false) {
      res.status(403).json({ error: 'لا تملك صلاحية توليد الباركود.' });
      return;
    }
    const prefix = typeof req.body?.prefix === 'string' ? req.body.prefix : undefined;
    const barcode = generateStandaloneUniqueBarcode(req.auth!.storeId!, 'food', prefix);
    res.json({ barcode });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر توليد الباركود.' });
  }
});

storeRouter.post('/barcodes/create-item', (req: AuthenticatedRequest, res) => {
  try {
    if (
      req.auth!.role !== 'store_owner' &&
      req.auth!.permissions.barcodes === false &&
      req.auth!.permissions.settings === false &&
      req.auth!.permissions.products === false
    ) {
      res.status(403).json({ error: 'لا تملك صلاحية إنشاء منتج وباركود.' });
      return;
    }
    const result = createItemWithBarcodeFromSettings(req.auth!.storeId!, req.auth!.userId, 'food', req.body);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إنشاء المنتج والباركود.' });
  }
});

storeRouter.get('/barcode-templates', (req: AuthenticatedRequest, res) => {
  res.json(listBarcodeTemplates(req.auth!.storeId!));
});

storeRouter.post('/barcode-templates', (req: AuthenticatedRequest, res) => {
  try {
    if (
      req.auth!.role !== 'store_owner' &&
      req.auth!.permissions.barcodes === false &&
      req.auth!.permissions.settings === false
    ) {
      res.status(403).json({ error: 'لا تملك صلاحية تعديل قوالب الملصقات.' });
      return;
    }
    const saved = upsertBarcodeTemplate(req.auth!.storeId!, req.body);
    res.status(201).json(saved);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ القالب.' });
  }
});

storeRouter.delete('/barcode-templates/:id', (req: AuthenticatedRequest, res) => {
  try {
    if (
      req.auth!.role !== 'store_owner' &&
      req.auth!.permissions.barcodes === false &&
      req.auth!.permissions.settings === false
    ) {
      res.status(403).json({ error: 'لا تملك صلاحية حذف قوالب الملصقات.' });
      return;
    }
    deleteBarcodeTemplate(req.auth!.storeId!, Number(req.params.id));
    res.json({ success: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حذف القالب.' });
  }
});

// Fast Returns & Cash Drawer
storeRouter.get('/cash-balance', (req: AuthenticatedRequest, res) => {
  res.json({ cashBalance: getStoreCashBalance(req.auth!.storeId!, 'food') });
});

storeRouter.get('/returns', (req: AuthenticatedRequest, res) => {
  const search = String(req.query.search || '');
  const date = String(req.query.date || '');
  res.json(listFoodReturns(req.auth!.storeId!, search, date));
});

storeRouter.post('/returns', (req: AuthenticatedRequest, res) => {
  try {
    const canReturn =
      req.auth!.role === 'store_owner' ||
      (req.auth!.permissions.returns !== undefined
        ? Boolean(req.auth!.permissions.returns)
        : req.auth!.permissions.pos !== false);
    if (!canReturn) {
      res.status(403).json({ error: 'لا تملك صلاحية تنفيذ المرتجعات.' });
      return;
    }
    const result = processFoodReturn(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ المرتجع.' });
  }
});

// Notifications Center
storeRouter.get('/notifications', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && req.auth!.permissions.notifications === false) {
    res.json({ items: [], unreadCount: 0 });
    return;
  }
  res.json(listStoreNotifications(req.auth!.storeId!, 'food'));
});

storeRouter.patch('/notifications/:id/read', (req: AuthenticatedRequest, res) => {
  markNotificationRead(req.auth!.storeId!, Number(req.params.id));
  res.json({ success: true });
});

storeRouter.post('/notifications/read-all', (req: AuthenticatedRequest, res) => {
  markNotificationRead(req.auth!.storeId!);
  res.json({ success: true });
});

storeRouter.patch('/notifications/:id/dismiss', (req: AuthenticatedRequest, res) => {
  dismissNotification(req.auth!.storeId!, Number(req.params.id));
  res.json({ success: true });
});

storeRouter.post('/notifications/event', (req: AuthenticatedRequest, res) => {
  const { category, title, message, severity, targetTab } = req.body as {
    category: 'print_failed' | 'backup_failed';
    title?: string;
    message?: string;
    severity?: 'info' | 'warning' | 'danger';
    targetTab?: string;
  };
  if (category === 'print_failed' || category === 'backup_failed') {
    emitStoreNotification(req.auth!.storeId!, 'food', {
      eventKey: `food:${category}:${Date.now()}`,
      category,
      title: title || (category === 'print_failed' ? 'فشل الطباعة' : 'فشل النسخ الاحتياطي'),
      message: message || 'يرجى التحقق من الجهاز المتصل.',
      severity: severity || 'danger',
      targetTab: targetTab || 'settings',
    });
  }
  res.json({ success: true });
});

storeRouter.get('/notifications/settings', (req: AuthenticatedRequest, res) => {
  res.json(getNotificationSettings(req.auth!.storeId!));
});

storeRouter.put('/notifications/settings', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.settings) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل إعدادات الإشعارات.' });
    return;
  }
  res.json(updateNotificationSettings(req.auth!.storeId!, req.body));
});

// Backup & Restore
storeRouter.get('/backup/export', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.settings) {
    res.status(403).json({ error: 'تصدير النسخة الاحتياطية متاح لمالك المحل أو صلاحية الإعدادات فقط.' });
    return;
  }
  res.json(exportStoreBackup(req.auth!.storeId!));
});

storeRouter.post('/backup/restore', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner') {
      res.status(403).json({ error: 'استعادة النسخة الاحتياطية متاحة لمالك المحل فقط.' });
      return;
    }
    const result = restoreStoreBackup(req.auth!.storeId!, req.auth!.userId, req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'فشل استعادة النسخة الاحتياطية.' });
  }
});

// Offline Sync
storeRouter.post('/sync', requireNonPharmacy, (req: AuthenticatedRequest, res) => {
  if (!hasPerm(req, 'pos', true)) {
    res.status(403).json({ error: 'لا تملك صلاحية مزامنة المبيعات.' });
    return;
  }
  const { operations } = req.body as { operations: Array<{ clientTxId: string; type: 'sale'; payload: { items: Array<{ productId: number; quantity: number }>; paymentMethod: string; createdAt?: string } }> };
  const results = processSyncBatch(req.auth!.storeId!, req.auth!.userId, operations || []);
  res.json({ results });
});
