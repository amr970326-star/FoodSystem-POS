import { checkpointDatabase, db, normalizeEmail, withTransaction } from '../db.ts';
import {
  setUserAllowedModulesInternal,
  validateAssignableModules,
} from './moduleAccessService.ts';

export type LicenseDurationType = 'months' | 'years' | 'permanent' | 'custom';

export const IMPLEMENTED_SYSTEM_MODULES = new Set([
  'food',
  'pharmacy',
  'clothing',
  'cafe',
  'cleaning',
  'restaurant',
  'bookstore',
]);

export interface StoreRecord {
  id: number;
  name: string;
  owner_name: string;
  email: string;
  phone: string;
  system_type: string;
  status: 'active' | 'suspended';
  license_expires_at: string;
  license_started_at?: string | null;
  license_duration_type?: LicenseDurationType;
  license_duration_value?: number;
  is_permanent?: number;
  offline_grace_hours: number;
  permissions_json: string;
  last_seen_at: string | null;
  client_version: string;
  created_at: string;
  updated_at: string;
}

export interface LicenseValidationResult {
  valid: boolean;
  reason?: string;
  store: StoreRecord;
  moduleActive: boolean;
  daysRemaining: number;
  isPermanent: boolean;
}

const PERMANENT_EXPIRY_SENTINEL = '9999-12-31T23:59:59.000Z';

export function computeLicenseExpirationDate(input: {
  durationType?: LicenseDurationType;
  durationValue?: number;
  licenseDays?: number;
  customExpiresAt?: string;
  baseDate?: Date;
}): {
  isPermanent: number;
  durationType: LicenseDurationType;
  durationValue: number;
  startedAt: string;
  expiresAt: string;
} {
  const base = input.baseDate && !Number.isNaN(input.baseDate.getTime()) ? new Date(input.baseDate) : new Date();
  const startedAt = new Date().toISOString();
  const type = input.durationType || (input.licenseDays ? 'custom' : 'years');

  if (type === 'permanent') {
    return {
      isPermanent: 1,
      durationType: 'permanent',
      durationValue: 0,
      startedAt,
      expiresAt: PERMANENT_EXPIRY_SENTINEL,
    };
  }

  if (type === 'months') {
    const months = Math.max(1, Math.round(Number(input.durationValue) || 1));
    const target = new Date(base);
    target.setUTCMonth(target.getUTCMonth() + months);
    return {
      isPermanent: 0,
      durationType: 'months',
      durationValue: months,
      startedAt,
      expiresAt: target.toISOString(),
    };
  }

  if (type === 'years') {
    const years = Math.max(1, Math.round(Number(input.durationValue) || 1));
    const target = new Date(base);
    target.setUTCFullYear(target.getUTCFullYear() + years);
    return {
      isPermanent: 0,
      durationType: 'years',
      durationValue: years,
      startedAt,
      expiresAt: target.toISOString(),
    };
  }

  if (input.customExpiresAt) {
    const parsed = new Date(input.customExpiresAt);
    if (!Number.isNaN(parsed.getTime())) {
      const days = Math.max(1, Math.ceil((parsed.getTime() - Date.now()) / 86_400_000));
      return {
        isPermanent: 0,
        durationType: 'custom',
        durationValue: days,
        startedAt,
        expiresAt: parsed.toISOString(),
      };
    }
  }

  const days = Math.max(1, Math.round(Number(input.licenseDays) || 365));
  return {
    isPermanent: 0,
    durationType: 'custom',
    durationValue: days,
    startedAt,
    expiresAt: new Date(base.getTime() + days * 86_400_000).toISOString(),
  };
}

export function formatLicenseLabel(type?: string, value?: number, isPermanent?: number | boolean): string {
  if (isPermanent || type === 'permanent') return 'ترخيص دائم';
  if (type === 'months') {
    const v = Math.max(1, Number(value || 1));
    return v === 1 ? 'شهر واحد' : `${v} أشهر`;
  }
  if (type === 'years') {
    const v = Math.max(1, Number(value || 1));
    return v === 1 ? 'سنة واحدة' : `${v} سنوات`;
  }
  return 'مدة مخصصة';
}

