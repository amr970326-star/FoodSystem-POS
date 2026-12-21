import { db, withTransaction } from '../db.ts';
import { IMPLEMENTED_SYSTEM_MODULES } from './licenseService.ts';

export interface ModuleInfoItem {
  code: string;
  nameAr: string;
  isActive: boolean;
}

export function normalizeModuleCodes(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    const code = String(raw || '').trim().toLowerCase();
    if (code && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function validateAssignableModules(codes: string[]): {
  validCodes: string[];
  error?: string;
} {
  const normalized = normalizeModuleCodes(codes);
  if (normalized.length === 0) {
    return {
      validCodes: [],
      error: 'يجب تحديد منظومة واحدة على الأقل للمستخدم قبل حفظ الحساب أو إكمال التسجيل.',
    };
  }

  for (const code of normalized) {
    const mod = db
      .prepare(`SELECT code, name_ar, is_active FROM system_modules WHERE code = ?`)
      .get(code) as { code: string; name_ar: string; is_active: number } | undefined;
    if (!mod) {
      return {
        validCodes: [],
        error: `المنظومة (${code}) غير موجودة في النظام.`,
      };
    }
    if (!mod.is_active || !IMPLEMENTED_SYSTEM_MODULES.has(mod.code)) {
      return {
        validCodes: [],
        error: `لا يمكن منح صلاحية لمنظومة "${mod.name_ar}" لأنها قيد التطوير حالياً وغير جاهزة.`,
      };
    }
  }

  return { validCodes: normalized };
}

export function getUserAllowedModules(userId: number): string[] {
  const rows = db
    .prepare(
      `SELECT ump.module_code
       FROM user_module_permissions ump
       JOIN system_modules m ON m.code = ump.module_code
       WHERE ump.user_id = ?
       ORDER BY ump.created_at ASC, ump.module_code ASC`
    )
    .all(userId) as Array<{ module_code: string }>;

  return rows.map((r) => r.module_code);
}

export function getUserActiveAllowedModules(userId: number): string[] {
  const rows = db
    .prepare(
      `SELECT ump.module_code, m.is_active
       FROM user_module_permissions ump
       JOIN system_modules m ON m.code = ump.module_code
       WHERE ump.user_id = ? AND m.is_active = 1
       ORDER BY ump.created_at ASC, ump.module_code ASC`
    )
    .all(userId) as Array<{ module_code: string; is_active: number }>;

  return rows
    .map((r) => r.module_code)
    .filter((code) => IMPLEMENTED_SYSTEM_MODULES.has(code));
}

export function getModulesInfoByCodes(codes: string[]): ModuleInfoItem[] {
  if (codes.length === 0) return [];
  const placeholders = codes.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT code, name_ar, is_active FROM system_modules WHERE code IN (${placeholders})`
    )
    .all(...codes) as Array<{ code: string; name_ar: string; is_active: number }>;

  const map = new Map(rows.map((r) => [r.code, r]));
  return codes
    .map((code) => map.get(code))
    .filter((r): r is { code: string; name_ar: string; is_active: number } => Boolean(r))
    .map((r) => ({
      code: r.code,
      nameAr: r.name_ar,
      isActive: r.is_active === 1 && IMPLEMENTED_SYSTEM_MODULES.has(r.code),
    }));
}

export function userHasModuleAccess(userId: number, moduleCode: string): boolean {
  const cleanCode = (moduleCode || '').trim().toLowerCase();
  if (!cleanCode || !IMPLEMENTED_SYSTEM_MODULES.has(cleanCode)) return false;

  const row = db
    .prepare(
      `SELECT 1 as ok
       FROM user_module_permissions ump
       JOIN system_modules m ON m.code = ump.module_code
       WHERE ump.user_id = ? AND ump.module_code = ? AND m.is_active = 1`
    )
    .get(userId, cleanCode) as { ok: number } | undefined;

  return Boolean(row);
}

export function setUserAllowedModulesInternal(
  userId: number,
  moduleCodes: string[],
  grantedByUserId?: number | null
): void {
  db.prepare(`DELETE FROM user_module_permissions WHERE user_id = ?`).run(userId);
  const ins = db.prepare(
    `INSERT OR IGNORE INTO user_module_permissions (user_id, module_code, granted_by)
     VALUES (?, ?, ?)`
  );
  for (const code of moduleCodes) {
    ins.run(userId, code, grantedByUserId ?? null);
  }
}

export function updateStoreOwnerAllowedModules(
  storeId: number,
  adminUserId: number,
  inputModules: string[],
  preferredDefaultModule?: string
): {
  allowedModules: string[];
  primaryModule: string;
} {
  const check = validateAssignableModules(inputModules);
  if (check.error) {
    throw new Error(check.error);
  }

  return withTransaction(() => {
    const store = db
      .prepare(`SELECT id, system_type FROM stores WHERE id = ?`)
      .get(storeId) as { id: number; system_type: string } | undefined;
    if (!store) {
      throw new Error('المحل غير موجود.');
    }

    const owner = db
      .prepare(`SELECT id FROM users WHERE store_id = ? AND role = 'store_owner'`)
      .get(storeId) as { id: number } | undefined;
    if (!owner) {
      throw new Error('حساب مالك المحل غير موجود.');
    }

    const validCodes = check.validCodes;
    const pref = (preferredDefaultModule || '').trim().toLowerCase();
    const primaryModule =
      pref && validCodes.includes(pref)
        ? pref
        : validCodes.includes(store.system_type)
        ? store.system_type
        : validCodes[0];

    setUserAllowedModulesInternal(owner.id, validCodes, adminUserId);

    // Keep store default system_type aligned with an authorized module
    if (store.system_type !== primaryModule) {
      db.prepare(`UPDATE stores SET system_type = ?, updated_at = datetime('now') WHERE id = ?`).run(
        primaryModule,
        storeId
      );
    }

    // Revoke any removed module from this store's sub-users immediately so admin changes enforce across the store
    const placeholders = validCodes.map(() => '?').join(',');
    db.prepare(
      `DELETE FROM user_module_permissions
       WHERE user_id IN (SELECT id FROM users WHERE store_id = ? AND role != 'store_owner')
         AND module_code NOT IN (${placeholders})`
    ).run(storeId, ...validCodes);

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'ADMIN_UPDATE_USER_MODULES', 'user', ?, ?)`
    ).run(
      storeId,
      adminUserId,
      String(owner.id),
      JSON.stringify({ allowedModules: validCodes, primaryModule })
    );

    return { allowedModules: validCodes, primaryModule };
  });
}

export function resolveEffectiveUserSystem(
  storeId: number,
  userId: number,
  requestedModule?: string | null
): {
  activeModule: string;
  allowedModules: string[];
  allowedModulesInfo: ModuleInfoItem[];
} {
  const allowedModules = getUserActiveAllowedModules(userId);
  if (allowedModules.length === 0) {
    throw new Error('لا توجد أي منظومة مخصصة لهذا الحساب. يرجى التواصل مع المدير الرئيسي.');
  }

  const store = db
    .prepare(`SELECT system_type FROM stores WHERE id = ?`)
    .get(storeId) as { system_type: string } | undefined;

  const cleanReq = (requestedModule || '').trim().toLowerCase();
  let activeModule = allowedModules[0];
  if (cleanReq && allowedModules.includes(cleanReq)) {
    activeModule = cleanReq;
  } else if (store && allowedModules.includes(store.system_type)) {
    activeModule = store.system_type;
  }

  return {
    activeModule,
    allowedModules,
    allowedModulesInfo: getModulesInfoByCodes(allowedModules),
  };
}
