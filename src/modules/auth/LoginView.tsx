import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, Mail, ShieldCheck, UserCheck, UserPlus } from 'lucide-react';
import { apiRequest, setAuthToken } from '../../core/api';
import { cacheLicenseSnapshot } from '../../core/offlineDb';
import type { AuthUser, LicenseInfo } from '../../core/types';
import { OwnerActivationFlow } from './OwnerActivationFlow';
import { PasswordResetFlow } from './PasswordResetFlow';

interface LoginViewProps {
  resetTokenFromUrl: string | null;
  onAuthenticated: (user: AuthUser, license: LicenseInfo | null) => void;
  onClearResetToken: () => void;
  onEnterDemoMode?: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  resetTokenFromUrl,
  onAuthenticated,
  onClearResetToken,
  onEnterDemoMode,
}) => {
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [superAdminInitialized, setSuperAdminInitialized] = useState(true);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // First-run Super Admin setup state
  const [adminName, setAdminName] = useState('المدير الرئيسي');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [adminConfirm, setAdminConfirm] = useState('');

  // Password setup/reset token state
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [resetDoneEmail, setResetDoneEmail] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activationMode, setActivationMode] = useState<{
    open: boolean;
    email: string;
    emailMasked: string;
    skipEmailStep: boolean;
  }>(() => {
    const params = new URLSearchParams(window.location.search);
    const shouldVerify = params.get('verify') === '1';
    const qEmail = (params.get('email') || '').trim();
    return {
      open: shouldVerify,
      email: qEmail,
      emailMasked: '',
      skipEmailStep: shouldVerify && Boolean(qEmail),
    };
  });
  const [pendingLoginEmail, setPendingLoginEmail] = useState<{ email: string; emailMasked: string } | null>(null);
  const [resetPasswordOpen, setResetPasswordOpen] = useState(false);

  useEffect(() => {
    let active = true;
    apiRequest<{ superAdminInitialized: boolean }>('/api/auth/status')
      .then((res) => {
        if (active) setSuperAdminInitialized(res.superAdminInitialized);
      })
      .catch(() => {
        if (active) setSuperAdminInitialized(true);
      })
      .finally(() => {
        if (active) setCheckingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setPendingLoginEmail(null);
    setLoading(true);
    try {
      const res = await apiRequest<{
        token: string;
        user: AuthUser;
        license: LicenseInfo | null;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, clientVersion: '1.0.0' }),
      });

      setAuthToken(res.token);
      if (res.license && res.user.storeId) {
        await cacheLicenseSnapshot(res.user.storeId, res.license);
      }
      onAuthenticated(res.user, res.license);
    } catch (err) {
      const e = err as Error & { code?: string; emailMasked?: string };
      if (e.code === 'PENDING_VERIFICATION') {
        setPendingLoginEmail({
          email: email.trim().toLowerCase(),
          emailMasked: e.emailMasked || '',
        });
      }
      setError(e.message || 'تعذر تسجيل الدخول.');
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrapAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (adminPassword.length < 8) {
      setError('كلمة المرور يجب أن لا تقل عن 8 أحرف.');
      return;
    }
    if (adminPassword !== adminConfirm) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify({
          name: adminName,
          email: adminEmail,
          password: adminPassword,
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل إعداد المدير الرئيسي.');
    } finally {
      setLoading(false);
    }
  };

  const handleSetPasswordViaToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError('كلمة المرور يجب أن لا تقل عن 8 أحرف.');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError('كلمتا المرور غير متطابقتين.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{ success: boolean; email: string }>('/api/auth/set-password', {
        method: 'POST',
        body: JSON.stringify({ token: resetTokenFromUrl, password: newPassword }),
      });
      setResetDoneEmail(res.email);
      setEmail(res.email);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل تعيين كلمة المرور.');
    } finally {
      setLoading(false);
    }
  };

  if (checkingStatus) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0B1120] text-slate-300">
        <div className="text-sm font-medium">جاري التحقق من حالة المنظومة...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen overflow-y-auto scroll-clean bg-[#0B1120] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-12 bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
        {/* Right side: Brand & Security Context */}
        <div className="lg:col-span-5 bg-[#0F172A] border-b lg:border-b-0 lg:border-l border-slate-800 p-8 flex flex-col justify-between">
          <div>
            <div className="inline-flex items-center gap-2.5 text-blue-400 font-bold text-lg mb-6">
              <ShieldCheck className="w-6 h-6 shrink-0" />
              <span>بوابة المنظومات المرخصة</span>
            </div>
            <h1 className="text-2xl font-bold text-white leading-snug mb-3">
              منظومة إدارة الأعمال ونقاط البيع
            </h1>
            <p className="text-sm text-slate-400 leading-relaxed">
              منصة مركزية آمنة لإدارة المبيعات والمخزون والمشتريات والموردين والأرباح، مع دعم كامل لقارئ الباركود USB والطباعة المباشرة والعمل دون اتصال.
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-slate-800 space-y-3 text-xs text-slate-400">
            <div className="flex items-center justify-between">
              <span>تشفير كلمات المرور</span>
              <span className="text-emerald-400 font-medium">نشط</span>
            </div>
            <div className="flex items-center justify-between">
              <span>عزل بيانات كل منشأة</span>
              <span className="text-emerald-400 font-medium">مفعّل</span>
            </div>
            <div className="flex items-center justify-between">
              <span>المزامنة والعمل دون اتصال</span>
              <span className="text-blue-400 font-medium">مدعوم</span>
            </div>
          </div>
        </div>

        {/* Left side: Active Auth Form */}
        <div className="lg:col-span-7 p-8 lg:p-10 flex flex-col justify-center">
          {resetTokenFromUrl ? (
            <div>
              <div className="flex items-center gap-2 text-amber-400 mb-2">
                <KeyRound className="w-5 h-5" />
                <span className="text-sm font-medium">تفعيل الحساب وتعيين كلمة المرور</span>
              </div>
              <h2 className="text-xl font-bold text-white mb-6">إعداد كلمة مرور جديدة لحسابك</h2>

              {resetDoneEmail ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-sm">
                    تم حفظ كلمة المرور وتفعيل الحساب ({resetDoneEmail}) بنجاح. يمكنك الآن تسجيل الدخول.
                  </div>
                  <button
                    type="button"
                    onClick={onClearResetToken}
                    className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold transition-colors cursor-pointer"
                  >
                    الانتقال إلى تسجيل الدخول
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSetPasswordViaToken} className="space-y-4">
                  {error && (
                    <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">
                      {error}
                    </div>
                  )}
                  <div>
                    <label className="block text-sm text-slate-300 mb-1.5">كلمة المرور الجديدة (8 أحرف على الأقل)</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none"
                      placeholder="••••••••"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-slate-300 mb-1.5">تأكيد كلمة المرور</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none"
                      placeholder="••••••••"
                    />
                  </div>
                  <div className="flex items-center gap-3 pt-2">
                    <button
                      type="submit"
                      disabled={loading}
                      className="flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
                    >
                      {loading ? 'جاري الحفظ...' : 'حفظ كلمة المرور وتفعيل الحساب'}
                    </button>
                    <button
                      type="button"
                      onClick={onClearResetToken}
                      className="py-3 px-4 rounded-xl border border-slate-700 text-slate-300 hover:bg-slate-800 text-sm cursor-pointer"
                    >
                      رجوع
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : !superAdminInitialized ? (
            <div>
              <div className="flex items-center gap-2 text-emerald-400 mb-2">
                <UserCheck className="w-5 h-5" />
                <span className="text-sm font-medium">التشغيل الأول للمنظومة</span>
              </div>
              <h2 className="text-xl font-bold text-white mb-2">إعداد حساب المدير الرئيسي</h2>
              <p className="text-xs text-slate-400 mb-6">
                يُستخدم هذا النموذج مرة واحدة فقط عند التشغيل الأول لإنشاء حساب المدير الرئيسي للنظام وإغلاق التسجيل التلقائي بعد ذلك.
              </p>

              <form onSubmit={handleBootstrapAdmin} className="space-y-4">
                {error && (
                  <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">
                    {error}
                  </div>
                )}
                <div>
                  <label className="block text-sm text-slate-300 mb-1.5">الاسم</label>
                  <input
                    type="text"
                    required
                    value={adminName}
                    onChange={(e) => setAdminName(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm text-slate-300 mb-1.5">البريد الإلكتروني Gmail للمدير الرئيسي</label>
                  <input
                    type="email"
                    required
                    dir="ltr"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    placeholder="admin@gmail.com"
                    className="w-full px-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-left focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-sm text-slate-300 mb-1.5">كلمة المرور</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-sm text-slate-300 mb-1.5">تأكيد كلمة المرور</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      value={adminConfirm}
                      onChange={(e) => setAdminConfirm(e.target.value)}
                      className="w-full px-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
                >
                  {loading ? 'جاري الإنشاء...' : 'اعتماد حساب المدير الرئيسي والدخول'}
                </button>
              </form>
            </div>
          ) : resetPasswordOpen ? (
            <PasswordResetFlow
              initialEmail={email.includes('@') ? email.trim().toLowerCase() : ''}
              onBackToLogin={(prefillEmail) => {
                setResetPasswordOpen(false);
                setError(null);
                if (prefillEmail) setEmail(prefillEmail);
              }}
            />
          ) : activationMode.open ? (
            <OwnerActivationFlow
              initialEmail={activationMode.email}
              initialEmailMasked={activationMode.emailMasked}
              skipEmailStep={activationMode.skipEmailStep}
              onAuthenticated={onAuthenticated}
              onBackToLogin={(prefillEmail) => {
                setActivationMode({ open: false, email: '', emailMasked: '', skipEmailStep: false });
                setPendingLoginEmail(null);
                setError(null);
                if (prefillEmail) setEmail(prefillEmail);
                if (window.location.search.includes('verify=')) {
                  window.history.replaceState({}, '', window.location.pathname);
                }
              }}
            />
          ) : (
            <div>
              <h2 className="text-xl font-bold text-white mb-1">تسجيل الدخول</h2>
              <p className="text-sm text-slate-400 mb-6">
                أدخل بريدك الإلكتروني أو اسم المستخدم وكلمة المرور للوصول إلى منظومتك المرخصة.
              </p>

              <form onSubmit={handleLogin} className="space-y-4">
                {error && (
                  <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm space-y-2">
                    <div>{error}</div>
                    {pendingLoginEmail && (
                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          setActivationMode({
                            open: true,
                            email: pendingLoginEmail.email,
                            emailMasked: pendingLoginEmail.emailMasked,
                            skipEmailStep: Boolean(pendingLoginEmail.email),
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>إدخال رمز التحقق وتفعيل الحساب الآن</span>
                      </button>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-sm text-slate-300 mb-1.5">البريد الإلكتروني أو اسم المستخدم</label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      required
                      dir="ltr"
                      autoComplete="username"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@gmail.com أو chef1"
                      className="w-full pr-10 pl-4 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-left focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-sm text-slate-300">كلمة المرور</label>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setPendingLoginEmail(null);
                        setResetPasswordOpen(true);
                      }}
                      className="text-xs text-blue-400 hover:text-blue-300 font-medium cursor-pointer"
                    >
                      نسيت كلمة المرور؟
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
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
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-semibold transition-colors cursor-pointer"
                >
                  {loading ? 'جاري التحقق من الحساب والترخيص...' : 'تسجيل الدخول'}
                </button>
              </form>

              <div className="mt-5 pt-4 border-t border-slate-800 space-y-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setPendingLoginEmail(null);
                    setActivationMode({
                      open: true,
                      email: email.includes('@') ? email.trim().toLowerCase() : '',
                      emailMasked: '',
                      skipEmailStep: false,
                    });
                  }}
                  className="w-full py-2.5 px-4 rounded-xl border border-blue-500/60 bg-blue-950/30 hover:bg-blue-900/40 text-blue-200 font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>إنشاء حساب</span>
                </button>
                <p className="text-[11px] text-slate-400 text-center">
                  إنشاء الحساب متاح فقط للبريد الإلكتروني المصرح له مسبقاً من المدير.
                </p>
                {onEnterDemoMode && (
                  <button
                    type="button"
                    onClick={onEnterDemoMode}
                    className="w-full py-2.5 px-4 rounded-xl border border-emerald-500/50 bg-emerald-950/30 hover:bg-emerald-900/40 text-emerald-200 font-semibold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Eye className="w-4 h-4" />
                    <span>معاينة تجريبية آمنة (بيانات افتراضية)</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
