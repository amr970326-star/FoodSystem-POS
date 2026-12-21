import crypto from 'node:crypto';
import { checkpointDatabase, db, normalizeEmail, withTransaction } from '../db.ts';

const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

export interface AuthPayload {
  userId: number;
  storeId: number | null;
  role: 'super_admin' | 'store_owner' | 'cashier' | 'chef';
  email: string;
  name: string;
  exp: number;
}

export interface UserRow {
  id: number;
  store_id: number | null;
  name: string;
  email: string;
  phone: string;
  password_hash: string | null;
  role: 'super_admin' | 'store_owner' | 'cashier' | 'chef';
  permissions_json: string;
  status: string;
  last_login_at: string | null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | null): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function signSessionToken(payload: Omit<AuthPayload, 'exp'>): string {
  const fullPayload: AuthPayload = {
    ...payload,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 7, // 7 days
  };
  const body = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): AuthPayload | null {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AuthPayload;
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isSuperAdminInitialized(): boolean {
  if (process.env.SUPER_ADMIN_EMAIL && process.env.SUPER_ADMIN_PASSWORD) {
    return true;
  }
  const row = db
    .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'super_admin'`)
    .get() as { c: number };
  return row.c > 0;
}

export function bootstrapSuperAdmin(name: string, email: string, password: string): UserRow {
  if (isSuperAdminInitialized()) {
    throw new Error('تم إعداد حساب المدير الرئيسي مسبقاً ولا يمكن إعادة إنشائه.');
  }
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail || !password || password.length < 8) {
    throw new Error('يرجى إدخال بريد إلكتروني صحيح وكلمة مرور لا تقل عن 8 أحرف.');
  }

  const created = withTransaction(() => {
    const existing = db
      .prepare(`SELECT COUNT(*) as c FROM users WHERE role = 'super_admin'`)
      .get() as { c: number };
    if (existing.c > 0) {
      throw new Error('تم إعداد حساب المدير الرئيسي مسبقاً.');
    }
    const dup = db.prepare(`SELECT id FROM users WHERE LOWER(TRIM(email)) = ?`).get(cleanEmail);
    if (dup) {
      throw new Error('هذا البريد الإلكتروني مسجل مسبقاً في قاعدة البيانات.');
    }
    const hash = hashPassword(password);
    const info = db
      .prepare(
        `INSERT INTO users (store_id, name, email, phone, password_hash, role, permissions_json, status)
         VALUES (NULL, ?, ?, '', ?, 'super_admin', '{"all":true}', 'active')`
      )
      .run(name.trim() || 'المدير الرئيسي', cleanEmail, hash);

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (NULL, ?, 'BOOTSTRAP_SUPER_ADMIN', 'user', ?, ?)`
    ).run(info.lastInsertRowid, String(info.lastInsertRowid), JSON.stringify({ email: cleanEmail }));

    return db.prepare(`SELECT * FROM users WHERE id = ?`).get(info.lastInsertRowid) as unknown as UserRow;
  });
  checkpointDatabase('PASSIVE');
  return created;
}

export function createPasswordResetToken(userId: number): { rawToken: string; expiresAt: string } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24).toISOString(); // 24 hours

  db.prepare(`UPDATE password_tokens SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL`).run(userId);
  db.prepare(`INSERT INTO password_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)`).run(
    userId,
    tokenHash,
    expiresAt
  );

  return { rawToken, expiresAt };
}

