import nodemailer from 'nodemailer';

export type EmailProviderType = 'smtp' | 'resend';

export interface EmailConfigStatus {
  configured: boolean;
  provider: EmailProviderType | null;
  fromName: string;
  fromEmailMasked: string | null;
  missingVars: string[];
}

export interface SendOtpEmailResult {
  sent: boolean;
  configured: boolean;
  provider: EmailProviderType | null;
  messageId?: string;
  error?: string;
}

export function maskEmail(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  if (local.length <= 2) {
    return `${local[0] || '*'}***@${domain}`;
  }
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveProviderConfig(): {
  provider: EmailProviderType | null;
  fromName: string;
  fromEmail: string;
  missingVars: string[];
} {
  const requested = (process.env.EMAIL_PROVIDER || '').trim().toLowerCase();
  const fromName = (process.env.EMAIL_FROM_NAME || 'FoodSystem').trim() || 'FoodSystem';
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = process.env.SMTP_PASS || '';
  const resendKey = (process.env.RESEND_API_KEY || '').trim();
  const explicitFrom = (process.env.EMAIL_FROM || '').trim();

  const hasResend = Boolean(resendKey && explicitFrom);
  const hasSmtp = Boolean(smtpHost && smtpUser && smtpPass);

  if (requested === 'resend') {
    const missing: string[] = [];
    if (!resendKey) missing.push('RESEND_API_KEY');
    if (!explicitFrom) missing.push('EMAIL_FROM');
    return {
      provider: missing.length === 0 ? 'resend' : null,
      fromName,
      fromEmail: explicitFrom,
      missingVars: missing,
    };
  }

  if (requested === 'smtp') {
    const missing: string[] = [];
    if (!smtpHost) missing.push('SMTP_HOST');
    if (!smtpUser) missing.push('SMTP_USER');
    if (!smtpPass) missing.push('SMTP_PASS');
    return {
      provider: missing.length === 0 ? 'smtp' : null,
      fromName,
      fromEmail: explicitFrom || smtpUser,
      missingVars: missing,
    };
  }

  if (hasResend) {
    return {
      provider: 'resend',
      fromName,
      fromEmail: explicitFrom,
      missingVars: [],
    };
  }

  if (hasSmtp) {
    return {
      provider: 'smtp',
      fromName,
      fromEmail: explicitFrom || smtpUser,
      missingVars: [],
    };
  }

  return {
    provider: null,
    fromName,
    fromEmail: explicitFrom || smtpUser,
    missingVars: ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_FROM (أو RESEND_API_KEY + EMAIL_FROM)'],
  };
}

export function getEmailConfigStatus(): EmailConfigStatus {
  const cfg = resolveProviderConfig();
  return {
    configured: cfg.provider !== null,
    provider: cfg.provider,
    fromName: cfg.fromName,
    fromEmailMasked: cfg.fromEmail ? maskEmail(cfg.fromEmail) : null,
    missingVars: cfg.missingVars,
  };
}

function buildOtpEmailContent(params: {
  ownerName: string;
  storeName: string;
  otpCode: string;
  expiryMinutes: number;
  fromName: string;
  purpose?: 'activation' | 'password_reset';
}): { subject: string; text: string; html: string } {
  const safeOwner = escapeHtml(params.ownerName || 'صاحب المحل');
  const safeStore = escapeHtml(params.storeName || 'متجرك');
  const safeCode = escapeHtml(params.otpCode);
  const safeBrand = escapeHtml(params.fromName || 'FoodSystem');
  const minutes = params.expiryMinutes;
  const isReset = params.purpose === 'password_reset';

  const subject = isReset
    ? `رمز استعادة كلمة المرور في ${params.fromName || 'FoodSystem'}`
    : `رمز التحقق لتفعيل حسابك في ${params.fromName || 'FoodSystem'}`;

  const headingSub = isReset
    ? 'التحقق من البريد الإلكتروني لاستعادة كلمة المرور'
    : 'التحقق من البريد الإلكتروني وتفعيل الحساب';

  const text = isReset
    ? [
        `مرحباً ${params.ownerName || 'عزيزي العميل'}،`,
        '',
        `تم استلام طلب لاستعادة كلمة المرور لحسابك في منظومة ${params.fromName || 'FoodSystem'}.`,
        `يرجى استخدام رمز التحقق التالي لتأكيد بريدك الإلكتروني وتعيين كلمة مرور جديدة:`,
        '',
        `رمز التحقق: ${params.otpCode}`,
        '',
        `صلاحية الرمز: ${minutes} دقائق فقط من وقت إرسال هذه الرسالة.`,
        `تنبيه أمني: لا تشارك هذا الرمز مع أي شخص. إذا لم تطلب استعادة كلمة المرور، يمكنك تجاهل هذه الرسالة بأمان.`,
      ].join('\n')
    : [
        `مرحباً ${params.ownerName || 'عزيزي العميل'}،`,
        '',
        `تم إنشاء حساب صاحب محل "${params.storeName}" على منظومة ${params.fromName || 'FoodSystem'}.`,
        `يرجى استخدام رمز التحقق التالي لتأكيد بريدك الإلكتروني وإكمال إنشاء كلمة المرور:`,
        '',
        `رمز التحقق: ${params.otpCode}`,
        '',
        `صلاحية الرمز: ${minutes} دقائق فقط من وقت إرسال هذه الرسالة.`,
        `تنبيه أمني: لا تشارك هذا الرمز مع أي شخص. فريق ${params.fromName || 'FoodSystem'} لن يطلب منك هذا الرمز أو كلمة المرور عبر الهاتف أو البريد.`,
        '',
        `إذا لم تطلب إنشاء هذا الحساب، يمكنك تجاهل هذه الرسالة.`,
      ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#0b1120;font-family:'Segoe UI',Tahoma,Arial,sans-serif;color:#e2e8f0;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0b1120;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background-color:#111827;border:1px solid #1e293b;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#0f172a;border-bottom:1px solid #1e293b;padding:24px 28px;text-align:right;">
              <div style="font-size:20px;font-weight:700;color:#60a5fa;margin-bottom:4px;">${safeBrand}</div>
              <div style="font-size:12px;color:#94a3b8;">${headingSub}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;text-align:right;line-height:1.8;">
              <p style="margin:0 0 12px 0;font-size:15px;color:#f8fafc;">مرحباً <strong>${safeOwner}</strong>،</p>
              <p style="margin:0 0 20px 0;font-size:14px;color:#cbd5e1;">
                ${
                  isReset
                    ? `تم استلام طلب لاستعادة كلمة المرور لحساب محل <strong style="color:#ffffff;">${safeStore}</strong>. أدخل رمز التحقق التالي لإعادة تعيين كلمة المرور الخاصة بك:`
                    : `تم إنشاء حساب محل <strong style="color:#ffffff;">${safeStore}</strong> بنجاح بحالة انتظار التحقق. أدخل رمز التحقق التالي في صفحة التفعيل لتأكيد بريدك الإلكتروني ثم إنشاء كلمة المرور الخاصة بك:`
                }
              </p>

              <div style="background-color:#0b1120;border:1px solid #2563eb;border-radius:12px;padding:20px;text-align:center;margin:24px 0;">
                <div style="font-size:12px;color:#94a3b8;margin-bottom:8px;">رمز التحقق (OTP)</div>
                <div dir="ltr" style="font-size:34px;font-weight:800;letter-spacing:10px;color:#ffffff;font-family:'Courier New',monospace;">
                  ${safeCode}
                </div>
              </div>

              <div style="background-color:#1e293b;border-radius:10px;padding:12px 16px;font-size:13px;color:#e2e8f0;margin-bottom:20px;">
                ⏳ مدة صلاحية هذا الرمز: <strong style="color:#34d399;">${minutes} دقائق</strong> فقط، ويُلغى تلقائياً بعد استخدامه أو انتهاء المدة.
              </div>

              <p style="margin:0;font-size:12px;color:#94a3b8;border-top:1px solid #1e293b;padding-top:16px;">
                <strong style="color:#f59e0b;">تنبيه أمني:</strong>
                لا تشارك هذا الرمز مع أي شخص. لن يقوم ${safeBrand} بإرسال كلمات المرور عبر البريد الإلكتروني.
                إذا لم تكن تتوقع هذه الرسالة فيمكنك تجاهلها بأمان.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

async function sendViaResend(params: {
  to: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  text: string;
  html: string;
}): Promise<SendOtpEmailResult> {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `${params.fromName} <${params.fromEmail}>`,
      to: [params.to],
      subject: params.subject,
      text: params.text,
      html: params.html,
    }),
  });

  const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
  if (!response.ok) {
    return {
      sent: false,
      configured: true,
      provider: 'resend',
      error: body.message || `تعذر إرسال الرسالة عبر Resend (${response.status}).`,
    };
  }

  return {
    sent: true,
    configured: true,
    provider: 'resend',
    messageId: body.id,
  };
}

