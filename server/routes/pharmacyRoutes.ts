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
  createExpense,
  deleteExpense,
  listExpenses,
  recordSupplierPayment,
  upsertSupplier,
} from '../services/foodBusinessService.ts';
import {
  dismissNotification,
  emitStoreNotification,
  getNotificationSettings,
  listStoreNotifications,
  markNotificationRead,
  updateNotificationSettings,
} from '../services/notificationService.ts';
import {
  getStoreCashBalance,
  listPharmacyReturns,
  processPharmacyReturn,
} from '../services/returnsService.ts';
import {
  addOrUpdatePharmacyBatch,
  cancelPharmacySale,
  closePharmacyDay,
  createPharmacyHeldInvoice,
  createPharmacyPurchase,
  createPharmacySale,
  deletePharmacyDrug,
  deletePharmacyHeldInvoice,
  exportPharmacyBackup,
  getPharmacyAlerts,
  getPharmacyReportsSummary,
  listPharmacyAuditLogs,
  listPharmacyDailyClosings,
  listPharmacyDrugs,
  listPharmacyHeldInvoices,
  listPharmacyMovements,
  listPharmacyPurchases,
  listPharmacySales,
  listPharmacySuppliers,
  performPharmacyStocktake,
  processPharmacySyncBatch,
  restorePharmacyBackup,
  upsertPharmacyDrug,
} from '../services/pharmacyService.ts';

export const pharmacyRouter = Router();

pharmacyRouter.use(requireAuth, requireActiveStore);

// Ensure only users explicitly authorized for the pharmacy module can access /api/pharmacy/*
pharmacyRouter.use((req: AuthenticatedRequest, res, next) => {
  if (!req.auth!.allowedModules.includes('pharmacy')) {
    res.status(403).json({ error: 'ليست لديك صلاحية للوصول إلى منظومة الصيدليات.' });
    return;
  }
  next();
});

// Drugs & Multi-Batch Inventory
pharmacyRouter.get('/drugs', (req: AuthenticatedRequest, res) => {
  res.json(listPharmacyDrugs(req.auth!.storeId!));
});

pharmacyRouter.post('/drugs', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.products) {
      res.status(403).json({ error: 'لا تملك صلاحية إضافة أو تعديل الأدوية.' });
      return;
    }
    const created = upsertPharmacyDrug(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ الدواء.' });
  }
});

pharmacyRouter.put('/drugs/:id', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.products) {
      res.status(403).json({ error: 'لا تملك صلاحية تعديل الأدوية.' });
      return;
    }
    const updated = upsertPharmacyDrug(req.auth!.storeId!, req.auth!.userId, {
      ...req.body,
      id: Number(req.params.id),
    });
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث بيانات الدواء.' });
  }
});

pharmacyRouter.delete('/drugs/:id', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.products) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف الأدوية.' });
    return;
  }
  deletePharmacyDrug(req.auth!.storeId!, req.auth!.userId, Number(req.params.id));
  res.json({ success: true });
});

pharmacyRouter.post('/drugs/:id/batches', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.products && !req.auth!.permissions.inventory) {
      res.status(403).json({ error: 'لا تملك صلاحية إدارة التشغيلات.' });
      return;
    }
    const batch = addOrUpdatePharmacyBatch(req.auth!.storeId!, req.auth!.userId, Number(req.params.id), req.body);
    res.status(201).json(batch);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ التشغيلة.' });
  }
});

// Pharmacy Alerts (Expiry & Stock)
pharmacyRouter.get('/alerts', (req: AuthenticatedRequest, res) => {
  const days = Math.max(1, Number(req.query.days || 60));
  res.json(getPharmacyAlerts(req.auth!.storeId!, days));
});

// Sales / POS (FEFO + Barcode-Only + Expiry Blocking)
pharmacyRouter.get('/sales', (req: AuthenticatedRequest, res) => {
  const search = String(req.query.search || '');
  const date = String(req.query.date || '');
  res.json(listPharmacySales(req.auth!.storeId!, search, date));
});

pharmacyRouter.post('/sales', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && req.auth!.permissions.pos === false) {
      res.status(403).json({ error: 'لا تملك صلاحية البيع في الكاشير.' });
      return;
    }
    const sale = createPharmacySale(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(sale);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إتمام البيع.' });
  }
});

