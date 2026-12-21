import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest, setAuthToken } from '../../core/api';
import { cacheLicenseSnapshot } from '../../core/offlineDb';
import type { AuthUser, LicenseInfo } from '../../core/types';

interface OwnerActivationFlowProps {
  initialEmail?: string;
  initialEmailMasked?: string;
  skipEmailStep?: boolean;
  onAuthenticated?: (user: AuthUser, license: LicenseInfo | null) => void;
  onBackToLogin: (prefillEmail?: string) => void;
}

type ActivationStep = 'email' | 'otp' | 'password' | 'done';

function normalizeDigitChar(value: string): string {
  const arabicIndic = '٠١٢٣٤٥٦٧٨٩';
  const easternArabic = '۰۱۲۳۴۵۶۷۸۹';
  return value
    .replace(/[٠-٩]/g, (c) => String(arabicIndic.indexOf(c)))
    .replace(/[۰-۹]/g, (c) => String(easternArabic.indexOf(c)))
    .replace(/\D/g, '');
}

function maskEmailClient(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return clean;
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  if (local.length <= 2) return `${local[0] || '*'}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
}

export const OwnerActivationFlow: React.FC<OwnerActivationFlowProps> = ({
  initialEmail = '',
  initialEmailMasked = '',
  skipEmailStep = false,
  onAuthenticated,
  onBackToLogin,
}) => {
  const [step, setStep] = useState<ActivationStep>(
    skipEmailStep && initialEmail.trim() ? 'otp' : 'email'
  );
  const [email, setEmail] = useState(initialEmail);
  const [emailMasked, setEmailMasked] = useState(
    initialEmailMasked || (initialEmail ? maskEmailClient(initialEmail) : '')
  );

  // OTP state
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', '']);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [cooldown, setCooldown] = useState(0);
  const [otpExpiresAt, setOtpExpiresAt] = useState<string | null>(null);

  // Post-OTP password setup state
  const [setupTicket, setSetupTicket] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  // UX feedback
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  useEffect(() => {
    if (step === 'otp') {
      inputRefs.current[0]?.focus();
    }
  }, [step]);

  useEffect(() => {
    if (!skipEmailStep || !initialEmail.trim()) return;
    let active = true;
    apiRequest<{
      emailMasked: string;
      isPending: boolean;
      resendAfterSeconds: number;
      expiresAt: string | null;
    }>('/api/auth/otp/status', {
      method: 'POST',
      body: JSON.stringify({ email: initialEmail.trim() }),
    })
      .then((res) => {
        if (!active) return;
        setEmailMasked(res.emailMasked);
        setCooldown(res.resendAfterSeconds || 0);
        setOtpExpiresAt(res.expiresAt);
      })
      .catch(() => {
        // Keep user on OTP screen silently
      });
    return () => {
      active = false;
    };
  }, [skipEmailStep, initialEmail]);

  const handleCheckEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setError('يرجى إدخال بريد إلكتروني صحيح.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        alreadySent?: boolean;
        emailMasked: string;
        resendAfterSeconds: number;
        otpExpiresAt?: string | null;
        message: string;
      }>('/api/auth/signup/start', {
        method: 'POST',
        body: JSON.stringify({ email: clean }),
      });
      setEmail(clean);
      setEmailMasked(res.emailMasked || maskEmailClient(clean));
      setCooldown(res.resendAfterSeconds || 60);
      setOtpExpiresAt(res.otpExpiresAt || null);
      setDigits(['', '', '', '', '', '']);
      setNotice(
        res.message ||
          'تم إرسال رمز التحقق إلى بريدك الإلكتروني. أدخل الرمز لإكمال إنشاء الحساب.'
      );
      setStep('otp');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر التحقق من البريد الإلكتروني.');
    } finally {
      setLoading(false);
    }
  };

  const handleDigitChange = (index: number, raw: string) => {
    const cleaned = normalizeDigitChar(raw);
    if (!cleaned) {
      setDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }

    // Handle multi-digit paste or fast input
    if (cleaned.length > 1) {
      const sliced = cleaned.slice(0, 6).split('');
      setDigits((prev) => {
        const next = [...prev];
        for (let i = 0; i < 6; i++) {
          next[i] = sliced[i] || '';
        }
        return next;
      });
      const focusIdx = Math.min(sliced.length, 5);
      inputRefs.current[focusIdx]?.focus();
      return;
    }

    setDigits((prev) => {
      const next = [...prev];
      next[index] = cleaned;
      return next;
    });
    if (index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handleDigitKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = normalizeDigitChar(e.clipboardData.getData('text'));
    if (!pasted) return;
    e.preventDefault();
    const sliced = pasted.slice(0, 6).split('');
    setDigits(() => {
      const next = ['', '', '', '', '', ''];
      for (let i = 0; i < sliced.length; i++) next[i] = sliced[i];
      return next;
    });
    inputRefs.current[Math.min(sliced.length, 5)]?.focus();
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const code = digits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError('يرجى إدخال رمز التحقق المكوّن من 6 أرقام.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        emailMasked: string;
        setupTicket: string;
        ticketExpiresAt: string;
        message: string;
      }>('/api/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase(), code }),
      });
      setSetupTicket(res.setupTicket);
      setEmailMasked(res.emailMasked);
      setNotice(res.message || 'تم التحقق من بريدك الإلكتروني بنجاح.');
      setStep('password');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'رمز التحقق غير صحيح.');
    } finally {
      setLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (cooldown > 0 || resending) return;
    setError(null);
    setNotice(null);
    setResending(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        emailMasked: string;
        resendAfterSeconds: number;
        otpExpiresAt?: string;
        message: string;
      }>('/api/auth/otp/resend', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim().toLowerCase() }),
      });
      setEmailMasked(res.emailMasked);
      setCooldown(res.resendAfterSeconds || 60);
      if (res.otpExpiresAt) setOtpExpiresAt(res.otpExpiresAt);
      setDigits(['', '', '', '', '', '']);
      setNotice(res.message || 'تم إرسال رمز تحقق جديد إلى بريدك الإلكتروني.');
      inputRefs.current[0]?.focus();
    } catch (err) {
      const e = err as Error & { retryAfterSeconds?: number };
      if (e.retryAfterSeconds && e.retryAfterSeconds > 0) {
        setCooldown(e.retryAfterSeconds);
      }
      setError(e.message || 'تعذر إعادة إرسال رمز التحقق.');
    } finally {
      setResending(false);
    }
  };

  const handleCreatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (password.length < 8) {
      setError('كلمة المرور يجب أن لا تقل عن 8 أحرف.');
      return;
    }
    if (password !== confirmPassword) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        email: string;
        message: string;
        token?: string;
        user?: AuthUser;
        license?: LicenseInfo | null;
      }>('/api/auth/otp/set-password', {
        method: 'POST',
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          setupTicket,
          password,
          confirmPassword,
        }),
      });
      setEmail(res.email);
      setSetupTicket('');
      setPassword('');
      setConfirmPassword('');
      if (res.token && res.user && onAuthenticated) {
        setAuthToken(res.token);
        if (res.license && res.user.storeId) {
          await cacheLicenseSnapshot(res.user.storeId, res.license);
        }
        onAuthenticated(res.user, res.license ?? null);
        return;
      }
      setNotice(res.message || 'تم إنشاء كلمة المرور وتفعيل الحساب بنجاح.');
      setStep('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ كلمة المرور.');
    } finally {
      setLoading(false);
    }
  };

  const passwordsMatch = confirmPassword.length > 0 && password === confirmPassword;
  const passwordsMismatch = confirmPassword.length > 0 && password !== confirmPassword;

  return (
    <div>
      {/* Step indicator */}
      <div className="flex items-center gap-2 mb-5 text-xs">
        {[
          { id: 'email', label: '1. البريد' },
          { id: 'otp', label: '2. رمز التحقق' },
          { id: 'password', label: '3. كلمة المرور' },
        ].map((item, idx) => {
          const order = { email: 0, otp: 1, password: 2, done: 3 };
          const isCurrent = step === item.id;
          const isDone = order[step] > idx;
          return (
            <React.Fragment key={item.id}>
              <span
                className={`px-2.5 py-1 rounded-lg border font-medium whitespace-nowrap ${
                  isCurrent
                    ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                    : isDone
                    ? 'bg-emerald-950/60 border-emerald-700 text-emerald-300'
                    : 'bg-[#0B1120] border-slate-800 text-slate-500'
                }`}
              >
                {item.label}
              </span>
              {idx < 2 && <span className="h-px flex-1 bg-slate-800" />}
            </React.Fragment>
          );
        })}
      </div>

      {step === 'email' && (
        <form onSubmit={handleCheckEmail} className="space-y-4">
          <div className="flex items-center gap-2 text-blue-400 mb-1">
            <ShieldCheck className="w-5 h-5" />
            <span className="text-sm font-medium">إنشاء حساب وتأكيد البريد الإلكتروني</span>
          </div>
          <h2 className="text-xl font-bold text-white">أدخل بريدك الإلكتروني المصرح به</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            يمكن إنشاء الحساب فقط للبريد الإلكتروني الذي أضافه المدير مسبقاً. سنرسل رمز تحقق OTP لتأكيد البريد ثم إنشاء كلمة المرور والدخول مباشرة.
          </p>

          {error && (
            <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">
              {error}
            </div>
          )}

          <div>
            <label className="block text-sm text-slate-300 mb-1.5">البريد الإلكتروني لصاحب المحل</label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required
                dir="ltr"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@example.com"
                className="w-full pr-10 pl-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-left focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <button
              type="submit"
              disabled={loading}
              className="flex-1 py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
            >
              {loading ? 'جاري التحقق وإرسال الرمز...' : 'إرسال رمز التحقق ومتابعة التسجيل'}
            </button>
            <button
              type="button"
              onClick={() => onBackToLogin()}
              className="py-3 px-4 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-sm flex items-center gap-1.5 cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>رجوع</span>
            </button>
          </div>
        </form>
      )}

      {step === 'otp' && (
        <form onSubmit={handleVerifyOtp} className="space-y-4">
          <div className="flex items-center gap-2 text-blue-400 mb-1">
            <Mail className="w-5 h-5" />
            <span className="text-sm font-medium">التحقق من البريد الإلكتروني</span>
          </div>
          <h2 className="text-xl font-bold text-white">أدخل رمز التحقق (OTP)</h2>
          <p className="text-xs text-slate-400 leading-relaxed">
            أُرسل رمز تحقق مكوّن من 6 أرقام إلى بريدك الإلكتروني:{' '}
            <span dir="ltr" className="text-blue-300 font-semibold font-mono-num">
              {emailMasked || maskEmailClient(email)}
            </span>
          </p>

          {error && (
            <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">
              {error}
            </div>
          )}
          {notice && (
            <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-800 text-emerald-300 text-xs leading-relaxed">
              {notice}
            </div>
          )}

          <div dir="ltr" className="flex items-center justify-center gap-2 sm:gap-3 py-2">
            {digits.map((digit, idx) => (
              <input
                key={idx}
                ref={(el) => {
                  inputRefs.current[idx] = el;
                }}
                type="text"
                inputMode="numeric"
                autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                maxLength={6}
                value={digit}
                onChange={(e) => handleDigitChange(idx, e.target.value)}
                onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                onPaste={handlePaste}
                aria-label={`الرقم ${idx + 1} من رمز التحقق`}
                className="w-11 h-14 sm:w-12 sm:h-14 text-center text-2xl font-bold font-mono-num rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/30"
              />
            ))}
          </div>

          <div className="flex items-center justify-between text-xs text-slate-400 px-1">
            <span>
              {otpExpiresAt
                ? `صالح حتى: ${new Date(otpExpiresAt).toLocaleTimeString('ar-LY', { hour: '2-digit', minute: '2-digit' })}`
                : 'مدة صلاحية الرمز: 10 دقائق'}
            </span>
            <button
              type="button"
              disabled={cooldown > 0 || resending}
              onClick={handleResendOtp}
              className="inline-flex items-center gap-1.5 text-blue-400 hover:text-blue-300 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer font-medium"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${resending ? 'animate-spin' : ''}`} />
              <span>
                {resending
                  ? 'جاري الإرسال...'
                  : cooldown > 0
                  ? `إعادة الإرسال بعد ${cooldown} ث`
                  : 'إعادة إرسال الرمز'}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={loading || digits.join('').length !== 6}
              className="flex-1 py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
            >
              {loading ? 'جاري التحقق من الرمز...' : 'تأكيد رمز التحقق'}
            </button>
            <button
              type="button"
              onClick={() => {
                setError(null);
                setNotice(null);
                setStep('email');
              }}
              className="py-3 px-4 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-sm cursor-pointer"
            >
              تغيير البريد
            </button>
          </div>
        </form>
      )}

      {step === 'password' && (
        <form onSubmit={handleCreatePassword} className="space-y-4">
          <div className="flex items-center gap-2 text-emerald-400 mb-1">
            <KeyRound className="w-5 h-5" />
            <span className="text-sm font-medium">تم التحقق من البريد بنجاح</span>
          </div>
          <h2 className="text-xl font-bold text-white">إنشاء كلمة المرور الجديدة</h2>
          <p className="text-xs text-slate-400">
            اختر كلمة مرور قوية لحسابك ({' '}
            <span dir="ltr" className="text-blue-300 font-mono-num">
              {emailMasked || maskEmailClient(email)}
            </span>{' '}
            ) لإكمال التفعيل والدخول إلى منظومتك.
          </p>

          {error && (
            <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">
              {error}
            </div>
          )}
          {notice && !error && (
            <div className="p-3 rounded-xl bg-emerald-950/50 border border-emerald-800 text-emerald-300 text-xs">
              {notice}
            </div>
          )}

          <div>
            <label className="block text-sm text-slate-300 mb-1.5">كلمة المرور الجديدة (8 أحرف على الأقل)</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full pr-10 pl-10 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                aria-label="إظهار أو إخفاء كلمة المرور"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {password.length > 0 && password.length < 8 && (
              <p className="text-xs text-amber-400 mt-1">يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.</p>
            )}
          </div>

          <div>
            <label className="block text-sm text-slate-300 mb-1.5">تأكيد كلمة المرور</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
              <input
                type={showConfirmPassword ? 'text' : 'password'}
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full pr-10 pl-10 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                aria-label="إظهار أو إخفاء تأكيد كلمة المرور"
              >
                {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {passwordsMismatch && (
              <p className="text-xs text-red-400 mt-1">كلمتا المرور غير متطابقتين.</p>
            )}
            {passwordsMatch && (
              <p className="text-xs text-emerald-400 mt-1">كلمتا المرور متطابقتان.</p>
            )}
          </div>

          <button
            type="submit"
            disabled={loading || password.length < 8 || !passwordsMatch}
            className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
          >
            {loading ? 'جاري حفظ كلمة المرور وتفعيل الحساب...' : 'حفظ كلمة المرور وتفعيل الحساب'}
          </button>
        </form>
      )}

      {step === 'done' && (
        <div className="space-y-4 text-center py-2">
          <div className="w-14 h-14 mx-auto rounded-full bg-emerald-950/70 border border-emerald-700 flex items-center justify-center text-emerald-400">
            <CheckCircle2 className="w-8 h-8" />
          </div>
          <h2 className="text-xl font-bold text-white">تم تفعيل الحساب بنجاح</h2>
          <p className="text-sm text-slate-300 leading-relaxed">
            {notice || 'تم حفظ كلمة المرور وتفعيل حسابك بأمان. يمكنك الآن تسجيل الدخول.'}
          </p>
          <div className="text-xs text-slate-400 font-mono-num" dir="ltr">
            {email}
          </div>
          <button
            type="button"
            onClick={() => onBackToLogin(email)}
            className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold transition-colors cursor-pointer"
          >
            الانتقال إلى تسجيل الدخول
          </button>
        </div>
      )}
    </div>
  );
};