async function sendViaSmtp(params: {
  to: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  text: string;
  html: string;
}): Promise<SendOtpEmailResult> {
  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const secureEnv = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  const secure = secureEnv ? secureEnv === 'true' || secureEnv === '1' : port === 465;
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  const info = await transporter.sendMail({
    from: `"${params.fromName.replace(/"/g, '')}" <${params.fromEmail}>`,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });

  return {
    sent: true,
    configured: true,
    provider: 'smtp',
    messageId: info.messageId,
  };
}

export async function sendOtpEmail(params: {
  to: string;
  ownerName: string;
  storeName: string;
  otpCode: string;
  expiryMinutes: number;
  purpose?: 'activation' | 'password_reset';
}): Promise<SendOtpEmailResult> {
  const cfg = resolveProviderConfig();
  if (!cfg.provider) {
    return {
      sent: false,
      configured: false,
      provider: null,
      error:
        'خدمة إرسال البريد الإلكتروني غير مُعدّة بعد على السيرفر. يرجى ضبط متغيرات SMTP أو RESEND_API_KEY في البيئة.',
    };
  }

  const content = buildOtpEmailContent({
    ownerName: params.ownerName,
    storeName: params.storeName,
    otpCode: params.otpCode,
    expiryMinutes: params.expiryMinutes,
    fromName: cfg.fromName,
    purpose: params.purpose,
  });

  try {
    if (cfg.provider === 'resend') {
      return await sendViaResend({
        to: params.to,
        fromName: cfg.fromName,
        fromEmail: cfg.fromEmail,
        ...content,
      });
    }
    return await sendViaSmtp({
      to: params.to,
      fromName: cfg.fromName,
      fromEmail: cfg.fromEmail,
      ...content,
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'فشل الاتصال بخادم البريد الإلكتروني.';
    return {
      sent: false,
      configured: true,
      provider: cfg.provider,
      error: rawMsg.includes('Invalid login') || rawMsg.includes('535')
        ? 'بيانات تسجيل الدخول لخدمة البريد (اسم المستخدم أو كلمة مرور التطبيق) غير صحيحة.'
        : rawMsg.slice(0, 220),
    };
  }
}

export async function sendTestEmail(to: string): Promise<SendOtpEmailResult> {
  const cfg = resolveProviderConfig();
  if (!cfg.provider) {
    return {
      sent: false,
      configured: false,
      provider: null,
      error:
        'خدمة إرسال البريد الإلكتروني غير مُعدّة بعد على السيرفر. يرجى ضبط متغيرات SMTP أو RESEND_API_KEY في البيئة.',
    };
  }

  const subject = `رسالة اختبار اتصال البريد من ${cfg.fromName}`;
  const text = `تم الاتصال بنجاح بخدمة إرسال البريد الإلكتروني (${cfg.provider}) لمنظومة ${cfg.fromName}.`;
  const html = `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;padding:24px;background:#0b1120;color:#e2e8f0;border-radius:12px;">
    <h2 style="color:#60a5fa;margin-top:0;">${escapeHtml(cfg.fromName)}</h2>
    <p>تم التحقق بنجاح من إعدادات إرسال البريد الإلكتروني عبر <strong>${escapeHtml(cfg.provider.toUpperCase())}</strong>.</p>
    <p style="font-size:12px;color:#94a3b8;">هذه رسالة اختبار فقط ولا تحتوي على أي كلمات مرور أو رموز تحقق.</p>
  </div>`;

  try {
    if (cfg.provider === 'resend') {
      return await sendViaResend({ to, fromName: cfg.fromName, fromEmail: cfg.fromEmail, subject, text, html });
    }
    return await sendViaSmtp({ to, fromName: cfg.fromName, fromEmail: cfg.fromEmail, subject, text, html });
  } catch (err) {
    return {
      sent: false,
      configured: true,
      provider: cfg.provider,
      error: err instanceof Error ? err.message.slice(0, 220) : 'فشل إرسال رسالة الاختبار.',
    };
  }
}
