import { Router } from 'express';
import { db, isDatabaseConnectionError, normalizeEmail } from '../db.ts';
import { requireAuth } from '../middleware/authMiddleware.ts';
import type { AuthenticatedRequest } from '../middleware/authMiddleware.ts';
import {
  authenticateUser,
  bootstrapSuperAdmin,
  isSuperAdminInitialized,
  redeemPasswordToken,
  signSessionToken,
} from '../services/accountService.ts';
import { maskEmail } from '../services/emailService.ts';
import { recordStoreHeartbeat, validateStoreLicense } from '../services/licenseService.ts';
import {
  getModulesInfoByCodes,
  getUserActiveAllowedModules,
  resolveEffectiveUserSystem,
  userHasModuleAccess,
} from '../services/moduleAccessService.ts';
import {
  completeOwnerPasswordSetup,
  completePasswordReset,
  getPendingActivationMeta,
  issueAndSendActivationOtp,
  issueAndSendPasswordResetOtp,
  UNAUTHORIZED_SIGNUP_MESSAGE,
  verifyActivationOtp,
  verifyPasswordResetOtp,
} from '../services/otpService.ts';

export const authRouter = Router();

const DB_ERROR_MESSAGE = 'تعذر الاتصال بقاعدة البيانات أو حفظ البيانات حالياً. لم يتم تنفيذ العملية.';

authRouter.get('/status', (_req, res) => {
  res.json({
    superAdminInitialized: isSuperAdminInitialized(),
    serverTime: new Date().toISOString(),
  });
});

authRouter.post('/bootstrap-admin', (req, res) => {
  try {
    const { name, email, password } = req.body as { name?: string; email?: string; password?: string };
    const user = bootstrapSuperAdmin(name || 'المدير الرئيسي', email || '', password || '');
    const token = signSessionToken({
      userId: user.id,
      storeId: null,
      role: 'super_admin',
      email: user.email,
      name: user.name,
    });
    res.status(201).json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        storeId: null,
        permissions: { all: true },
      },
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'فشل إعداد المدير الرئيسي.' });
  }
});

authRouter.post('/login', (req, res) => {
  try {
    const { email, password, clientVersion } = req.body as {
      email?: string;
      password?: string;
      clientVersion?: string;
    };
    if (!email || !password) {
      res.status(400).json({ error: 'يرجى إدخال البريد الإلكتروني وكلمة المرور.' });
      return;
    }

    const { user } = authenticateUser(email, password);

    let licenseInfo = null;
    let allowedModules: string[] = [];
    let allowedModulesInfo: Array<{ code: string; nameAr: string; isActive: boolean }> = [];
    if (user.role !== 'super_admin') {
      if (!user.store_id) {
        res.status(403).json({ error: 'الحساب غير مرتبط بأي منشأة تجارية.' });
        return;
      }
      let resolved: ReturnType<typeof resolveEffectiveUserSystem>;
      try {
        resolved = resolveEffectiveUserSystem(user.store_id, user.id);
      } catch (modErr) {
        res.status(403).json({
          error:
            modErr instanceof Error
              ? modErr.message
              : 'لا توجد أي منظومة مخصصة لهذا الحساب. يرجى التواصل مع المدير الرئيسي.',
          code: 'NO_MODULES_ASSIGNED',
        });
        return;
      }
      allowedModules = resolved.allowedModules;
      allowedModulesInfo = resolved.allowedModulesInfo;

      const lic = validateStoreLicense(user.store_id);
      if (!lic.valid) {
        res.status(403).json({ error: lic.reason || 'الترخيص متوقف أو منتهي.' });
        return;
      }
      recordStoreHeartbeat(user.store_id, clientVersion || '1.0.0');
      licenseInfo = {
        storeId: lic.store.id,
        storeName: lic.store.name,
        systemType: resolved.activeModule,
        status: lic.store.status,
        licenseExpiresAt: lic.store.license_expires_at,
        licenseStartedAt: lic.store.license_started_at || lic.store.created_at,
        licenseDurationType: lic.store.license_duration_type || 'custom',
        licenseDurationValue: lic.store.license_duration_value || 1,
        isPermanent: lic.isPermanent,
        offlineGraceHours: lic.store.offline_grace_hours,
        daysRemaining: lic.daysRemaining,
      };
    }

    let permissions: Record<string, boolean> = {};
    try {
      permissions = JSON.parse(user.permissions_json || '{}');
    } catch {
      permissions = {};
    }

    const token = signSessionToken({
      userId: user.id,
      storeId: user.store_id,
      role: user.role,
      email: user.email,
      name: user.name,
    });

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        storeId: user.store_id,
        permissions,
        allowedModules,
        allowedModulesInfo,
      },
      license: licenseInfo,
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    const e = err as Error & { code?: string };
    if (e.code === 'PENDING_VERIFICATION') {
      const cleanEmail = normalizeEmail((req.body as { email?: string })?.email);
      res.status(403).json({
        error: e.message,
        code: 'PENDING_VERIFICATION',
        emailMasked: cleanEmail.includes('@') ? maskEmail(cleanEmail) : undefined,
      });
      return;
    }
    res.status(401).json({ error: err instanceof Error ? err.message : 'فشل تسجيل الدخول.' });
  }
});