pharmacyRouter.post('/sales/:id/cancel', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.cancelSale) {
      res.status(403).json({ error: 'لا تملك صلاحية إلغاء الفواتير.' });
      return;
    }
    const result = cancelPharmacySale(
      req.auth!.storeId!,
      req.auth!.userId,
      Number(req.params.id),
      req.body.reason || ''
    );
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إلغاء الفاتورة.' });
  }
});

// Held Invoices
pharmacyRouter.get('/held-invoices', (req: AuthenticatedRequest, res) => {
  res.json(listPharmacyHeldInvoices(req.auth!.storeId!));
});

pharmacyRouter.post('/held-invoices', (req: AuthenticatedRequest, res) => {
  const { label, items, totalAmount } = req.body as {
    label: string;
    items: unknown[];
    totalAmount: number;
  };
  const held = createPharmacyHeldInvoice(
    req.auth!.storeId!,
    req.auth!.userId,
    label,
    items || [],
    Number(totalAmount) || 0
  );
  res.status(201).json(held);
});

pharmacyRouter.delete('/held-invoices/:id', (req: AuthenticatedRequest, res) => {
  deletePharmacyHeldInvoice(req.auth!.storeId!, Number(req.params.id));
  res.json({ success: true });
});

// Suppliers
pharmacyRouter.get('/suppliers', (req: AuthenticatedRequest, res) => {
  res.json(listPharmacySuppliers(req.auth!.storeId!));
});

pharmacyRouter.post('/suppliers', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.suppliers) {
      res.status(403).json({ error: 'لا تملك صلاحية إدارة الموردين.' });
      return;
    }
    res.status(201).json(upsertSupplier(req.auth!.storeId!, req.auth!.userId, req.body));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ المورد.' });
  }
});

pharmacyRouter.put('/suppliers/:id', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.suppliers) {
      res.status(403).json({ error: 'لا تملك صلاحية تعديل الموردين.' });
      return;
    }
    res.json(upsertSupplier(req.auth!.storeId!, req.auth!.userId, { ...req.body, id: Number(req.params.id) }));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث المورد.' });
  }
});

pharmacyRouter.post('/suppliers/:id/payments', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.suppliers) {
      res.status(403).json({ error: 'لا تملك صلاحية تسجيل دفعات الموردين.' });
      return;
    }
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
pharmacyRouter.get('/purchases', (req: AuthenticatedRequest, res) => {
  res.json(listPharmacyPurchases(req.auth!.storeId!));
});

pharmacyRouter.post('/purchases', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.purchases) {
      res.status(403).json({ error: 'لا تملك صلاحية تسجيل المشتريات.' });
      return;
    }
    const purchase = createPharmacyPurchase(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(purchase);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ فاتورة الشراء.' });
  }
});

// Movements & Stocktakes
pharmacyRouter.get('/inventory/movements', (req: AuthenticatedRequest, res) => {
  const drugId = req.query.drugId ? Number(req.query.drugId) : undefined;
  res.json(listPharmacyMovements(req.auth!.storeId!, drugId));
});

pharmacyRouter.get('/inventory/stocktakes', (req: AuthenticatedRequest, res) => {
  res.json(
    db
      .prepare(`SELECT * FROM pharmacy_stocktakes WHERE store_id = ? ORDER BY id DESC LIMIT 50`)
      .all(req.auth!.storeId!)
  );
});

pharmacyRouter.post('/inventory/stocktakes', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.inventory) {
      res.status(403).json({ error: 'لا تملك صلاحية الجرد الفعلي.' });
      return;
    }
    const result = performPharmacyStocktake(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر حفظ الجرد الفعلي.' });
  }
});

// Expenses
pharmacyRouter.get('/expenses', (req: AuthenticatedRequest, res) => {
  res.json(listExpenses(req.auth!.storeId!));
});

pharmacyRouter.post('/expenses', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.expenses) {
      res.status(403).json({ error: 'لا تملك صلاحية تسجيل المصروفات.' });
      return;
    }
    res.status(201).json(createExpense(req.auth!.storeId!, req.auth!.userId, req.body));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إضافة المصروف.' });
  }
});

pharmacyRouter.delete('/expenses/:id', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.expenses) {
    res.status(403).json({ error: 'لا تملك صلاحية حذف المصروفات.' });
    return;
  }
  deleteExpense(req.auth!.storeId!, req.auth!.userId, Number(req.params.id));
  res.json({ success: true });
});

