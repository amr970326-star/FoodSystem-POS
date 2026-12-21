import { useState } from 'react';
import { apiRequest, setActiveModuleHeader, setAuthToken } from './core/api';
import { activateDemoMode, deactivateDemoMode, isDemoModeActive } from './core/demoMode';
import { MODULE_REGISTRY } from './core/moduleRegistry';
import type { AllowedModuleInfo, AuthUser, LicenseInfo } from './core/types';
import { SuperAdminDashboard } from './modules/admin/SuperAdminDashboard';
import { LoginView } from './modules/auth/LoginView';
import { FoodSystemShell } from './modules/food/FoodSystemShell';
import { PharmacySystemShell } from './modules/pharmacy/PharmacySystemShell';

const SHARED_SHELL_SYSTEMS = new Set(['food', 'clothing', 'cafe', 'cleaning', 'restaurant', 'bookstore']);

export default function App() {
  const [initialDemo] = useState<{ user: AuthUser; license: LicenseInfo } | null>(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') === '1') {
      const demo = activateDemoMode();
      setAuthToken(null);
      setActiveModuleHeader('restaurant');
      return demo;
    }
    return null;
  });
  const [user, setUser] = useState<AuthUser | null>(initialDemo?.user ?? null);
  const [license, setLicense] = useState<LicenseInfo | null>(initialDemo?.license ?? null);
  const [activeModule, setActiveModule] = useState<string | null>(initialDemo ? 'restaurant' : null);
  const [switchingModule, setSwitchingModule] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [resetTokenFromUrl, setResetTokenFromUrl] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('token');
  });

  const handleLogout = () => {
    deactivateDemoMode();
    setAuthToken(null);
    setActiveModuleHeader(null);
    setUser(null);
    setLicense(null);
    setActiveModule(null);
    setSwitchError(null);
    if (window.location.search.includes('demo=')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  };

  const handleClearResetToken = () => {
    setResetTokenFromUrl(null);
    if (window.location.search.includes('token=')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  };

  const handleSwitchModule = async (targetCode: string) => {
    if (!user || targetCode === activeModule || switchingModule) return;
    setSwitchingModule(true);
    setSwitchError(null);
    try {
      const res = await apiRequest<{
        success: boolean;
        activeModule: string;
        allowedModules: string[];
        allowedModulesInfo: AllowedModuleInfo[];
        license: LicenseInfo;
      }>('/api/auth/switch-module', {
        method: 'POST',
        body: JSON.stringify({ moduleCode: targetCode }),
      });
      setActiveModuleHeader(res.activeModule);
      setActiveModule(res.activeModule);
      setLicense(res.license);
      setUser((prev) =>
        prev
          ? {
              ...prev,
              allowedModules: res.allowedModules,
              allowedModulesInfo: res.allowedModulesInfo,
            }
          : prev
      );
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : 'تعذر الانتقال إلى المنظومة المحددة.');
    } finally {
      setSwitchingModule(false);
    }
  };

  if (!user) {
    return (
      <LoginView
        resetTokenFromUrl={resetTokenFromUrl}
        onAuthenticated={(authUser, authLicense) => {
          const allowed = authUser.allowedModules || (authLicense?.systemType ? [authLicense.systemType] : []);
          const initialMod =
            authUser.role === 'super_admin'
              ? null
              : authLicense?.systemType && allowed.includes(authLicense.systemType)
              ? authLicense.systemType
              : allowed[0] || null;
          setActiveModuleHeader(initialMod);
          setActiveModule(initialMod);
          setUser(authUser);
          setLicense(authLicense);
          setSwitchError(null);
          handleClearResetToken();
        }}
        onClearResetToken={handleClearResetToken}
        onEnterDemoMode={() => {
          const demo = activateDemoMode();
          setAuthToken(null);
          setActiveModuleHeader('restaurant');
          setActiveModule('restaurant');
          setUser(demo.user);
          setLicense(demo.license);
          setSwitchError(null);
        }}
      />
    );
  }

  if (user.role === 'super_admin') {
    return <SuperAdminDashboard user={user} onLogout={handleLogout} />;
  }

  const allowedModules = user.allowedModules || [];
  if (allowedModules.length === 0) {
    return (
      <div className="min-h-screen bg-[#0B1120] flex items-center justify-center p-6 text-center" dir="rtl">
        <div className="max-w-md bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4">
          <h2 className="text-lg font-bold text-white">لا توجد منظومات مصرح بها</h2>
          <p className="text-sm text-slate-400">
            لم يتم تحديد أي منظومة لهذا الحساب من قبل المدير الرئيسي. يرجى التواصل مع الإدارة لتحديد صلاحيات المنظومات الخاصة بك.
          </p>
          <button
            type="button"
            onClick={handleLogout}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
          >
            تسجيل الخروج
          </button>
        </div>
      </div>
    );
  }

  const effectiveModule =
    activeModule && allowedModules.includes(activeModule) ? activeModule : allowedModules[0];
  const allowedModulesInfo: AllowedModuleInfo[] =
    user.allowedModulesInfo && user.allowedModulesInfo.length > 0
      ? user.allowedModulesInfo.filter((m) => allowedModules.includes(m.code))
      : allowedModules.map((code) => ({
          code,
          nameAr: MODULE_REGISTRY[code]?.nameAr || code,
          isActive: Boolean(MODULE_REGISTRY[code]?.implemented),
        }));

  const moduleDef = MODULE_REGISTRY[effectiveModule];
  const effectiveLicense: LicenseInfo | null = license
    ? { ...license, systemType: effectiveModule }
    : null;

  const switcherBar =
    allowedModulesInfo.length > 1 ? (
      <div
        className="h-9 bg-[#070B14] border-b border-slate-800/90 px-3 flex items-center justify-between gap-3 shrink-0 z-50"
        dir="rtl"
      >
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <span className="text-[11px] text-slate-400 whitespace-nowrap ml-1">المنظومات المصرّح بها:</span>
          {allowedModulesInfo.map((mod) => {
            const isCurrent = mod.code === effectiveModule;
            return (
              <button
                key={mod.code}
                type="button"
                disabled={switchingModule}
                onClick={() => handleSwitchModule(mod.code)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60 ${
                  isCurrent
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-800/70 text-slate-300 hover:bg-slate-700 hover:text-white'
                }`}
              >
                {mod.nameAr}
              </button>
            );
          })}
        </div>
        {switchError && (
          <span className="text-[11px] text-red-400 truncate max-w-xs">{switchError}</span>
        )}
      </div>
    ) : null;

  const inDemo = isDemoModeActive();
  const demoBanner = inDemo ? (
    <div
      className="bg-amber-950/90 border-b border-amber-500/40 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-100 shrink-0 z-50"
      dir="rtl"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-bold text-amber-300 shrink-0">وضع المعاينة التجريبية الآمنة:</span>
        <span className="truncate text-amber-100/90">
          جميع البيانات المعروضة افتراضية ومنفصلة تماماً عن البيانات الحقيقية — لا توجد صلاحيات إدارة أو تعديل.
        </span>
      </div>
      <button
        type="button"
        onClick={handleLogout}
        className="px-2.5 py-0.5 rounded-md bg-amber-500/20 hover:bg-amber-500/35 border border-amber-400/40 text-amber-100 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
      >
        العودة لصفحة الدخول
      </button>
    </div>
  ) : null;

  if (SHARED_SHELL_SYSTEMS.has(effectiveModule) && moduleDef?.implemented) {
    return (
      <div className="h-screen flex flex-col overflow-hidden">
        {demoBanner}
        {switcherBar}
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <FoodSystemShell
            key={`${user.id}:${effectiveModule}`}
            user={user}
            initialLicense={effectiveLicense}
            systemType={effectiveModule as 'food' | 'clothing' | 'cafe' | 'cleaning' | 'restaurant' | 'bookstore'}
            onLogout={handleLogout}
          />
        </div>
      </div>
    );
  }

  if (effectiveModule === 'pharmacy' && moduleDef?.implemented) {
    return (
      <div className="h-screen flex flex-col overflow-hidden">
        {demoBanner}
        {switcherBar}
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          <PharmacySystemShell
            key={`${user.id}:pharmacy`}
            user={user}
            initialLicense={effectiveLicense}
            onLogout={handleLogout}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B1120] flex items-center justify-center p-6 text-center" dir="rtl">
      <div className="max-w-md bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4">
        <h2 className="text-lg font-bold text-white">{moduleDef?.nameAr || 'منظومة تجارية'}</h2>
        <p className="text-sm text-slate-400">
          {effectiveModule === 'building_materials'
            ? 'منظومة مواد البناء مؤجلة حالياً لحين استكمال مناقشة مواصفات السيراميك والمخازن المتعددة ووحدات البيع.'
            : 'هذه المنظومة غير مفعلة لهذا الحساب حالياً.'}
        </p>
        <button
          type="button"
          onClick={handleLogout}
          className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
        >
          تسجيل الخروج
        </button>
      </div>
    </div>
  );
}