export function validateStoreLicense(storeId: number): LicenseValidationResult {
  const store = db.prepare(`SELECT * FROM stores WHERE id = ?`).get(storeId) as unknown as StoreRecord | undefined;
  if (!store) {
    throw new Error('الحساب التجاري غير موجود.');
  }
  const mod = db
    .prepare(`SELECT is_active FROM system_modules WHERE code = ?`)
    .get(store.system_type) as { is_active: number } | undefined;

  const moduleActive = Boolean(mod && mod.is_active === 1);
  const isPermanent = Boolean(store.is_permanent === 1 || store.license_duration_type === 'permanent');
  const now = Date.now();
  const expMs = new Date(store.license_expires_at).getTime();
  const daysRemaining = isPermanent ? 999999 : Math.ceil((expMs - now) / (1000 * 60 * 60 * 24));

  if (store.status !== 'active') {
    return {
      valid: false,
      reason: 'تم إيقاف اشتراك المحل من قبل الإدارة الرئيسية.',
      store,
      moduleActive,
      daysRemaining,
      isPermanent,
    };
  }
  if (!moduleActive) {
    return {
      valid: false,
      reason: 'المنظومة المخصصة لهذا الحساب قيد التطوير حالياً.',
      store,
      moduleActive,
      daysRemaining,
      isPermanent,
    };
  }
  if (!isPermanent && (Number.isNaN(expMs) || expMs < now)) {
    return {
      valid: false,
      reason: 'انتهت صلاحية الترخيص. يرجى التواصل مع المدير الرئيسي للتجديد.',
      store,
      moduleActive,
      daysRemaining,
      isPermanent,
    };
  }

  return {
    valid: true,
    store,
    moduleActive,
    daysRemaining,
    isPermanent,
  };
}

export function recordStoreHeartbeat(storeId: number, clientVersion = '1.0.0'): void {
  db.prepare(`UPDATE stores SET last_seen_at = datetime('now'), client_version = ? WHERE id = ?`).run(
    clientVersion,
    storeId
  );
}