// Reports & Daily Closing
pharmacyRouter.get('/reports', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.reports) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض التقارير والأرباح.' });
    return;
  }
  const periodParam = String(req.query.period || 'daily');
  const period =
    periodParam === 'weekly' || periodParam === 'monthly' || periodParam === 'yearly'
      ? periodParam
      : 'daily';
  const days = Math.max(1, Number(req.query.days || 60));
  res.json(getPharmacyReportsSummary(req.auth!.storeId!, period, days));
});

pharmacyRouter.get('/daily-closings', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.reports) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض إقفال اليوم.' });
    return;
  }
  res.json(listPharmacyDailyClosings(req.auth!.storeId!));
});

pharmacyRouter.post('/daily-closings', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.reports) {
    res.status(403).json({ error: 'لا تملك صلاحية إقفال اليوم.' });
    return;
  }
  res.status(201).json(closePharmacyDay(req.auth!.storeId!, req.auth!.userId, req.body.notes || ''));
});

// Audit Logs (Staff Operations Log)
pharmacyRouter.get('/audit-logs', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.settings && !req.auth!.permissions.reports) {
    res.status(403).json({ error: 'لا تملك صلاحية عرض سجل العمليات.' });
    return;
  }
  res.json(listPharmacyAuditLogs(req.auth!.storeId!));
});

// Settings & Sub-users
pharmacyRouter.get('/settings', (req: AuthenticatedRequest, res) => {
  const settings = db
    .prepare(`SELECT * FROM store_settings WHERE store_id = ?`)
    .get(req.auth!.storeId!);
  const users = db
    .prepare(
      `SELECT id, name, email, phone, role, permissions_json, status, last_login_at, created_at
       FROM users WHERE store_id = ? ORDER BY id ASC`
    )
    .all(req.auth!.storeId!);
  res.json({ settings, users });
});

pharmacyRouter.put('/settings', (req: AuthenticatedRequest, res) => {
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
    auto_backup_enabled?: boolean | number;
    backup_interval_hours?: number;
  };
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
         auto_backup_enabled = COALESCE(?, auto_backup_enabled),
         backup_interval_hours = COALESCE(?, backup_interval_hours),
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
    b.auto_backup_enabled !== undefined ? (b.auto_backup_enabled ? 1 : 0) : null,
    b.backup_interval_hours !== undefined ? Number(b.backup_interval_hours) : null,
    req.auth!.storeId!
  );
  res.json(db.prepare(`SELECT * FROM store_settings WHERE store_id = ?`).get(req.auth!.storeId!));
});

pharmacyRouter.post('/users', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner') {
      res.status(403).json({ error: 'إضافة الموظفين والصيادلة متاحة لمالك الصيدلية فقط.' });
      return;
    }
    const created = createStoreSubUser(req.auth!.storeId!, req.body);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إضافة المستخدم.' });
  }
});

pharmacyRouter.put('/users/:id/permissions', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner') {
      res.status(403).json({ error: 'تعديل الصلاحيات متاح لمالك الصيدلية فقط.' });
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

pharmacyRouter.patch('/users/:id/status', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner') {
    res.status(403).json({ error: 'صلاحية مالك الصيدلية مطلوبة.' });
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
pharmacyRouter.post('/barcodes/generate', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner' && req.auth!.permissions.barcodes === false && req.auth!.permissions.products === false) {
      res.status(403).json({ error: 'لا تملك صلاحية توليد الباركود.' });
      return;
    }
    const prefix = typeof req.body?.prefix === 'string' ? req.body.prefix : undefined;
    const barcode = generateStandaloneUniqueBarcode(req.auth!.storeId!, 'pharmacy', prefix);
    res.json({ barcode });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر توليد الباركود.' });
  }
});

pharmacyRouter.post('/barcodes/create-item', (req: AuthenticatedRequest, res) => {
  try {
    if (
      req.auth!.role !== 'store_owner' &&
      req.auth!.permissions.barcodes === false &&
      req.auth!.permissions.settings === false &&
      req.auth!.permissions.products === false
    ) {
      res.status(403).json({ error: 'لا تملك صلاحية إنشاء دواء وباركود.' });
      return;
    }
    const result = createItemWithBarcodeFromSettings(req.auth!.storeId!, req.auth!.userId, 'pharmacy', req.body);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إنشاء الدواء والباركود.' });
  }
});

pharmacyRouter.get('/barcode-templates', (req: AuthenticatedRequest, res) => {
  res.json(listBarcodeTemplates(req.auth!.storeId!));
});

