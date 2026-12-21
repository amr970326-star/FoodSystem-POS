import crypto from 'node:crypto';
import { checkpointDatabase, db, normalizeEmail, withTransaction } from '../db.ts';
import { hashPassword } from './accountService.ts';
import { maskEmail, sendOtpEmail, type SendOtpEmailResult } from './emailService.ts';
import { getUserActiveAllowedModules } from './moduleAccessService.ts';

export const OTP_PURPOSE_OWNER_ACTIVATION = 'owner_activation';
export const OTP_PURPOSE_PASSWORD_RESET = 'password_reset';
export const UNAUTHORIZED_SIGNUP_MESSAGE =
  'هذا البريد الإلكتروني غير مصرح له بالتسجيل، يرجى التواصل مع المدير';
export const OTP_EXPIRY_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const OTP_MAX_SENDS_PER_HOUR = 5;
export const SETUP_TICKET_EXPIRY_MINUTES = 15;

export function normalizeDigits(input: string): string {
  const arabicIndic = '٠١٢٣٤٥٦٧٨٩';
  const easternArabic = '۰۱۲۳۴۵۶۷۸۹';
  return input
    .replace(/[٠-٩]/g, (ch) => String(arabicIndic.indexOf(ch)))
    .replace(/[۰-۹]/g, (ch) => String(easternArabic.indexOf(ch)))
    .replace(/\s+/g, '')
    .trim();
}

function generateSixDigitOtp(): string {
  return String(crypto.randomInt(100_000, 1_000_000));
}

