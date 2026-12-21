import { Router } from 'express';
import { db, isDatabaseConnectionError, normalizeEmail } from '../db.ts';
import { requireAuth, requireSuperAdmin } from '../middleware/authMiddleware.ts';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.ts';
import { getEmailConfigStatus, sendTestEmail } from '../services/emailService.ts';
import { logAudit } from '../services/foodBusinessService.ts';
import {
  createCustomerAndStore,
  IMPLEMENTED_SYSTEM_MODULES,
  listCustomersOverview,
  listStoreLicenseHistory,
  updateStoreLicense,
  type LicenseDurationType,
} from '../services/licenseService.ts';
import { updateStoreOwnerAllowedModules } from '../services/moduleAccessService.ts';
import { issueAndSendActivationOtp } from '../services/otpService.ts';
import {
  exportAccountsBackup,
  listAccountsBackupSnapshots,
  restoreAccountsBackup,
  restoreAccountsBackupSnapshot,
  saveAccountsBackupSnapshot,
} from '../services/accountBackupService.ts';

export const adminRouter = Router();

const DB_ERROR_MESSAGE = 'تعذر الاتصال بقاعدة البيانات أو حفظ البيانات حالياً. لم يتم تنفيذ العملية.';

adminRouter.use(requireAuth, requireSuperAdmin);

adminRouter.get('/overview', (_req, res) => {
  res.json(listCustomersOverview());
});

adminRouter.get('/email-status', (_req, res) => {
  res.json(getEmailConfigStatus());
});

adminRouter.post('/email-test', async (req: AuthenticatedRequest, res) => {
  const { to } = req.body as { to?: string };
  const target = normalizeEmail(to);
  if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
    res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح للاختبار.' });
    return;
  }
  const result = await sendTestEmail(target);
  if (!result.sent) {
    res.status(result.configured ? 502 : 400).json({ error: result.error, ...result });
    return;
  }
  logAudit(null, req.auth!.userId, 'ADMIN_TEST_EMAIL_SENT', 'email', target, { provider: result.provider });
  res.json(result);
});