authRouter.post('/signup/start', async (req, res) => {
  try {
    const email = normalizeEmail((req.body as { email?: string })?.email);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
      return;
    }

    const owner = db
      .prepare(
        `SELECT u.id, u.store_id, u.name, u.email, u.role, u.status, COALESCE(s.name, 'متجرك') as store_name
         FROM users u
         LEFT JOIN stores s ON s.id = u.store_id
         WHERE LOWER(TRIM(u.email)) = ?`
      )
      .get(email) as
      | {
          id: number;
          store_id: number | null;
          name: string;
          email: string;
          role: string;
          status: string;
          store_name: string;
        }
      | undefined;

    if (!owner || owner.status === 'suspended' || owner.role === 'super_admin') {
      res.status(403).json({
        error: UNAUTHORIZED_SIGNUP_MESSAGE,
        code: 'EMAIL_NOT_AUTHORIZED',
      });
      return;
    }

    if (owner.status === 'active') {
      res.status(409).json({
        error: 'هذا الحساب مفعّل مسبقاً. يمكنك تسجيل الدخول مباشرة أو استخدام «نسيت كلمة المرور؟».',
        code: 'ALREADY_ACTIVE',
      });
      return;
    }

    if (getUserActiveAllowedModules(owner.id).length === 0) {
      res.status(403).json({
        error: 'لم يتم تحديد أي منظومة لهذا الحساب من قبل المدير. لا يمكن إكمال التسجيل حالياً.',
        code: 'NO_MODULES_ASSIGNED',
      });
      return;
    }

    const pendingMeta = getPendingActivationMeta(owner.email);
    if (pendingMeta.isPending && (pendingMeta.resendAfterSeconds ?? 0) > 0 && pendingMeta.expiresAt) {
      if (new Date(pendingMeta.expiresAt).getTime() > Date.now()) {
        res.json({
          success: true,
          alreadySent: true,
          emailMasked: pendingMeta.emailMasked || maskEmail(owner.email),
          otpExpiresAt: pendingMeta.expiresAt,
          resendAfterSeconds: pendingMeta.resendAfterSeconds ?? 60,
          message: 'تم إرسال رمز تحقق مسبقاً إلى بريدك الإلكتروني. يمكنك إدخاله الآن.',
        });
        return;
      }
    }

    const otpInfo = await issueAndSendActivationOtp({
      userId: owner.id,
      storeId: owner.store_id,
      email: owner.email,
      ownerName: owner.name,
      storeName: owner.store_name,
    });

    if (!otpInfo.delivery.sent) {
      res.status(otpInfo.delivery.configured ? 502 : 503).json({
        error:
          otpInfo.delivery.error ||
          'تعذر إرسال رمز التحقق حالياً. يرجى التواصل مع مدير النظام للتحقق من خدمة البريد.',
        emailMasked: otpInfo.emailMasked,
        emailConfigured: otpInfo.delivery.configured,
        resendAfterSeconds: otpInfo.resendAfterSeconds,
      });
      return;
    }

    res.json({
      success: true,
      emailMasked: otpInfo.emailMasked,
      otpExpiresAt: otpInfo.expiresAt,
      expiryMinutes: otpInfo.expiryMinutes,
      resendAfterSeconds: otpInfo.resendAfterSeconds,
      emailSent: true,
      message: 'تم إرسال رمز التحقق إلى بريدك الإلكتروني بنجاح.',
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    const e = err as Error & { status?: number; retryAfterSeconds?: number };
    res.status(e.status || 400).json({
      error: e.message || 'تعذر بدء إنشاء الحساب.',
      retryAfterSeconds: e.retryAfterSeconds,
    });
  }
});

authRouter.post('/otp/status', (req, res) => {
  const email = normalizeEmail((req.body as { email?: string })?.email);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
    return;
  }
  const meta = getPendingActivationMeta(email);
  res.json({
    emailMasked: maskEmail(email),
    isPending: meta.isPending,
    resendAfterSeconds: meta.resendAfterSeconds ?? 0,
    expiresAt: meta.expiresAt ?? null,
  });
});