pharmacyRouter.post('/barcode-templates', (req: AuthenticatedRequest, res) => {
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

pharmacyRouter.delete('/barcode-templates/:id', (req: AuthenticatedRequest, res) => {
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
pharmacyRouter.get('/cash-balance', (req: AuthenticatedRequest, res) => {
  res.json({ cashBalance: getStoreCashBalance(req.auth!.storeId!, 'pharmacy') });
});

pharmacyRouter.get('/returns', (req: AuthenticatedRequest, res) => {
  const search = String(req.query.search || '');
  const date = String(req.query.date || '');
  res.json(listPharmacyReturns(req.auth!.storeId!, search, date));
});

pharmacyRouter.post('/returns', (req: AuthenticatedRequest, res) => {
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
    const result = processPharmacyReturn(req.auth!.storeId!, req.auth!.userId, req.body);
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تنفيذ المرتجع.' });
  }
});

// Notifications Center
pharmacyRouter.get('/notifications', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && req.auth!.permissions.notifications === false) {
    res.json({ items: [], unreadCount: 0 });
    return;
  }
  res.json(listStoreNotifications(req.auth!.storeId!, 'pharmacy'));
});

pharmacyRouter.patch('/notifications/:id/read', (req: AuthenticatedRequest, res) => {
  markNotificationRead(req.auth!.storeId!, Number(req.params.id));
  res.json({ success: true });
});

pharmacyRouter.post('/notifications/read-all', (req: AuthenticatedRequest, res) => {
  markNotificationRead(req.auth!.storeId!);
  res.json({ success: true });
});

pharmacyRouter.patch('/notifications/:id/dismiss', (req: AuthenticatedRequest, res) => {
  dismissNotification(req.auth!.storeId!, Number(req.params.id));
  res.json({ success: true });
});

pharmacyRouter.post('/notifications/event', (req: AuthenticatedRequest, res) => {
  const { category, title, message, severity, targetTab } = req.body as {
    category: 'print_failed' | 'backup_failed';
    title?: string;
    message?: string;
    severity?: 'info' | 'warning' | 'danger';
    targetTab?: string;
  };
  if (category === 'print_failed' || category === 'backup_failed') {
    emitStoreNotification(req.auth!.storeId!, 'pharmacy', {
      eventKey: `pharma:${category}:${Date.now()}`,
      category,
      title: title || (category === 'print_failed' ? 'فشل الطباعة' : 'فشل النسخ الاحتياطي'),
      message: message || 'يرجى التحقق من الجهاز المتصل.',
      severity: severity || 'danger',
      targetTab: targetTab || 'settings',
    });
  }
  res.json({ success: true });
});

pharmacyRouter.get('/notifications/settings', (req: AuthenticatedRequest, res) => {
  res.json(getNotificationSettings(req.auth!.storeId!));
});

pharmacyRouter.put('/notifications/settings', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.settings) {
    res.status(403).json({ error: 'لا تملك صلاحية تعديل إعدادات الإشعارات.' });
    return;
  }
  res.json(updateNotificationSettings(req.auth!.storeId!, req.body));
});

// Backup & Restore
pharmacyRouter.get('/backup/export', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && !req.auth!.permissions.settings) {
    res.status(403).json({ error: 'لا تملك صلاحية تصدير النسخة الاحتياطية.' });
    return;
  }
  res.json(exportPharmacyBackup(req.auth!.storeId!));
});

pharmacyRouter.post('/backup/restore', (req: AuthenticatedRequest, res) => {
  try {
    if (req.auth!.role !== 'store_owner') {
      res.status(403).json({ error: 'استعادة النسخة الاحتياطية متاحة لمالك الصيدلية فقط.' });
      return;
    }
    const result = restorePharmacyBackup(req.auth!.storeId!, req.auth!.userId, req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'فشل استعادة النسخة الاحتياطية.' });
  }
});

// Offline Sync
pharmacyRouter.post('/sync', (req: AuthenticatedRequest, res) => {
  if (req.auth!.role !== 'store_owner' && req.auth!.permissions.pos === false) {
    res.status(403).json({ error: 'لا تملك صلاحية مزامنة المبيعات.' });
    return;
  }
  const { operations } = req.body as {
    operations: Array<{
      clientTxId: string;
      type: 'sale';
      payload: { items: Array<{ drugId: number; quantity: number }>; paymentMethod: string; createdAt?: string };
    }>;
  };
  const results = processPharmacySyncBatch(req.auth!.storeId!, req.auth!.userId, operations || []);
  res.json({ results });
});