export function createCustomerAndStore(input: {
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
  permissions: Record<string, boolean>;
  adminUserId?: number;
  adminName?: string;
}) {
  const cleanEmail = normalizeEmail(input.email);
  if (!cleanEmail || !input.storeName.trim() || !input.ownerName.trim()) {
    throw new Error('اسم المحل واسم العميل والبريد الإلكتروني مطلوبة.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('صيغة البريد الإلكتروني غير صحيحة.');
  }
  const existingEmail = db.prepare(`SELECT id FROM users WHERE LOWER(TRIM(email)) = ?`).get(cleanEmail);
  const existingStoreEmail = db.prepare(`SELECT id FROM stores WHERE LOWER(TRIM(email)) = ?`).get(cleanEmail);
  if (existingEmail || existingStoreEmail) {
    throw new Error('هذا البريد الإلكتروني مسجل مسبقاً في المنظومة.');
  }

  const rawModulesInput = Array.isArray(input.allowedModules)
    ? input.allowedModules
    : input.systemType
    ? [input.systemType]
    : [];
  const moduleCheck = validateAssignableModules(rawModulesInput);
  if (moduleCheck.error) {
    throw new Error(moduleCheck.error);
  }
  const validModules = moduleCheck.validCodes;
  const requestedDefault = (input.systemType || '').trim().toLowerCase();
  const primaryModule = validModules.includes(requestedDefault) ? requestedDefault : validModules[0];

  const licCalc = computeLicenseExpirationDate({
    durationType: input.licenseDurationType,
    durationValue: input.licenseDurationValue,
    licenseDays: input.licenseDays,
    customExpiresAt: input.customExpiresAt,
  });

  const created = withTransaction(() => {
    const storeInfo = db
      .prepare(
        `INSERT INTO stores
         (name, owner_name, email, phone, system_type, status, license_expires_at,
          license_started_at, license_duration_type, license_duration_value, is_permanent,
          offline_grace_hours, permissions_json)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        input.storeName.trim(),
        input.ownerName.trim(),
        cleanEmail,
        input.phone.trim(),
        primaryModule,
        licCalc.expiresAt,
        licCalc.startedAt,
        licCalc.durationType,
        licCalc.durationValue,
        licCalc.isPermanent,
        input.offlineGraceHours ?? 72,
        JSON.stringify(input.permissions)
      );

    const storeId = Number(storeInfo.lastInsertRowid);

    const userInfo = db
      .prepare(
        `INSERT INTO users (store_id, name, email, phone, password_hash, role, permissions_json, status, email_verified_at)
         VALUES (?, ?, ?, ?, NULL, 'store_owner', ?, 'pending_verification', NULL)`
      )
      .run(storeId, input.ownerName.trim(), cleanEmail, input.phone.trim(), JSON.stringify(input.permissions));

    const userId = Number(userInfo.lastInsertRowid);

    setUserAllowedModulesInternal(userId, validModules, input.adminUserId ?? null);

    db.prepare(
      `INSERT INTO store_settings (store_id, shop_name, phone) VALUES (?, ?, ?)`
    ).run(storeId, input.storeName.trim(), input.phone.trim());

    db.prepare(
      `INSERT OR IGNORE INTO notification_settings (store_id) VALUES (?)`
    ).run(storeId);

    db.prepare(
      `INSERT INTO license_history
       (store_id, admin_user_id, admin_name, action, previous_type, previous_expires_at, new_type, new_expires_at, notes)
       VALUES (?, ?, ?, 'ISSUE_LICENSE', '', '', ?, ?, ?)`
    ).run(
      storeId,
      input.adminUserId ?? null,
      input.adminName || 'المدير الرئيسي',
      formatLicenseLabel(licCalc.durationType, licCalc.durationValue, licCalc.isPermanent),
      licCalc.isPermanent ? 'بدون انتهاء (دائم)' : licCalc.expiresAt,
      'إصدار ترخيص جديد عند إنشاء حساب العميل (بانتظار التحقق عبر OTP)'
    );

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'CREATE_CUSTOMER_STORE', 'store', ?, ?)`
    ).run(
      storeId,
      userId,
      String(storeId),
      JSON.stringify({
        systemType: primaryModule,
        allowedModules: validModules,
        email: cleanEmail,
        durationType: licCalc.durationType,
        durationValue: licCalc.durationValue,
        isPermanent: Boolean(licCalc.isPermanent),
        verificationFlow: 'email_otp',
      })
    );

    const store = db.prepare(`SELECT * FROM stores WHERE id = ?`).get(storeId) as unknown as StoreRecord;
    return {
      store,
      userId,
      ownerName: input.ownerName.trim(),
      email: cleanEmail,
      allowedModules: validModules,
    };
  });
  checkpointDatabase('PASSIVE');
  return created;
}

export function updateStoreLicense(
  storeId: number,
  adminUserId: number,
  adminName: string,
  input: {
    durationType?: LicenseDurationType;
    durationValue?: number;
    licenseExpiresAt?: string;
    offlineGraceHours?: number;
    systemType?: string;
    permissions?: Record<string, boolean>;
    renewFromCurrent?: boolean;
    notes?: string;
  }
) {
  const updated = withTransaction(() => {
    const existing = db.prepare(`SELECT * FROM stores WHERE id = ?`).get(storeId) as unknown as StoreRecord | undefined;
    if (!existing) {
      throw new Error('العميل غير موجود.');
    }

    if (input.systemType) {
      const targetCode = input.systemType.trim().toLowerCase();
      const targetMod = db
        .prepare(`SELECT code, is_active, name_ar FROM system_modules WHERE code = ?`)
        .get(targetCode) as { code: string; is_active: number; name_ar: string } | undefined;
      if (!targetMod) {
        throw new Error('نوع المنظومة المحدد غير موجود.');
      }
      if (!targetMod.is_active || !IMPLEMENTED_SYSTEM_MODULES.has(targetMod.code)) {
        throw new Error(
          `لا يمكن تحويل المحل إلى "${targetMod.name_ar}" لأنها قيد التطوير حالياً وغير جاهزة للتفعيل.`
        );
      }
    }

    const previousType = formatLicenseLabel(
      existing.license_duration_type,
      existing.license_duration_value,
      existing.is_permanent
    );
    const previousExpiresAt = existing.is_permanent ? 'بدون انتهاء (دائم)' : existing.license_expires_at;

    let licCalc: ReturnType<typeof computeLicenseExpirationDate> | null = null;
    if (input.durationType || input.licenseExpiresAt) {
      const existingExpMs = new Date(existing.license_expires_at).getTime();
      const baseDate =
        input.renewFromCurrent && !existing.is_permanent && !Number.isNaN(existingExpMs) && existingExpMs > Date.now()
          ? new Date(existingExpMs)
          : new Date();
      licCalc = computeLicenseExpirationDate({
        durationType: input.durationType,
        durationValue: input.durationValue,
        customExpiresAt: input.licenseExpiresAt,
        baseDate,
      });
    }

    db.prepare(
      `UPDATE stores
       SET license_expires_at = COALESCE(?, license_expires_at),
           license_started_at = COALESCE(?, license_started_at),
           license_duration_type = COALESCE(?, license_duration_type),
           license_duration_value = COALESCE(?, license_duration_value),
           is_permanent = COALESCE(?, is_permanent),
           offline_grace_hours = COALESCE(?, offline_grace_hours),
           system_type = COALESCE(?, system_type),
           permissions_json = COALESCE(?, permissions_json),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      licCalc ? licCalc.expiresAt : null,
      licCalc ? licCalc.startedAt : null,
      licCalc ? licCalc.durationType : null,
      licCalc ? licCalc.durationValue : null,
      licCalc ? licCalc.isPermanent : null,
      input.offlineGraceHours !== undefined ? Number(input.offlineGraceHours) : null,
      input.systemType || null,
      input.permissions ? JSON.stringify(input.permissions) : null,
      storeId
    );

    if (input.permissions) {
      db.prepare(`UPDATE users SET permissions_json = ? WHERE store_id = ? AND role = 'store_owner'`).run(
        JSON.stringify(input.permissions),
        storeId
      );
    }

    if (input.systemType) {
      const targetCode = input.systemType.trim().toLowerCase();
      const ownerRow = db
        .prepare(`SELECT id FROM users WHERE store_id = ? AND role = 'store_owner' LIMIT 1`)
        .get(storeId) as { id: number } | undefined;
      if (ownerRow) {
        db.prepare(
          `INSERT OR IGNORE INTO user_module_permissions (user_id, module_code, granted_by)
           VALUES (?, ?, ?)`
        ).run(ownerRow.id, targetCode, adminUserId);
      }
    }

    if (licCalc) {
      const newType = formatLicenseLabel(licCalc.durationType, licCalc.durationValue, licCalc.isPermanent);
      const newExpiresAt = licCalc.isPermanent ? 'بدون انتهاء (دائم)' : licCalc.expiresAt;
      db.prepare(
        `INSERT INTO license_history
         (store_id, admin_user_id, admin_name, action, previous_type, previous_expires_at, new_type, new_expires_at, notes)
         VALUES (?, ?, ?, 'RENEW_OR_UPDATE', ?, ?, ?, ?, ?)`
      ).run(
        storeId,
        adminUserId,
        adminName || 'المدير الرئيسي',
        previousType,
        previousExpiresAt,
        newType,
        newExpiresAt,
        input.notes?.trim() || 'تجديد / تعديل الترخيص من لوحة المدير الرئيسي'
      );
    }

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'ADMIN_UPDATE_LICENSE', 'store', ?, ?)`
    ).run(storeId, adminUserId, String(storeId), JSON.stringify(input));

    return db.prepare(`SELECT * FROM stores WHERE id = ?`).get(storeId);
  });
  checkpointDatabase('PASSIVE');
  return updated;
}

export function listStoreLicenseHistory(storeId: number) {
  return db
    .prepare(`SELECT * FROM license_history WHERE store_id = ? ORDER BY id DESC LIMIT 100`)
    .all(storeId);
}

export function listCustomersOverview() {
  const rows = db
    .prepare(
      `SELECT s.*,
              u.id as owner_user_id,
              u.status as owner_user_status,
              u.last_login_at,
              m.name_ar as module_name_ar,
              m.is_active as module_is_active
       FROM stores s
       LEFT JOIN users u ON u.store_id = s.id AND u.role = 'store_owner'
       LEFT JOIN system_modules m ON m.code = s.system_type
       ORDER BY s.created_at DESC`
    )
    .all() as Array<Record<string, unknown> & { owner_user_id?: number | null }>;

  const permRows = db
    .prepare(
      `SELECT user_id, module_code FROM user_module_permissions ORDER BY created_at ASC, module_code ASC`
    )
    .all() as Array<{ user_id: number; module_code: string }>;

  const permsByUser = new Map<number, string[]>();
  for (const pr of permRows) {
    const arr = permsByUser.get(pr.user_id) || [];
    arr.push(pr.module_code);
    permsByUser.set(pr.user_id, arr);
  }

  const stores = rows.map((row) => ({
    ...row,
    allowed_modules: row.owner_user_id ? permsByUser.get(Number(row.owner_user_id)) || [] : [],
  }));

  const modules = db.prepare(`SELECT * FROM system_modules ORDER BY is_active DESC, code ASC`).all();
  const releases = db
    .prepare(
      `SELECT r.*, m.name_ar as module_name_ar
       FROM app_releases r
       JOIN system_modules m ON m.code = r.module_code
       ORDER BY r.created_at DESC`
    )
    .all();

  return { stores, modules, releases };
}