export function redeemPasswordToken(rawToken: string, newPassword: string): { email: string } {
  if (!rawToken || !newPassword || newPassword.length < 8) {
    throw new Error('كلمة المرور يجب أن لا تقل عن 8 أحرف.');
  }
  const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
  const row = db
    .prepare(
      `SELECT pt.id as token_id, pt.user_id, pt.expires_at, pt.used_at, u.email
       FROM password_tokens pt
       JOIN users u ON u.id = pt.user_id
       WHERE pt.token_hash = ? AND pt.purpose = 'legacy'`
    )
    .get(tokenHash) as
    | { token_id: number; user_id: number; expires_at: string; used_at: string | null; email: string }
    | undefined;

  if (!row) {
    throw new Error('رابط تعيين كلمة المرور غير صالح.');
  }
  if (row.used_at) {
    throw new Error('تم استخدام هذا الرابط مسبقاً.');
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    throw new Error('انتهت صلاحية رابط تعيين كلمة المرور. يرجى طلب رابط جديد من المدير.');
  }

  const hash = hashPassword(newPassword);
  withTransaction(() => {
    db.prepare(
      `UPDATE users SET password_hash = ?, status = CASE WHEN status = 'pending_password' THEN 'active' ELSE status END, updated_at = datetime('now') WHERE id = ?`
    ).run(hash, row.user_id);
    db.prepare(`UPDATE password_tokens SET used_at = datetime('now') WHERE id = ?`).run(row.token_id);
    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (NULL, ?, 'PASSWORD_SET_VIA_TOKEN', 'user', ?, '{}')`
    ).run(row.user_id, String(row.user_id));
  });

  return { email: row.email };
}

export function authenticateUser(email: string, password: string): {
  user: UserRow;
  envSuperAdmin?: boolean;
} {
  const cleanEmail = normalizeEmail(email);

  // Check env-configured Super Admin if defined, while honoring explicit OTP password resets saved in DB
  const envEmail = normalizeEmail(process.env.SUPER_ADMIN_EMAIL);
  const envPassword = process.env.SUPER_ADMIN_PASSWORD;
  if (envEmail && envPassword && cleanEmail === envEmail) {
    let existing = db
      .prepare(`SELECT * FROM users WHERE LOWER(TRIM(email)) = ? AND role = 'super_admin'`)
      .get(cleanEmail) as unknown as UserRow | undefined;

    if (existing && existing.status === 'suspended') {
      throw new Error('تم إيقاف هذا الحساب من قبل الإدارة.');
    }

    // Check if the owner explicitly reset their password via verified email OTP
    const hasOtpReset = existing
      ? Boolean(
          db
            .prepare(
              `SELECT 1 as ok FROM audit_logs WHERE user_id = ? AND action = 'PASSWORD_RESET_VIA_OTP' LIMIT 1`
            )
            .get(existing.id)
        )
      : false;

    // 1. Always allow login if the stored DB password hash matches (supports OTP resets seamlessly)
    if (existing && existing.password_hash && verifyPassword(password, existing.password_hash)) {
      db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(existing.id);
      return { user: existing, envSuperAdmin: !hasOtpReset };
    }

    // 2. Allow env password if DB row doesn't exist yet OR hasn't been explicitly overridden by OTP reset
    const passBuf = Buffer.from(password);
    const envBuf = Buffer.from(envPassword);
    if (!hasOtpReset && passBuf.length === envBuf.length && crypto.timingSafeEqual(passBuf, envBuf)) {
      if (!existing) {
        const info = db
          .prepare(
            `INSERT INTO users (store_id, name, email, phone, password_hash, role, permissions_json, status)
             VALUES (NULL, 'المدير الرئيسي', ?, '', ?, 'super_admin', '{"all":true}', 'active')`
          )
          .run(cleanEmail, hashPassword(envPassword));
        existing = db.prepare(`SELECT * FROM users WHERE id = ?`).get(info.lastInsertRowid) as unknown as UserRow;
        checkpointDatabase('PASSIVE');
      }
      db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(existing.id);
      return { user: existing, envSuperAdmin: true };
    }

    throw new Error('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
  }

  const user = db
    .prepare(`SELECT * FROM users WHERE LOWER(TRIM(email)) = ?`)
    .get(cleanEmail) as unknown as UserRow | undefined;
  if (!user) {
    throw new Error('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
  }
  if (user.status === 'pending_verification' || user.status === 'pending_password' || !user.password_hash) {
    const err = new Error(
      'لم يتم تفعيل هذا الحساب بعد. يرجى التحقق من بريدك الإلكتروني باستخدام رمز التحقق (OTP) وإنشاء كلمة المرور.'
    ) as Error & { code?: string };
    err.code = 'PENDING_VERIFICATION';
    throw err;
  }
  if (user.status === 'suspended') {
    throw new Error('تم إيقاف هذا الحساب من قبل الإدارة.');
  }
  if (!verifyPassword(password, user.password_hash)) {
    throw new Error('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
  }

  db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(user.id);
  return { user };
}

export function createStoreSubUser(
  storeId: number,
  data: {
    name: string;
    email: string;
    phone?: string;
    password: string;
    role?: 'cashier' | 'chef';
    permissions: Record<string, boolean>;
    allowedModules?: string[];
  },
  grantedByUserId?: number | null
) {
  const cleanEmail = normalizeEmail(data.email);
  const role: 'cashier' | 'chef' = data.role === 'chef' ? 'chef' : 'cashier';
  if (!cleanEmail || !data.name.trim() || data.password.length < 8) {
    throw new Error('الاسم واسم المستخدم/البريد وكلمة المرور (8 أحرف على الأقل) مطلوبة.');
  }
  const existing = db.prepare(`SELECT id FROM users WHERE LOWER(TRIM(email)) = ?`).get(cleanEmail);
  if (existing) {
    throw new Error('اسم المستخدم أو البريد الإلكتروني مسجل مسبقاً.');
  }

  const hash = hashPassword(data.password);

  const created = withTransaction(() => {
    const ownerRow = db
      .prepare(`SELECT id FROM users WHERE store_id = ? AND role = 'store_owner' LIMIT 1`)
      .get(storeId) as { id: number } | undefined;

    let ownerModules: string[] = [];
    if (ownerRow) {
      const mRows = db
        .prepare(
          `SELECT ump.module_code FROM user_module_permissions ump
           JOIN system_modules m ON m.code = ump.module_code
           WHERE ump.user_id = ? AND m.is_active = 1`
        )
        .all(ownerRow.id) as Array<{ module_code: string }>;
      ownerModules = mRows.map((r) => r.module_code);
    }
    if (ownerModules.length === 0) {
      const storeRow = db.prepare(`SELECT system_type FROM stores WHERE id = ?`).get(storeId) as
        | { system_type: string }
        | undefined;
      if (storeRow?.system_type) ownerModules = [storeRow.system_type];
    }

    let modulesToGrant = ownerModules;
    if (Array.isArray(data.allowedModules) && data.allowedModules.length > 0) {
      const allowedSet = new Set(ownerModules);
      modulesToGrant = data.allowedModules
        .map((c) => String(c || '').trim().toLowerCase())
        .filter((c) => allowedSet.has(c));
    }
    if (modulesToGrant.length === 0) {
      throw new Error('لا توجد منظومات مصرح بها لمنحها لهذا الموظف.');
    }

    const info = db
      .prepare(
        `INSERT INTO users (store_id, name, email, phone, password_hash, role, permissions_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`
      )
      .run(storeId, data.name.trim(), cleanEmail, data.phone?.trim() || '', hash, role, JSON.stringify(data.permissions || {}));

    const newUserId = Number(info.lastInsertRowid);
    const insPerm = db.prepare(
      `INSERT OR IGNORE INTO user_module_permissions (user_id, module_code, granted_by) VALUES (?, ?, ?)`
    );
    for (const code of new Set(modulesToGrant)) {
      insPerm.run(newUserId, code, grantedByUserId ?? ownerRow?.id ?? null);
    }

    return db
      .prepare(`SELECT id, store_id, name, email, phone, role, permissions_json, status, last_login_at, created_at FROM users WHERE id = ?`)
      .get(newUserId);
  });
  checkpointDatabase('PASSIVE');
  return created;
}

export function updateStoreSubUserPermissions(
  storeId: number,
  targetUserId: number,
  permissions: Record<string, boolean>
) {
  const existing = db
    .prepare(`SELECT id, role FROM users WHERE id = ? AND store_id = ?`)
    .get(targetUserId, storeId) as { id: number; role: string } | undefined;
  if (!existing) throw new Error('المستخدم غير موجود.');
  if (existing.role === 'store_owner') {
    throw new Error('لا يمكن تعديل صلاحيات مالك المنشأة.');
  }
  db.prepare(`UPDATE users SET permissions_json = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`).run(
    JSON.stringify(permissions || {}),
    targetUserId,
    storeId
  );
  checkpointDatabase('PASSIVE');
  return db
    .prepare(`SELECT id, store_id, name, email, phone, role, permissions_json, status, last_login_at, created_at FROM users WHERE id = ?`)
    .get(targetUserId);
}