authRouter.post('/otp/resend', async (req, res) => {
  try {
    const email = normalizeEmail((req.body as { email?: string })?.email);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
      return;
    }

    const owner = db
      .prepare(
        `SELECT u.id, u.store_id, u.name, u.email, u.status, COALESCE(s.name, 'متجرك') as store_name
         FROM users u
         LEFT JOIN stores s ON s.id = u.store_id
         WHERE LOWER(TRIM(u.email)) = ?`
      )
      .get(email) as
      | { id: number; store_id: number | null; name: string; email: string; status: string; store_name: string }
      | undefined;

    // Generic response if account does not exist or is already active (avoid leaking account status)
    if (!owner || (owner.status !== 'pending_verification' && owner.status !== 'pending_password')) {
      res.json({
        success: true,
        emailMasked: maskEmail(email),
        resendAfterSeconds: 60,
        message: 'إذا كان الحساب بانتظار التفعيل فسيصلك رمز التحقق إلى بريدك الإلكتروني.',
      });
      return;
    }

    const otpInfo = await issueAndSendActivationOtp({
      userId: owner.id,
      storeId: owner.store_id,
      email: owner.email,
      ownerName: owner.name,
      storeName: owner.store_name,
    });

    if (!otpInfo.delivery.sent) {
      res.status(otpInfo.delivery.configured ? 502 : 503).json({
        error:
          otpInfo.delivery.error ||
          'تعذر إرسال رمز التحقق حالياً. يرجى التواصل مع مدير النظام للتحقق من خدمة البريد.',
        emailMasked: otpInfo.emailMasked,
        emailConfigured: otpInfo.delivery.configured,
        resendAfterSeconds: otpInfo.resendAfterSeconds,
      });
      return;
    }

    res.json({
      success: true,
      emailMasked: otpInfo.emailMasked,
      otpExpiresAt: otpInfo.expiresAt,
      expiryMinutes: otpInfo.expiryMinutes,
      resendAfterSeconds: otpInfo.resendAfterSeconds,
      emailSent: true,
      message: 'تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني.',
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    const e = err as Error & { status?: number; retryAfterSeconds?: number };
    res.status(e.status || 400).json({
      error: e.message || 'تعذر إعادة إرسال رمز التحقق.',
      retryAfterSeconds: e.retryAfterSeconds,
    });
  }
});

authRouter.post('/otp/verify', (req, res) => {
  try {
    const { email, code } = req.body as { email?: string; code?: string };
    const result = verifyActivationOtp(email || '', code || '');
    res.json({
      success: true,
      emailMasked: result.emailMasked,
      setupTicket: result.setupTicket,
      ticketExpiresAt: result.ticketExpiresAt,
      message: 'تم التحقق من بريدك الإلكتروني بنجاح. يمكنك الآن إنشاء كلمة المرور.',
    });
  } catch (err) {
    const e = err as Error & { status?: number; code?: string; remainingAttempts?: number };
    res.status(e.status || 400).json({
      error: e.message || 'رمز التحقق غير صحيح.',
      code: e.code,
      remainingAttempts: e.remainingAttempts,
    });
  }
});

authRouter.post('/otp/set-password', (req, res) => {
  try {
    const { email, setupTicket, password, confirmPassword } = req.body as {
      email?: string;
      setupTicket?: string;
      password?: string;
      confirmPassword?: string;
    };
    const result = completeOwnerPasswordSetup({
      email: email || '',
      setupTicket: setupTicket || '',
      password: password || '',
      confirmPassword: confirmPassword || '',
    });

    const userRow = db
      .prepare(`SELECT id, name, email, role, store_id, permissions_json FROM users WHERE id = ?`)
      .get(result.userId) as
      | {
          id: number;
          name: string;
          email: string;
          role: 'super_admin' | 'store_owner' | 'cashier' | 'chef';
          store_id: number | null;
          permissions_json: string;
        }
      | undefined;

    if (!userRow) {
      res.json({
        success: true,
        email: result.email,
        message: 'تم إنشاء كلمة المرور وتفعيل الحساب بنجاح. يمكنك الآن تسجيل الدخول.',
      });
      return;
    }

    let permissions: Record<string, boolean> = {};
    try {
      permissions = JSON.parse(userRow.permissions_json || '{}');
    } catch {
      permissions = {};
    }

    let licenseInfo = null;
    let allowedModules: string[] = [];
    let allowedModulesInfo: Array<{ code: string; nameAr: string; isActive: boolean }> = [];

    if (userRow.role !== 'super_admin' && userRow.store_id) {
      const resolved = resolveEffectiveUserSystem(userRow.store_id, userRow.id);
      allowedModules = resolved.allowedModules;
      allowedModulesInfo = resolved.allowedModulesInfo;
      const lic = validateStoreLicense(userRow.store_id);
      if (lic.valid) {
        recordStoreHeartbeat(userRow.store_id, '1.0.0');
        licenseInfo = {
          storeId: lic.store.id,
          storeName: lic.store.name,
          systemType: resolved.activeModule,
          status: lic.store.status,
          licenseExpiresAt: lic.store.license_expires_at,
          licenseStartedAt: lic.store.license_started_at || lic.store.created_at,
          licenseDurationType: lic.store.license_duration_type || 'custom',
          licenseDurationValue: lic.store.license_duration_value || 1,
          isPermanent: lic.isPermanent,
          offlineGraceHours: lic.store.offline_grace_hours,
          daysRemaining: lic.daysRemaining,
        };
      }
    }

    const canAutoLogin = userRow.role === 'super_admin' || Boolean(licenseInfo);
    const token = canAutoLogin
      ? signSessionToken({
          userId: userRow.id,
          storeId: userRow.store_id,
          role: userRow.role,
          email: userRow.email,
          name: userRow.name,
        })
      : undefined;

    if (canAutoLogin) {
      db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(userRow.id);
    }

    res.json({
      success: true,
      email: result.email,
      ...(token
        ? {
            token,
            user: {
              id: userRow.id,
              name: userRow.name,
              email: userRow.email,
              role: userRow.role,
              storeId: userRow.store_id,
              permissions,
              allowedModules,
              allowedModulesInfo,
            },
            license: licenseInfo,
          }
        : {}),
      message: canAutoLogin
        ? 'تم إنشاء الحساب وتفعيله بنجاح. جارٍ الدخول إلى منظومتك...'
        : 'تم إنشاء كلمة المرور وتفعيل الحساب بنجاح. يمكنك الآن تسجيل الدخول.',
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    const e = err as Error & { status?: number };
    res.status(e.status || 400).json({
      error: e.message || 'تعذر إنشاء كلمة المرور.',
    });
  }
});

authRouter.post('/password-reset/request', async (req, res) => {
  try {
    const email = normalizeEmail((req.body as { email?: string })?.email);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'يرجى إدخال بريد إلكتروني صحيح.' });
      return;
    }

    const user = db
      .prepare(
        `SELECT u.id, u.store_id, u.name, u.email, u.role, u.status, COALESCE(s.name, 'متجرك') as store_name
         FROM users u
         LEFT JOIN stores s ON s.id = u.store_id
         WHERE LOWER(TRIM(u.email)) = ?`
      )
      .get(email) as
      | {
          id: number;
          store_id: number | null;
          name: string;
          email: string;
          role: string;
          status: string;
          store_name: string;
        }
      | undefined;

    if (!user || user.status === 'suspended') {
      res.status(403).json({
        error: 'هذا البريد الإلكتروني غير مسجل أو تم إيقاف حسابه. يرجى التواصل مع المدير.',
        code: 'ACCOUNT_NOT_AVAILABLE',
      });
      return;
    }

    if (user.status !== 'active') {
      res.status(400).json({
        error: 'هذا الحساب لم يُفعّل بعد. يرجى استخدام خيار «إنشاء حساب» لإكمال التفعيل أولاً.',
        code: 'ACCOUNT_PENDING',
      });
      return;
    }

    if (user.role !== 'super_admin' && getUserActiveAllowedModules(user.id).length === 0) {
      res.status(403).json({
        error: 'لم يتم تحديد أي منظومة لهذا الحساب من قبل المدير. يرجى التواصل مع المدير.',
        code: 'NO_MODULES_ASSIGNED',
      });
      return;
    }

    const otpInfo = await issueAndSendPasswordResetOtp({
      userId: user.id,
      storeId: user.store_id,
      email: user.email,
      ownerName: user.name,
      storeName: user.store_name,
    });

    if (!otpInfo.delivery.sent) {
      res.status(otpInfo.delivery.configured ? 502 : 503).json({
        error:
          otpInfo.delivery.error ||
          'تعذر إرسال رمز الاستعادة حالياً. يرجى التواصل مع مدير النظام للتحقق من خدمة البريد.',
        emailMasked: otpInfo.emailMasked,
        emailConfigured: otpInfo.delivery.configured,
        resendAfterSeconds: otpInfo.resendAfterSeconds,
      });
      return;
    }

    res.json({
      success: true,
      emailMasked: otpInfo.emailMasked,
      otpExpiresAt: otpInfo.expiresAt,
      expiryMinutes: otpInfo.expiryMinutes,
      resendAfterSeconds: otpInfo.resendAfterSeconds,
      emailSent: true,
      message: 'تم إرسال رمز استعادة كلمة المرور إلى بريدك الإلكتروني.',
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    const e = err as Error & { status?: number; retryAfterSeconds?: number };
    res.status(e.status || 400).json({
      error: e.message || 'تعذر إرسال رمز استعادة كلمة المرور.',
      retryAfterSeconds: e.retryAfterSeconds,
    });
  }
});

authRouter.post('/password-reset/verify', (req, res) => {
  try {
    const { email, code } = req.body as { email?: string; code?: string };
    const result = verifyPasswordResetOtp(email || '', code || '');
    res.json({
      success: true,
      emailMasked: result.emailMasked,
      resetTicket: result.resetTicket,
      ticketExpiresAt: result.ticketExpiresAt,
      message: 'تم التحقق من الرمز بنجاح. يمكنك الآن تعيين كلمة مرور جديدة.',
    });
  } catch (err) {
    const e = err as Error & { status?: number; code?: string; remainingAttempts?: number };
    res.status(e.status || 400).json({
      error: e.message || 'رمز التحقق غير صحيح.',
      code: e.code,
      remainingAttempts: e.remainingAttempts,
    });
  }
});

authRouter.post('/password-reset/complete', (req, res) => {
  try {
    const { email, resetTicket, password, confirmPassword } = req.body as {
      email?: string;
      resetTicket?: string;
      password?: string;
      confirmPassword?: string;
    };
    const result = completePasswordReset({
      email: email || '',
      resetTicket: resetTicket || '',
      password: password || '',
      confirmPassword: confirmPassword || '',
    });
    res.json({
      success: true,
      email: result.email,
      message: 'تم تغيير كلمة المرور بنجاح. يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة.',
    });
  } catch (err) {
    if (isDatabaseConnectionError(err)) {
      res.status(503).json({ error: DB_ERROR_MESSAGE, code: 'DB_UNAVAILABLE' });
      return;
    }
    const e = err as Error & { status?: number };
    res.status(e.status || 400).json({
      error: e.message || 'تعذر تحديث كلمة المرور.',
    });
  }
});

authRouter.post('/set-password', (req, res) => {
  try {
    const { token, password } = req.body as { token?: string; password?: string };
    const result = redeemPasswordToken(token || '', password || '');
    res.json({ success: true, email: result.email });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'تعذر تعيين كلمة المرور.' });
  }
});

authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  let licenseInfo = null;
  let allowedModules: string[] = [];
  let allowedModulesInfo: Array<{ code: string; nameAr: string; isActive: boolean }> = [];
  if (auth.role !== 'super_admin' && auth.storeId) {
    const requestedMod = String(req.headers['x-active-module'] || '').trim().toLowerCase() || null;
    let resolved: ReturnType<typeof resolveEffectiveUserSystem>;
    try {
      resolved = resolveEffectiveUserSystem(auth.storeId, auth.userId, requestedMod);
    } catch (modErr) {
      res.status(403).json({
        error:
          modErr instanceof Error
            ? modErr.message
            : 'لا توجد أي منظومة مخصصة لهذا الحساب. يرجى التواصل مع المدير الرئيسي.',
        noModulesAssigned: true,
      });
      return;
    }
    allowedModules = resolved.allowedModules;
    allowedModulesInfo = resolved.allowedModulesInfo;

    const lic = validateStoreLicense(auth.storeId);
    if (!lic.valid) {
      res.status(403).json({ error: lic.reason, licenseInvalid: true });
      return;
    }
    recordStoreHeartbeat(auth.storeId);
    licenseInfo = {
      storeId: lic.store.id,
      storeName: lic.store.name,
      systemType: resolved.activeModule,
      status: lic.store.status,
      licenseExpiresAt: lic.store.license_expires_at,
      licenseStartedAt: lic.store.license_started_at || lic.store.created_at,
      licenseDurationType: lic.store.license_duration_type || 'custom',
      licenseDurationValue: lic.store.license_duration_value || 1,
      isPermanent: lic.isPermanent,
      offlineGraceHours: lic.store.offline_grace_hours,
      daysRemaining: lic.daysRemaining,
    };
  }

  const user = db
    .prepare(`SELECT id, name, email, role, store_id, permissions_json FROM users WHERE id = ?`)
    .get(auth.userId) as {
    id: number;
    name: string;
    email: string;
    role: string;
    store_id: number | null;
    permissions_json: string;
  };

  res.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      storeId: user.store_id,
      permissions: JSON.parse(user.permissions_json || '{}'),
      allowedModules,
      allowedModulesInfo,
    },
    license: licenseInfo,
  });
});

