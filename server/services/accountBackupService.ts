import fs from 'node:fs';
import path from 'node:path';
import { checkpointDatabase, db, getDbPath, normalizeEmail, withTransaction } from '../db.ts';

const BACKUP_VERSION = '1.0.0';
const MAX_SNAPSHOTS = 15;
const SAFE_SNAPSHOT_NAME_RE = /^accounts-[a-zA-Z0-9._-]+\.json$/;

export interface AccountsBackupPayload {
  version: string;
  type: 'foodsystem_accounts_backup';
  reason?: string;
  exportedAt: string;
  counts: {
    stores: number;
    users: number;
    permissions: number;
  };
  systemModules: Array<Record<string, unknown>>;
  stores: Array<Record<string, unknown>>;
  storeSettings: Array<Record<string, unknown>>;
  users: Array<Record<string, unknown>>;
  userModulePermissions: Array<Record<string, unknown>>;
}

export interface SnapshotSummary {
  filename: string;
  sizeBytes: number;
  createdAt: string;
  reason: string;
  storesCount: number;
  usersCount: number;
}

function getBackupsDir(): string {
  const dir = path.resolve(path.dirname(getDbPath()), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveSafeSnapshotPath(filename: string): string {
  const clean = path.basename(String(filename || '').trim());
  if (!SAFE_SNAPSHOT_NAME_RE.test(clean)) {
    throw new Error('اسم ملف النسخة الاحتياطية غير صالح.');
  }
  const dir = getBackupsDir();
  const resolved = path.resolve(dir, clean);
  if (!resolved.startsWith(dir + path.sep)) {
    throw new Error('مسار ملف النسخة الاحتياطية غير مسموح به.');
  }
  return resolved;
}

export function exportAccountsBackup(reason = 'manual'): AccountsBackupPayload {
  checkpointDatabase('PASSIVE');
  const systemModules = db.prepare(`SELECT * FROM system_modules ORDER BY code ASC`).all() as Array<
    Record<string, unknown>
  >;
  const stores = db.prepare(`SELECT * FROM stores ORDER BY id ASC`).all() as Array<Record<string, unknown>>;
  const storeSettings = db.prepare(`SELECT * FROM store_settings ORDER BY store_id ASC`).all() as Array<
    Record<string, unknown>
  >;
  const users = db
    .prepare(
      `SELECT id, store_id, name, email, phone, password_hash, role, permissions_json, status,
              email_verified_at, last_login_at, created_at, updated_at
       FROM users
       ORDER BY id ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const userModulePermissions = db
    .prepare(
      `SELECT ump.user_id, u.email as user_email, ump.module_code, ump.granted_by, ump.created_at
       FROM user_module_permissions ump
       JOIN users u ON u.id = ump.user_id
       ORDER BY ump.user_id ASC, ump.module_code ASC`
    )
    .all() as Array<Record<string, unknown>>;

  return {
    version: BACKUP_VERSION,
    type: 'foodsystem_accounts_backup',
    reason,
    exportedAt: new Date().toISOString(),
    counts: {
      stores: stores.length,
      users: users.length,
      permissions: userModulePermissions.length,
    },
    systemModules,
    stores,
    storeSettings,
    users,
    userModulePermissions,
  };
}

export function saveAccountsBackupSnapshot(reason = 'auto'): SnapshotSummary {
  const payload = exportAccountsBackup(reason);
  const dir = getBackupsDir();
  const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'auto';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `accounts-${stamp}-${safeReason}.json`;
  const target = resolveSafeSnapshotPath(filename);

  const tmpPath = `${target}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, target);

  // Rotate older automatic snapshots
  const files = fs
    .readdirSync(dir)
    .filter((f) => SAFE_SNAPSHOT_NAME_RE.test(f))
    .map((f) => {
      const full = path.join(dir, f);
      return { f, full, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const old of files.slice(MAX_SNAPSHOTS)) {
    try {
      fs.unlinkSync(old.full);
    } catch {
      // ignore cleanup failures
    }
  }

  const st = fs.statSync(target);
  return {
    filename,
    sizeBytes: st.size,
    createdAt: payload.exportedAt,
    reason: safeReason,
    storesCount: payload.counts.stores,
    usersCount: payload.counts.users,
  };
}

export function listAccountsBackupSnapshots(): SnapshotSummary[] {
  const dir = getBackupsDir();
  const files = fs
    .readdirSync(dir)
    .filter((f) => SAFE_SNAPSHOT_NAME_RE.test(f))
    .map((filename) => {
      const full = resolveSafeSnapshotPath(filename);
      const st = fs.statSync(full);
      let storesCount = 0;
      let usersCount = 0;
      let reason = 'auto';
      let createdAt = st.mtime.toISOString();
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as Partial<AccountsBackupPayload>;
        storesCount = Number(parsed.counts?.stores ?? parsed.stores?.length ?? 0);
        usersCount = Number(parsed.counts?.users ?? parsed.users?.length ?? 0);
        if (parsed.reason) reason = String(parsed.reason);
        if (parsed.exportedAt) createdAt = String(parsed.exportedAt);
      } catch {
        // leave default metadata if unreadable
      }
      return {
        filename,
        sizeBytes: st.size,
        createdAt,
        reason,
        storesCount,
        usersCount,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return files;
}

export function restoreAccountsBackup(
  input: Record<string, unknown>,
  actorUserId: number | null
): {
  storesAdded: number;
  storesUpdated: number;
  usersAdded: number;
  usersUpdated: number;
  permissionsRestored: number;
} {
  if (!input || !Array.isArray(input.users) || !Array.isArray(input.stores)) {
    throw new Error('ملف النسخة الاحتياطية للحسابات غير صالح أو تالف.');
  }

  const storesList = input.stores as Array<Record<string, unknown>>;
  const settingsList = Array.isArray(input.storeSettings)
    ? (input.storeSettings as Array<Record<string, unknown>>)
    : [];
  const usersList = input.users as Array<Record<string, unknown>>;
  const permsList = Array.isArray(input.userModulePermissions)
    ? (input.userModulePermissions as Array<Record<string, unknown>>)
    : [];

  const result = withTransaction(() => {
    const storeIdMap = new Map<number, number>();
    let storesAdded = 0;
    let storesUpdated = 0;

    for (const st of storesList) {
      const cleanEmail = normalizeEmail(st.email);
      if (!cleanEmail) continue;
      const oldStoreId = Number(st.id || 0);
      const sysType = String(st.system_type || 'food').trim().toLowerCase();
      const modExists = db.prepare(`SELECT code FROM system_modules WHERE code = ?`).get(sysType);
      const safeSysType = modExists ? sysType : 'food';

      const existing = db
        .prepare(`SELECT id FROM stores WHERE LOWER(TRIM(email)) = ?`)
        .get(cleanEmail) as { id: number } | undefined;

      if (existing) {
        db.prepare(
          `UPDATE stores
           SET name = ?, owner_name = ?, phone = ?, system_type = ?, status = ?,
               license_expires_at = ?, license_started_at = ?, license_duration_type = ?,
               license_duration_value = ?, is_permanent = ?, offline_grace_hours = ?,
               permissions_json = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          String(st.name || ''),
          String(st.owner_name || ''),
          String(st.phone || ''),
          safeSysType,
          st.status === 'suspended' ? 'suspended' : 'active',
          String(st.license_expires_at || new Date(Date.now() + 365 * 86_400_000).toISOString()),
          st.license_started_at ? String(st.license_started_at) : null,
          String(st.license_duration_type || 'custom'),
          Number(st.license_duration_value ?? 12),
          st.is_permanent ? 1 : 0,
          Number(st.offline_grace_hours ?? 72),
          String(st.permissions_json || '{}'),
          existing.id
        );
        if (oldStoreId > 0) storeIdMap.set(oldStoreId, existing.id);
        storesUpdated++;
      } else {
        const info = db
          .prepare(
            `INSERT INTO stores
             (name, owner_name, email, phone, system_type, status, license_expires_at,
              license_started_at, license_duration_type, license_duration_value, is_permanent,
              offline_grace_hours, permissions_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            String(st.name || ''),
            String(st.owner_name || ''),
            cleanEmail,
            String(st.phone || ''),
            safeSysType,
            st.status === 'suspended' ? 'suspended' : 'active',
            String(st.license_expires_at || new Date(Date.now() + 365 * 86_400_000).toISOString()),
            st.license_started_at ? String(st.license_started_at) : null,
            String(st.license_duration_type || 'custom'),
            Number(st.license_duration_value ?? 12),
            st.is_permanent ? 1 : 0,
            Number(st.offline_grace_hours ?? 72),
            String(st.permissions_json || '{}')
          );
        if (oldStoreId > 0) storeIdMap.set(oldStoreId, Number(info.lastInsertRowid));
        storesAdded++;
      }
    }

    // Restore store_settings rows safely where missing
    for (const ss of settingsList) {
      const mappedStoreId = storeIdMap.get(Number(ss.store_id || 0));
      if (!mappedStoreId) continue;
      db.prepare(
        `INSERT OR IGNORE INTO store_settings
         (store_id, shop_name, phone, address, currency, printer_name, receipt_size, auto_print_enabled, barcode_prefix)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        mappedStoreId,
        String(ss.shop_name || 'متجر'),
        String(ss.phone || ''),
        String(ss.address || ''),
        String(ss.currency || 'د.ل'),
        String(ss.printer_name || 'الطابعة الافتراضية'),
        String(ss.receipt_size || '80mm'),
        ss.auto_print_enabled === 0 ? 0 : 1,
        String(ss.barcode_prefix || '200')
      );
    }

    const userIdByOldId = new Map<number, number>();
    const userIdByEmail = new Map<string, number>();
    let usersAdded = 0;
    let usersUpdated = 0;

    for (const u of usersList) {
      const cleanEmail = normalizeEmail(u.email);
      if (!cleanEmail) continue;
      const oldUserId = Number(u.id || 0);
      const oldStoreId = u.store_id ? Number(u.store_id) : null;
      const mappedStoreId = oldStoreId ? (storeIdMap.get(oldStoreId) ?? null) : null;
      const rawRole = String(u.role || 'cashier');
      const role =
        rawRole === 'super_admin' || rawRole === 'store_owner' || rawRole === 'chef' ? rawRole : 'cashier';
      const safeStoreId = role === 'super_admin' ? null : mappedStoreId;
      const safePwHash =
        typeof u.password_hash === 'string' && u.password_hash.includes(':') ? u.password_hash : null;

      const existing = db
        .prepare(`SELECT id, password_hash FROM users WHERE LOWER(TRIM(email)) = ?`)
        .get(cleanEmail) as { id: number; password_hash: string | null } | undefined;

      if (existing) {
        db.prepare(
          `UPDATE users
           SET store_id = COALESCE(?, store_id),
               name = ?,
               phone = ?,
               password_hash = COALESCE(?, password_hash),
               role = ?,
               permissions_json = ?,
               status = ?,
               email_verified_at = COALESCE(?, email_verified_at),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          safeStoreId,
          String(u.name || ''),
          String(u.phone || ''),
          safePwHash,
          role,
          String(u.permissions_json || '{}'),
          String(u.status || 'active'),
          u.email_verified_at ? String(u.email_verified_at) : null,
          existing.id
        );
        if (oldUserId > 0) userIdByOldId.set(oldUserId, existing.id);
        userIdByEmail.set(cleanEmail, existing.id);
        usersUpdated++;
      } else {
        const info = db
          .prepare(
            `INSERT INTO users
             (store_id, name, email, phone, password_hash, role, permissions_json, status, email_verified_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            safeStoreId,
            String(u.name || ''),
            cleanEmail,
            String(u.phone || ''),
            safePwHash,
            role,
            String(u.permissions_json || '{}'),
            String(u.status || 'pending_verification'),
            u.email_verified_at ? String(u.email_verified_at) : null
          );
        const newId = Number(info.lastInsertRowid);
        if (oldUserId > 0) userIdByOldId.set(oldUserId, newId);
        userIdByEmail.set(cleanEmail, newId);
        usersAdded++;
      }
    }

    let permissionsRestored = 0;
    const insPerm = db.prepare(
      `INSERT OR IGNORE INTO user_module_permissions (user_id, module_code, granted_by)
       VALUES (?, ?, ?)`
    );
    for (const p of permsList) {
      const modCode = String(p.module_code || '').trim().toLowerCase();
      if (!modCode) continue;
      const modExists = db.prepare(`SELECT code FROM system_modules WHERE code = ?`).get(modCode);
      if (!modExists) continue;

      const emailKey = normalizeEmail(p.user_email);
      const targetUserId =
        (emailKey ? userIdByEmail.get(emailKey) : undefined) ??
        userIdByOldId.get(Number(p.user_id || 0));
      if (!targetUserId) continue;

      insPerm.run(targetUserId, modCode, actorUserId);
      permissionsRestored++;
    }

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (NULL, ?, 'ADMIN_RESTORE_ACCOUNTS_BACKUP', 'accounts_backup', 'restore', ?)`
    ).run(
      actorUserId,
      JSON.stringify({ storesAdded, storesUpdated, usersAdded, usersUpdated, permissionsRestored })
    );

    return { storesAdded, storesUpdated, usersAdded, usersUpdated, permissionsRestored };
  });

  checkpointDatabase('TRUNCATE');
  return result;
}

export function restoreAccountsBackupSnapshot(filename: string, actorUserId: number | null) {
  const fullPath = resolveSafeSnapshotPath(filename);
  if (!fs.existsSync(fullPath)) {
    throw new Error('ملف النسخة الاحتياطية غير موجود.');
  }
  const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8')) as Record<string, unknown>;
  return restoreAccountsBackup(parsed, actorUserId);
}