function hashOtpCode(code: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(code, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyOtpCodeHash(code: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(code, salt, 32);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

interface OtpRow {
  id: number;
  user_id: number;
  store_id: number | null;
  email: string;
  code_hash: string;
  purpose: string;
  attempts: number;
  max_attempts: number;
  expires_at: string;
  resend_available_at: string;
  used_at: string | null;
  invalidated_at: string | null;
  delivery_status: string;
  created_at: string;
}

export interface IssueOtpResult {
  otpId: number;
  emailMasked: string;
  expiresAt: string;
  expiryMinutes: number;
  resendAvailableAt: string;
  resendAfterSeconds: number;
  delivery: SendOtpEmailResult;
}

export function getResendRateLimitState(
  email: string,
  purpose: string = OTP_PURPOSE_OWNER_ACTIVATION
): {
  allowed: boolean;
  retryAfterSeconds: number;
  hourlyCount: number;
  reason?: string;
} {
  const cleanEmail = normalizeEmail(email);
  const oneHourAgoIso = new Date(Date.now() - 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);

  const hourly = db
    .prepare(
      `SELECT COUNT(*) as c FROM email_otp_codes
       WHERE LOWER(TRIM(email)) = ? AND purpose = ? AND created_at >= ?`
    )
    .get(cleanEmail, purpose, oneHourAgoIso) as { c: number };

  if (hourly.c >= OTP_MAX_SENDS_PER_HOUR) {
    return {
      allowed: false,
      retryAfterSeconds: 300,
      hourlyCount: hourly.c,
      reason: 'تم تجاوز الحد المسموح به لإرسال رموز التحقق خلال الساعة. يرجى المحاولة لاحقاً.',
    };
  }

  const latest = db
    .prepare(
      `SELECT resend_available_at FROM email_otp_codes
       WHERE LOWER(TRIM(email)) = ? AND purpose = ?
       ORDER BY id DESC LIMIT 1`
    )
    .get(cleanEmail, purpose) as { resend_available_at: string } | undefined;

  if (latest) {
    const availMs = new Date(latest.resend_available_at).getTime();
    const diffSec = Math.ceil((availMs - Date.now()) / 1000);
    if (diffSec > 0) {
      return {
        allowed: false,
        retryAfterSeconds: diffSec,
        hourlyCount: hourly.c,
        reason: `يرجى الانتظار ${diffSec} ثانية قبل إعادة إرسال رمز جديد.`,
      };
    }
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    hourlyCount: hourly.c,
  };
}

export async function issueAndSendActivationOtp(params: {
  userId: number;
  storeId: number | null;
  email: string;
  ownerName: string;
  storeName: string;
  skipRateLimit?: boolean;
}): Promise<IssueOtpResult> {
  const cleanEmail = normalizeEmail(params.email);

  if (!params.skipRateLimit) {
    const rate = getResendRateLimitState(cleanEmail);
    if (!rate.allowed) {
      const err = new Error(rate.reason || 'يرجى الانتظار قبل إعادة إرسال الرمز.') as Error & {
        status?: number;
        retryAfterSeconds?: number;
      };
      err.status = 429;
      err.retryAfterSeconds = rate.retryAfterSeconds;
      throw err;
    }
  }

  const rawCode = generateSixDigitOtp();
  const codeHash = hashOtpCode(rawCode);
  const now = Date.now();
  const expiresAt = new Date(now + OTP_EXPIRY_MINUTES * 60_000).toISOString();
  const resendAvailableAt = new Date(now + OTP_RESEND_COOLDOWN_SECONDS * 1000).toISOString();

  const otpId = withTransaction(() => {
    db.prepare(
      `UPDATE email_otp_codes
       SET invalidated_at = datetime('now')
       WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL`
    ).run(params.userId, OTP_PURPOSE_OWNER_ACTIVATION);

    const info = db
      .prepare(
        `INSERT INTO email_otp_codes
         (user_id, store_id, email, code_hash, purpose, attempts, max_attempts, expires_at, resend_available_at, delivery_status)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'pending')`
      )
      .run(
        params.userId,
        params.storeId,
        cleanEmail,
        codeHash,
        OTP_PURPOSE_OWNER_ACTIVATION,
        OTP_MAX_ATTEMPTS,
        expiresAt,
        resendAvailableAt
      );

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'OTP_ISSUED', 'user', ?, ?)`
    ).run(
      params.storeId,
      params.userId,
      String(params.userId),
      JSON.stringify({ emailMasked: maskEmail(cleanEmail), purpose: OTP_PURPOSE_OWNER_ACTIVATION })
    );

    return Number(info.lastInsertRowid);
  });

  const delivery = await sendOtpEmail({
    to: cleanEmail,
    ownerName: params.ownerName,
    storeName: params.storeName,
    otpCode: rawCode,
    expiryMinutes: OTP_EXPIRY_MINUTES,
  });

  db.prepare(
    `UPDATE email_otp_codes
     SET delivery_status = ?, delivery_provider = ?, delivery_error = ?
     WHERE id = ?`
  ).run(delivery.sent ? 'sent' : 'failed', delivery.provider || '', delivery.error || '', otpId);

  return {
    otpId,
    emailMasked: maskEmail(cleanEmail),
    expiresAt,
    expiryMinutes: OTP_EXPIRY_MINUTES,
    resendAvailableAt,
    resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    delivery,
  };
}

export function verifyActivationOtp(email: string, rawInputCode: string): {
  emailMasked: string;
  setupTicket: string;
  ticketExpiresAt: string;
} {
  const cleanEmail = normalizeEmail(email);
  const code = normalizeDigits(rawInputCode || '');

  if (!cleanEmail || !cleanEmail.includes('@')) {
    const err = new Error('يرجى إدخال بريد إلكتروني صحيح.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (!/^\d{6}$/.test(code)) {
    const err = new Error('رمز التحقق يجب أن يتكون من 6 أرقام.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const user = db
    .prepare(`SELECT id, store_id, email, status FROM users WHERE LOWER(TRIM(email)) = ?`)
    .get(cleanEmail) as
    | { id: number; store_id: number | null; email: string; status: string }
    | undefined;

  if (!user || (user.status !== 'pending_verification' && user.status !== 'pending_password')) {
    const err = new Error('رمز التحقق غير صحيح أو أن الحساب غير متاح للتفعيل.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (getUserActiveAllowedModules(user.id).length === 0) {
    const err = new Error(
      'لم يتم تحديد أي منظومة لهذا الحساب من قبل المدير. لا يمكن إكمال التسجيل حالياً.'
    ) as Error & { status?: number; code?: string };
    err.status = 403;
    err.code = 'NO_MODULES_ASSIGNED';
    throw err;
  }

  const otpRow = db
    .prepare(
      `SELECT * FROM email_otp_codes
       WHERE user_id = ? AND LOWER(TRIM(email)) = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(user.id, cleanEmail, OTP_PURPOSE_OWNER_ACTIVATION) as unknown as OtpRow | undefined;

  if (!otpRow) {
    const err = new Error('لا يوجد رمز تحقق نشط لهذا البريد الإلكتروني. يرجى إعادة إرسال رمز جديد.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  if (new Date(otpRow.expires_at).getTime() < Date.now()) {
    db.prepare(`UPDATE email_otp_codes SET invalidated_at = datetime('now') WHERE id = ?`).run(otpRow.id);
    const err = new Error('انتهت صلاحية رمز التحقق. يرجى إعادة إرسال رمز جديد.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = 400;
    err.code = 'OTP_EXPIRED';
    throw err;
  }

  if (otpRow.attempts >= otpRow.max_attempts) {
    db.prepare(`UPDATE email_otp_codes SET invalidated_at = datetime('now') WHERE id = ?`).run(otpRow.id);
    const err = new Error('تم تجاوز الحد الأقصى للمحاولات. يرجى إعادة إرسال رمز تحقق جديد.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = 429;
    err.code = 'OTP_LOCKED';
    throw err;
  }

  const isMatch = verifyOtpCodeHash(code, otpRow.code_hash);
  if (!isMatch) {
    const nextAttempts = otpRow.attempts + 1;
    const locked = nextAttempts >= otpRow.max_attempts;
    if (locked) {
      db.prepare(
        `UPDATE email_otp_codes SET attempts = ?, invalidated_at = datetime('now') WHERE id = ?`
      ).run(nextAttempts, otpRow.id);
      const err = new Error(
        'تم إدخال رمز غير صحيح لآخر مرة وتجاوز الحد الأقصى للمحاولات. يرجى طلب رمز تحقق جديد.'
      ) as Error & { status?: number; code?: string; remainingAttempts?: number };
      err.status = 429;
      err.code = 'OTP_LOCKED';
      err.remainingAttempts = 0;
      throw err;
    }

    db.prepare(`UPDATE email_otp_codes SET attempts = ? WHERE id = ?`).run(nextAttempts, otpRow.id);
    const remaining = otpRow.max_attempts - nextAttempts;
    const err = new Error(`رمز التحقق غير صحيح. المحاولات المتبقية: ${remaining}.`) as Error & {
      status?: number;
      code?: string;
      remainingAttempts?: number;
    };
    err.status = 400;
    err.code = 'OTP_INVALID';
    err.remainingAttempts = remaining;
    throw err;
  }

  const setupTicket = crypto.randomBytes(32).toString('hex');
  const ticketHash = crypto.createHash('sha256').update(setupTicket).digest('hex');
  const ticketExpiresAt = new Date(Date.now() + SETUP_TICKET_EXPIRY_MINUTES * 60_000).toISOString();

  withTransaction(() => {
    db.prepare(`UPDATE email_otp_codes SET used_at = datetime('now') WHERE id = ?`).run(otpRow.id);
    db.prepare(
      `UPDATE email_otp_codes
       SET invalidated_at = datetime('now')
       WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL`
    ).run(user.id, OTP_PURPOSE_OWNER_ACTIVATION);

    db.prepare(
      `UPDATE users SET email_verified_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
    ).run(user.id);

    db.prepare(
      `UPDATE password_tokens
       SET used_at = datetime('now')
       WHERE user_id = ? AND purpose = 'otp_password_setup' AND used_at IS NULL`
    ).run(user.id);

    db.prepare(
      `INSERT INTO password_tokens (user_id, token_hash, expires_at, purpose)
       VALUES (?, ?, ?, 'otp_password_setup')`
    ).run(user.id, ticketHash, ticketExpiresAt);

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'EMAIL_VERIFIED_VIA_OTP', 'user', ?, '{}')`
    ).run(user.store_id, user.id, String(user.id));
  });

  return {
    emailMasked: maskEmail(cleanEmail),
    setupTicket,
    ticketExpiresAt,
  };
}

export function completeOwnerPasswordSetup(params: {
  email: string;
  setupTicket: string;
  password: string;
  confirmPassword: string;
}): { email: string; userId: number; storeId: number | null } {
  const cleanEmail = normalizeEmail(params.email);
  const ticket = (params.setupTicket || '').trim();
  const password = params.password || '';
  const confirmPassword = params.confirmPassword || '';

  if (!cleanEmail || !ticket) {
    const err = new Error('جلسة تعيين كلمة المرور غير صالحة. يرجى التحقق من البريد مجدداً.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  if (password.length < 8) {
    const err = new Error('كلمة المرور يجب أن لا تقل عن 8 أحرف.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (password !== confirmPassword) {
    const err = new Error('كلمتا المرور غير متطابقتين.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const ticketHash = crypto.createHash('sha256').update(ticket).digest('hex');

  const row = db
    .prepare(
      `SELECT pt.id as token_id, pt.user_id, pt.expires_at, pt.used_at,
              u.email, u.store_id, u.status, u.email_verified_at
       FROM password_tokens pt
       JOIN users u ON u.id = pt.user_id
       WHERE pt.token_hash = ? AND pt.purpose = 'otp_password_setup' AND LOWER(TRIM(u.email)) = ?`
    )
    .get(ticketHash, cleanEmail) as
    | {
        token_id: number;
        user_id: number;
        expires_at: string;
        used_at: string | null;
        email: string;
        store_id: number | null;
        status: string;
        email_verified_at: string | null;
      }
    | undefined;

  if (!row) {
    const err = new Error('رمز جلسة إنشاء كلمة المرور غير صالح.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (row.used_at) {
    const err = new Error('تم استخدام هذه الجلسة مسبقاً. يرجى تسجيل الدخول أو إعادة التحقق.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    const err = new Error('انتهت مهلة إنشاء كلمة المرور. يرجى إعادة التحقق من بريدك الإلكتروني.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }
  if (!row.email_verified_at) {
    const err = new Error('يجب إكمال التحقق من البريد الإلكتروني أولاً قبل إنشاء كلمة المرور.') as Error & {
      status?: number;
    };
    err.status = 403;
    throw err;
  }
  if (row.status === 'suspended') {
    const err = new Error('تم إيقاف هذا الحساب من قبل الإدارة.') as Error & { status?: number };
    err.status = 403;
    throw err;
  }

  if (getUserActiveAllowedModules(row.user_id).length === 0) {
    const err = new Error(
      'لم يتم تحديد أي منظومة لهذا الحساب من قبل المدير. لا يمكن إكمال التسجيل حالياً.'
    ) as Error & { status?: number; code?: string };
    err.status = 403;
    err.code = 'NO_MODULES_ASSIGNED';
    throw err;
  }

  const passwordHash = hashPassword(password);

  withTransaction(() => {
    db.prepare(
      `UPDATE users
       SET password_hash = ?,
           status = CASE WHEN status IN ('pending_verification', 'pending_password') THEN 'active' ELSE status END,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(passwordHash, row.user_id);

    db.prepare(`UPDATE password_tokens SET used_at = datetime('now') WHERE id = ?`).run(row.token_id);

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'OWNER_ACTIVATED_VIA_OTP', 'user', ?, '{}')`
    ).run(row.store_id, row.user_id, String(row.user_id));
  });

  checkpointDatabase('PASSIVE');
  return { email: row.email, userId: row.user_id, storeId: row.store_id };
}

export async function issueAndSendPasswordResetOtp(params: {
  userId: number;
  storeId: number | null;
  email: string;
  ownerName: string;
  storeName: string;
}): Promise<IssueOtpResult> {
  const cleanEmail = normalizeEmail(params.email);

  const rate = getResendRateLimitState(cleanEmail, OTP_PURPOSE_PASSWORD_RESET);
  if (!rate.allowed) {
    const err = new Error(rate.reason || 'يرجى الانتظار قبل إعادة إرسال الرمز.') as Error & {
      status?: number;
      retryAfterSeconds?: number;
    };
    err.status = 429;
    err.retryAfterSeconds = rate.retryAfterSeconds;
    throw err;
  }

  const rawCode = generateSixDigitOtp();
  const codeHash = hashOtpCode(rawCode);
  const now = Date.now();
  const expiresAt = new Date(now + OTP_EXPIRY_MINUTES * 60_000).toISOString();
  const resendAvailableAt = new Date(now + OTP_RESEND_COOLDOWN_SECONDS * 1000).toISOString();

  const otpId = withTransaction(() => {
    db.prepare(
      `UPDATE email_otp_codes
       SET invalidated_at = datetime('now')
       WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL`
    ).run(params.userId, OTP_PURPOSE_PASSWORD_RESET);

    const info = db
      .prepare(
        `INSERT INTO email_otp_codes
         (user_id, store_id, email, code_hash, purpose, attempts, max_attempts, expires_at, resend_available_at, delivery_status)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, 'pending')`
      )
      .run(
        params.userId,
        params.storeId,
        cleanEmail,
        codeHash,
        OTP_PURPOSE_PASSWORD_RESET,
        OTP_MAX_ATTEMPTS,
        expiresAt,
        resendAvailableAt
      );

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'PASSWORD_RESET_OTP_ISSUED', 'user', ?, ?)`
    ).run(
      params.storeId,
      params.userId,
      String(params.userId),
      JSON.stringify({ emailMasked: maskEmail(cleanEmail), purpose: OTP_PURPOSE_PASSWORD_RESET })
    );

    return Number(info.lastInsertRowid);
  });

  const delivery = await sendOtpEmail({
    to: cleanEmail,
    ownerName: params.ownerName,
    storeName: params.storeName,
    otpCode: rawCode,
    expiryMinutes: OTP_EXPIRY_MINUTES,
    purpose: 'password_reset',
  });

  db.prepare(
    `UPDATE email_otp_codes
     SET delivery_status = ?, delivery_provider = ?, delivery_error = ?
     WHERE id = ?`
  ).run(delivery.sent ? 'sent' : 'failed', delivery.provider || '', delivery.error || '', otpId);

  return {
    otpId,
    emailMasked: maskEmail(cleanEmail),
    expiresAt,
    expiryMinutes: OTP_EXPIRY_MINUTES,
    resendAvailableAt,
    resendAfterSeconds: OTP_RESEND_COOLDOWN_SECONDS,
    delivery,
  };
}

export function verifyPasswordResetOtp(email: string, rawInputCode: string): {
  emailMasked: string;
  resetTicket: string;
  ticketExpiresAt: string;
} {
  const cleanEmail = normalizeEmail(email);
  const code = normalizeDigits(rawInputCode || '');

  if (!cleanEmail || !cleanEmail.includes('@')) {
    const err = new Error('يرجى إدخال بريد إلكتروني صحيح.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (!/^\d{6}$/.test(code)) {
    const err = new Error('رمز التحقق يجب أن يتكون من 6 أرقام.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const user = db
    .prepare(`SELECT id, store_id, email, role, status FROM users WHERE LOWER(TRIM(email)) = ?`)
    .get(cleanEmail) as
    | { id: number; store_id: number | null; email: string; role: string; status: string }
    | undefined;

  if (!user || user.status !== 'active') {
    const err = new Error('رمز التحقق غير صحيح أو أن الحساب غير نشط.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (user.role !== 'super_admin' && getUserActiveAllowedModules(user.id).length === 0) {
    const err = new Error(
      'لم يتم تحديد أي منظومة لهذا الحساب من قبل المدير. يرجى التواصل مع المدير.'
    ) as Error & { status?: number; code?: string };
    err.status = 403;
    err.code = 'NO_MODULES_ASSIGNED';
    throw err;
  }

  const otpRow = db
    .prepare(
      `SELECT * FROM email_otp_codes
       WHERE user_id = ? AND LOWER(TRIM(email)) = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(user.id, cleanEmail, OTP_PURPOSE_PASSWORD_RESET) as unknown as OtpRow | undefined;

  if (!otpRow) {
    const err = new Error('لا يوجد رمز استعادة نشط لهذا البريد الإلكتروني. يرجى طلب رمز جديد.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  if (new Date(otpRow.expires_at).getTime() < Date.now()) {
    db.prepare(`UPDATE email_otp_codes SET invalidated_at = datetime('now') WHERE id = ?`).run(otpRow.id);
    const err = new Error('انتهت صلاحية رمز التحقق. يرجى طلب رمز جديد.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = 400;
    err.code = 'OTP_EXPIRED';
    throw err;
  }

  if (otpRow.attempts >= otpRow.max_attempts) {
    db.prepare(`UPDATE email_otp_codes SET invalidated_at = datetime('now') WHERE id = ?`).run(otpRow.id);
    const err = new Error('تم تجاوز الحد الأقصى للمحاولات. يرجى طلب رمز جديد.') as Error & {
      status?: number;
      code?: string;
    };
    err.status = 429;
    err.code = 'OTP_LOCKED';
    throw err;
  }

  const isMatch = verifyOtpCodeHash(code, otpRow.code_hash);
  if (!isMatch) {
    const nextAttempts = otpRow.attempts + 1;
    const locked = nextAttempts >= otpRow.max_attempts;
    if (locked) {
      db.prepare(
        `UPDATE email_otp_codes SET attempts = ?, invalidated_at = datetime('now') WHERE id = ?`
      ).run(nextAttempts, otpRow.id);
      const err = new Error(
        'تم إدخال رمز غير صحيح لآخر مرة وتجاوز الحد الأقصى للمحاولات. يرجى طلب رمز جديد.'
      ) as Error & { status?: number; code?: string; remainingAttempts?: number };
      err.status = 429;
      err.code = 'OTP_LOCKED';
      err.remainingAttempts = 0;
      throw err;
    }

    db.prepare(`UPDATE email_otp_codes SET attempts = ? WHERE id = ?`).run(nextAttempts, otpRow.id);
    const remaining = otpRow.max_attempts - nextAttempts;
    const err = new Error(`رمز التحقق غير صحيح. المحاولات المتبقية: ${remaining}.`) as Error & {
      status?: number;
      code?: string;
      remainingAttempts?: number;
    };
    err.status = 400;
    err.code = 'OTP_INVALID';
    err.remainingAttempts = remaining;
    throw err;
  }

  const resetTicket = crypto.randomBytes(32).toString('hex');
  const ticketHash = crypto.createHash('sha256').update(resetTicket).digest('hex');
  const ticketExpiresAt = new Date(Date.now() + SETUP_TICKET_EXPIRY_MINUTES * 60_000).toISOString();

  withTransaction(() => {
    db.prepare(`UPDATE email_otp_codes SET used_at = datetime('now') WHERE id = ?`).run(otpRow.id);
    db.prepare(
      `UPDATE email_otp_codes
       SET invalidated_at = datetime('now')
       WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL`
    ).run(user.id, OTP_PURPOSE_PASSWORD_RESET);

    db.prepare(
      `UPDATE password_tokens
       SET used_at = datetime('now')
       WHERE user_id = ? AND purpose = 'otp_password_reset' AND used_at IS NULL`
    ).run(user.id);

    db.prepare(
      `INSERT INTO password_tokens (user_id, token_hash, expires_at, purpose)
       VALUES (?, ?, ?, 'otp_password_reset')`
    ).run(user.id, ticketHash, ticketExpiresAt);

    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'PASSWORD_RESET_OTP_VERIFIED', 'user', ?, '{}')`
    ).run(user.store_id, user.id, String(user.id));
  });

  return {
    emailMasked: maskEmail(cleanEmail),
    resetTicket,
    ticketExpiresAt,
  };
}

export function completePasswordReset(params: {
  email: string;
  resetTicket: string;
  password: string;
  confirmPassword: string;
}): { email: string } {
  const cleanEmail = normalizeEmail(params.email);
  const ticket = (params.resetTicket || '').trim();
  const password = params.password || '';
  const confirmPassword = params.confirmPassword || '';

  if (!cleanEmail || !ticket) {
    const err = new Error('جلسة استعادة كلمة المرور غير صالحة. يرجى التحقق من البريد مجدداً.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  if (password.length < 8) {
    const err = new Error('كلمة المرور يجب أن لا تقل عن 8 أحرف.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (password !== confirmPassword) {
    const err = new Error('كلمتا المرور غير متطابقتين.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const ticketHash = crypto.createHash('sha256').update(ticket).digest('hex');

  const row = db
    .prepare(
      `SELECT pt.id as token_id, pt.user_id, pt.expires_at, pt.used_at,
              u.email, u.store_id, u.role, u.status
       FROM password_tokens pt
       JOIN users u ON u.id = pt.user_id
       WHERE pt.token_hash = ? AND pt.purpose = 'otp_password_reset' AND LOWER(TRIM(u.email)) = ?`
    )
    .get(ticketHash, cleanEmail) as
    | {
        token_id: number;
        user_id: number;
        expires_at: string;
        used_at: string | null;
        email: string;
        store_id: number | null;
        role: string;
        status: string;
      }
    | undefined;

  if (!row) {
    const err = new Error('رمز جلسة استعادة كلمة المرور غير صالح.') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (row.used_at) {
    const err = new Error('تم استخدام هذه الجلسة مسبقاً. يرجى تسجيل الدخول أو طلب رمز جديد.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    const err = new Error('انتهت مهلة استعادة كلمة المرور. يرجى إعادة التحقق من بريدك الإلكتروني.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }
  if (row.status === 'suspended') {
    const err = new Error('تم إيقاف هذا الحساب من قبل الإدارة.') as Error & { status?: number };
    err.status = 403;
    throw err;
  }
  if (row.status !== 'active') {
    const err = new Error('هذا الحساب غير مفعّل بعد. يرجى استخدام خيار «إنشاء حساب» لتفعيله.') as Error & {
      status?: number;
    };
    err.status = 400;
    throw err;
  }

  const passwordHash = hashPassword(password);

  withTransaction(() => {
    db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
      passwordHash,
      row.user_id
    );
    db.prepare(`UPDATE password_tokens SET used_at = datetime('now') WHERE id = ?`).run(row.token_id);
    db.prepare(
      `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
       VALUES (?, ?, 'PASSWORD_RESET_VIA_OTP', 'user', ?, '{}')`
    ).run(row.store_id, row.user_id, String(row.user_id));
  });

  checkpointDatabase('PASSIVE');
  return { email: row.email };
}

export function getPendingActivationMeta(email: string): {
  isPending: boolean;
  emailMasked?: string;
  resendAfterSeconds?: number;
  expiresAt?: string | null;
} {
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail) return { isPending: false };

  const user = db
    .prepare(`SELECT id, status FROM users WHERE LOWER(TRIM(email)) = ?`)
    .get(cleanEmail) as { id: number; status: string } | undefined;

  if (!user || (user.status !== 'pending_verification' && user.status !== 'pending_password')) {
    return { isPending: false };
  }

  const latest = db
    .prepare(
      `SELECT expires_at, resend_available_at FROM email_otp_codes
       WHERE user_id = ? AND purpose = ? AND used_at IS NULL AND invalidated_at IS NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(user.id, OTP_PURPOSE_OWNER_ACTIVATION) as
    | { expires_at: string; resend_available_at: string }
    | undefined;

  const resendAfterSeconds = latest
    ? Math.max(0, Math.ceil((new Date(latest.resend_available_at).getTime() - Date.now()) / 1000))
    : 0;

  return {
    isPending: true,
    emailMasked: maskEmail(cleanEmail),
    resendAfterSeconds,
    expiresAt: latest?.expires_at || null,
  };
}