authRouter.post('/switch-module', requireAuth, (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  if (auth.role === 'super_admin' || !auth.storeId) {
    res.status(403).json({ error: 'هذا الإجراء مخصص لحسابات المحلات فقط.' });
    return;
  }
  const moduleCode = String((req.body as { moduleCode?: string })?.moduleCode || '').trim().toLowerCase();
  if (!moduleCode) {
    res.status(400).json({ error: 'يرجى تحديد رمز المنظومة.' });
    return;
  }
  if (!userHasModuleAccess(auth.userId, moduleCode)) {
    res.status(403).json({
      error: 'ليست لديك صلاحية للوصول إلى هذه المنظومة.',
      code: 'MODULE_FORBIDDEN',
    });
    return;
  }

  const lic = validateStoreLicense(auth.storeId);
  if (!lic.valid) {
    res.status(403).json({ error: lic.reason, licenseInvalid: true });
    return;
  }

  const allowedModules = auth.allowedModules;
  res.json({
    success: true,
    activeModule: moduleCode,
    allowedModules,
    allowedModulesInfo: getModulesInfoByCodes(allowedModules),
    license: {
      storeId: lic.store.id,
      storeName: lic.store.name,
      systemType: moduleCode,
      status: lic.store.status,
      licenseExpiresAt: lic.store.license_expires_at,
      licenseStartedAt: lic.store.license_started_at || lic.store.created_at,
      licenseDurationType: lic.store.license_duration_type || 'custom',
      licenseDurationValue: lic.store.license_duration_value || 1,
      isPermanent: lic.isPermanent,
      offlineGraceHours: lic.store.offline_grace_hours,
      daysRemaining: lic.daysRemaining,
    },
  });
});

authRouter.post('/heartbeat', requireAuth, (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  if (auth.storeId) {
    const lic = validateStoreLicense(auth.storeId);
    if (!lic.valid) {
      res.status(403).json({ valid: false, error: lic.reason });
      return;
    }
    recordStoreHeartbeat(auth.storeId, (req.body as { clientVersion?: string })?.clientVersion || '1.0.0');
    res.json({
      valid: true,
      serverTime: new Date().toISOString(),
      licenseExpiresAt: lic.store.license_expires_at,
      isPermanent: lic.isPermanent,
      licenseDurationType: lic.store.license_duration_type || 'custom',
      licenseDurationValue: lic.store.license_duration_value || 1,
      offlineGraceHours: lic.store.offline_grace_hours,
      daysRemaining: lic.daysRemaining,
    });
    return;
  }
  res.json({ valid: true, serverTime: new Date().toISOString() });
});