adminRouter.post('/customers', async (req: AuthenticatedRequest, res) => {
  try {
    const body = req.body as {
      storeName: string;
      ownerName: string;
      email: string;
      phone: string;
      systemType?: string;
      allowedModules?: string[];
      licenseDays?: number;
      licenseDurationType?: LicenseDurationType;
      licenseDurationValue?: number;
      customExpiresAt?: string;
      offlineGraceHours?: number;
      permissions?: Record<string, boolean>;
    };

    if (Array.isArray(body.allowedModules) && body.allowedModules.length === 0) {
      res.status(400).json({
        error: 'يجب تحديد منظومة واحدة على الأقل للمستخدم قبل حفظ الحساب أو إكمال التسجيل.',
      });
      return;
    }

    if (!Array.isArray(body.allowedModules) && !body.systemType) {
      res.status(400).json({
        error: 'يجب تحديد منظومة واحدة على الأقل للمستخدم قبل حفظ الحساب أو إكمال التسجيل.',
      });
      return;
    }

    const created = createCustomerAndStore({
      storeName: body.storeName || '',
      ownerName: body.ownerName || '',
      email: body.email || '',
      phone: body.phone || '',
      systemType: body.systemType,
      allowedModules: body.allowedModules,
      licenseDays: body.licenseDays ? Number(body.licenseDays) : undefined,
      licenseDurationType: body.licenseDurationType,
      licenseDurationValue: body.licenseDurationValue ? Number(body.licenseDurationValue) : undefined,
      customExpiresAt: body.customExpiresAt,
      offlineGraceHours: Number(body.offlineGraceHours) || 72,
      adminUserId: req.auth!.userId,
      adminName: req.auth!.name,
      permissions: body.permissions || {
        pos: true,
        products: true,
        purchases: true,
        inventory: true,
        suppliers: true,
        expenses: true,
        reports: true,
        cancelSale: true,
        returns: true,
        barcodes: true,
        notifications: true,
        settings: true,
      },
    });

    const mailCfg = getEmailConfigStatus();
    logAudit(created.store.id, req.auth!.userId, 'ADMIN_PREREGISTER_CUSTOMER', 'store', String(created.store.id), {
      email: created.email,
      allowedModules: created.allowedModules,
      autoEmailSent: false,
    });

    const maskEmail = (raw: string): string => {
      const [local = '', domain = ''] = raw.split('@');
      if (!local || !domain) return '***';
      const visible = local.length <= 2 ? local[0] || '' : local.slice(0, 2);
      return `${visible}***@${domain}`;
    };

    res.status(201).json({
      store: created.store,
      userId: created.userId,
      allowedModules: created.allowedModules,
      emailMasked: maskEmail(created.email),
      preRegisteredOnly: true,
      emailDelivery: {
        sent: false,
        skippedPreRegistration: true,
        configured: mailCfg.configured,
        provider: mailCfg.provider,
        error: null,
      },
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر إنشاء حساب العميل.' });
  }
});

adminRouter.patch('/customers/:storeId/status', (req: AuthenticatedRequest, res) => {
  const storeId = Number(req.params.storeId);
  const { status } = req.body as { status: 'active' | 'suspended' };
  if (status !== 'active' && status !== 'suspended') {
    res.status(400).json({ error: 'حالة غير صالحة.' });
    return;
  }
  const storeRow = db
    .prepare(
      `SELECT s.id, s.system_type, m.is_active, m.name_ar
       FROM stores s
       LEFT JOIN system_modules m ON m.code = s.system_type
       WHERE s.id = ?`
    )
    .get(storeId) as { id: number; system_type: string; is_active: number | null; name_ar: string | null } | undefined;
  if (!storeRow) {
    res.status(404).json({ error: 'المحل غير موجود.' });
    return;
  }
  if (status === 'active' && (!storeRow.is_active || !IMPLEMENTED_SYSTEM_MODULES.has(storeRow.system_type))) {
    res.status(400).json({
      error: `لا يمكن تفعيل هذا الحساب لأن المنظومة المخصصة له (${storeRow.name_ar || storeRow.system_type}) ما زالت قيد التطوير.`,
    });
    return;
  }
  db.prepare(`UPDATE stores SET status = ?, updated_at = datetime('now') WHERE id = ?`).run(status, storeId);
  db.prepare(
    `UPDATE users SET status = ?, updated_at = datetime('now')
     WHERE store_id = ? AND status NOT IN ('pending_password', 'pending_verification')`
  ).run(status, storeId);
  logAudit(storeId, req.auth!.userId, 'ADMIN_TOGGLE_STORE_STATUS', 'store', String(storeId), { status });
  res.json({ success: true, status });
});

adminRouter.patch('/customers/:storeId/license', (req: AuthenticatedRequest, res) => {
  try {
    const storeId = Number(req.params.storeId);
    const body = req.body as {
      durationType?: LicenseDurationType;
      durationValue?: number;
      licenseExpiresAt?: string;
      offlineGraceHours?: number;
      systemType?: string;
      permissions?: Record<string, boolean>;
      renewFromCurrent?: boolean;
      notes?: string;
    };

    const updated = updateStoreLicense(storeId, req.auth!.userId, req.auth!.name, body);
    res.json({ success: true, store: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث الترخيص.' });
  }
});

adminRouter.patch('/customers/:storeId/modules', (req: AuthenticatedRequest, res) => {
  try {
    const storeId = Number(req.params.storeId);
    const body = req.body as {
      allowedModules?: string[];
      defaultModule?: string;
    };
    if (!Array.isArray(body.allowedModules) || body.allowedModules.length === 0) {
      res.status(400).json({
        error: 'يجب تحديد منظومة واحدة على الأقل للمستخدم.',
      });
      return;
    }
    const result = updateStoreOwnerAllowedModules(
      storeId,
      req.auth!.userId,
      body.allowedModules,
      body.defaultModule
    );
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تحديث صلاحيات المنظومات.' });
  }
});

adminRouter.get('/customers/:storeId/license-history', (req: AuthenticatedRequest, res) => {
  const storeId = Number(req.params.storeId);
  res.json(listStoreLicenseHistory(storeId));
});

adminRouter.post('/customers/:storeId/resend-otp', async (req: AuthenticatedRequest, res) => {
  try {
    const storeId = Number(req.params.storeId);
    const owner = db
      .prepare(
        `SELECT u.id, u.email, u.name, u.status, s.name as store_name
         FROM users u
         JOIN stores s ON s.id = u.store_id
         WHERE u.store_id = ? AND u.role = 'store_owner'`
      )
      .get(storeId) as
      | { id: number; email: string; name: string; status: string; store_name: string }
      | undefined;

    if (!owner) {
      res.status(404).json({ error: 'حساب مالك المحل غير موجود.' });
      return;
    }
    if (owner.status !== 'pending_verification' && owner.status !== 'pending_password') {
      res.status(400).json({ error: 'هذا الحساب مفعّل بالفعل ولا يحتاج إلى رمز تحقق لتفعيله.' });
      return;
    }

    const otpInfo = await issueAndSendActivationOtp({
      userId: owner.id,
      storeId,
      email: owner.email,
      ownerName: owner.name,
      storeName: owner.store_name,
    });

    logAudit(storeId, req.auth!.userId, 'ADMIN_RESEND_ACTIVATION_OTP', 'user', String(owner.id), {
      sent: otpInfo.delivery.sent,
    });

    res.json({
      success: true,
      storeName: owner.store_name,
      emailMasked: otpInfo.emailMasked,
      otpExpiresAt: otpInfo.expiresAt,
      expiryMinutes: otpInfo.expiryMinutes,
      resendAvailableAt: otpInfo.resendAvailableAt,
      resendAfterSeconds: otpInfo.resendAfterSeconds,
      emailDelivery: {
        sent: otpInfo.delivery.sent,
        configured: otpInfo.delivery.configured,
        provider: otpInfo.delivery.provider,
        error: otpInfo.delivery.error || null,
      },
    });
  } catch (err) {
    const e = err as Error & { status?: number; retryAfterSeconds?: number };
    res.status(e.status || 400).json({
      error: e.message || 'تعذر إعادة إرسال رمز التحقق.',
      retryAfterSeconds: e.retryAfterSeconds,
    });
  }
});

adminRouter.post('/customers/:storeId/reset-password-link', (_req: AuthenticatedRequest, res) => {
  res.status(400).json({
    error: 'تم استبدال روابط تعيين كلمة المرور بنظام التحقق عبر رمز OTP المرسل إلى البريد الإلكتروني.',
  });
});

adminRouter.post('/modules', (req: AuthenticatedRequest, res) => {
  const { code, nameAr, descriptionAr, version, isActive, releaseNotes } = req.body as {
    code: string;
    nameAr: string;
    descriptionAr: string;
    version: string;
    isActive: boolean;
    releaseNotes?: string;
  };
  const cleanCode = code?.trim().toLowerCase() || '';
  if (!cleanCode || !nameAr?.trim()) {
    res.status(400).json({ error: 'رمز المنظومة واسمها مطلوبان.' });
    return;
  }
  if (isActive && !IMPLEMENTED_SYSTEM_MODULES.has(cleanCode)) {
    res.status(400).json({
      error: `لا يمكن تفعيل منظومة "${nameAr.trim()}" حالياً لأنها غير مكتملة التطوير بعد.`,
    });
    return;
  }
  db.prepare(
    `INSERT INTO system_modules (code, name_ar, description_ar, version, is_active, release_notes)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(code) DO UPDATE SET
       name_ar = excluded.name_ar,
       description_ar = excluded.description_ar,
       version = excluded.version,
       is_active = excluded.is_active,
       release_notes = excluded.release_notes,
       updated_at = datetime('now')`
  ).run(cleanCode, nameAr.trim(), descriptionAr?.trim() || '', version?.trim() || '1.0.0', isActive ? 1 : 0, releaseNotes?.trim() || '');

  logAudit(null, req.auth!.userId, 'ADMIN_UPSERT_MODULE', 'module', cleanCode, { isActive });
  res.json({ success: true });
});

adminRouter.post('/releases', (req: AuthenticatedRequest, res) => {
  const { moduleCode, version, releaseNotes, isMandatory } = req.body as {
    moduleCode: string;
    version: string;
    releaseNotes: string;
    isMandatory?: boolean;
  };
  if (!moduleCode || !version?.trim()) {
    res.status(400).json({ error: 'المنظومة ورقم الإصدار مطلوبان.' });
    return;
  }
  db.prepare(
    `INSERT INTO app_releases (module_code, version, release_notes, is_mandatory) VALUES (?, ?, ?, ?)`
  ).run(moduleCode, version.trim(), releaseNotes?.trim() || '', isMandatory ? 1 : 0);
  db.prepare(`UPDATE system_modules SET version = ?, release_notes = ?, updated_at = datetime('now') WHERE code = ?`).run(
    version.trim(),
    releaseNotes?.trim() || '',
    moduleCode
  );
  logAudit(null, req.auth!.userId, 'ADMIN_PUBLISH_RELEASE', 'release', version, { moduleCode });
  res.status(201).json({ success: true });
});

// ---------------- Accounts Database Backup & Restore (Super Admin Only) ----------------

adminRouter.get('/accounts-backup/export', (req: AuthenticatedRequest, res) => {
  try {
    const payload = exportAccountsBackup('manual_export');
    logAudit(null, req.auth!.userId, 'ADMIN_EXPORT_ACCOUNTS_BACKUP', 'backup', 'accounts', {
      users: payload.counts.users,
      stores: payload.counts.stores,
      permissions: payload.counts.permissions,
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="accounts-backup-${stamp}.json"`);
    res.json(payload);
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر تصدير النسخة الاحتياطية للحسابات.' });
  }
});

adminRouter.get('/accounts-backup/snapshots', (_req: AuthenticatedRequest, res) => {
  try {
    res.json({ snapshots: listAccountsBackupSnapshots() });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر قراءة قائمة النسخ الاحتياطية.' });
  }
});

adminRouter.post('/accounts-backup/snapshot', (req: AuthenticatedRequest, res) => {
  try {
    const snapshot = saveAccountsBackupSnapshot('manual_snapshot');
    logAudit(null, req.auth!.userId, 'ADMIN_CREATE_ACCOUNTS_SNAPSHOT', 'backup', snapshot.filename, {
      storesCount: snapshot.storesCount,
      usersCount: snapshot.usersCount,
    });
    res.status(201).json({ success: true, snapshot });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    res.status(500).json({ error: err instanceof Error ? err.message : 'تعذر حفظ نسخة احتياطية للحسابات.' });
  }
});

adminRouter.post('/accounts-backup/restore', (req: AuthenticatedRequest, res) => {
  try {
    const result = restoreAccountsBackup(req.body, req.auth!.userId);
    res.json({ success: true, result });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر استعادة النسخة الاحتياطية للحسابات.' });
  }
});

adminRouter.post('/accounts-backup/restore-snapshot', (req: AuthenticatedRequest, res) => {
  try {
    const { filename } = req.body as { filename?: string };
    const result = restoreAccountsBackupSnapshot(String(filename || ''), req.auth!.userId);
    res.json({ success: true, result });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر استعادة النسخة المحفوظة.' });
  }
});
