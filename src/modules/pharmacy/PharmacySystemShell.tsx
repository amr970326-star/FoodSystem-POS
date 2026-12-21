import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Boxes,
  FileText,
  Lock,
  LogOut,
  Pill,
  Receipt,
  RefreshCw,
  RotateCcw,
  Settings,
  ShoppingCart,
  Store,
  Truck,
  Wallet,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { apiRequest } from '../../core/api';
import { getModuleLogoUrl } from '../../core/cashierVisualConfig';
import { NotificationsCenter } from '../../core/NotificationsCenter';
import { applyThemeCssVars, resolveThemeFromSettings } from '../../core/themeConfig';
import { getOrCreateDeviceId, useStoreRealtime } from '../../core/useStoreRealtime';
import { cacheLicenseSnapshot } from '../../core/offlineDb';
import {
  cachePharmacyDrugs,
  cachePharmacySettings,
  getCachedPharmacyDrugs,
  getCachedPharmacySettings,
  getPendingOfflinePharmacySales,
  pendingPharmacySaleToRecord,
  removeSyncedPharmacySale,
} from '../../core/pharmacyOfflineDb';
import type {
  AuthUser,
  LicenseInfo,
  PharmacyAlertsSummary,
  PharmacyDrug,
  Sale,
  StoreSettings,
  Supplier,
} from '../../core/types';
import { PharmacyAlertsPage } from './PharmacyAlertsPage';
import { PharmacyCashierPOS } from './PharmacyCashierPOS';
import { PharmacyDailyClosePage } from './PharmacyDailyClosePage';
import { PharmacyDrugsPage } from './PharmacyDrugsPage';
import { PharmacyExpensesPage } from './PharmacyExpensesPage';
import { PharmacyInventoryPage } from './PharmacyInventoryPage';
import { PharmacyPurchasesPage } from './PharmacyPurchasesPage';
import { PharmacyReportsPage } from './PharmacyReportsPage';
import { PharmacyReturnsPage } from './PharmacyReturnsPage';
import { PharmacySalesInvoicesPage } from './PharmacySalesInvoicesPage';
import { PharmacySettingsPage } from './PharmacySettingsPage';
import { PharmacySuppliersPage } from './PharmacySuppliersPage';

type PharmacyTab =
  | 'pos'
  | 'drugs'
  | 'alerts'
  | 'purchases'
  | 'inventory'
  | 'suppliers'
  | 'expenses'
  | 'sales'
  | 'returns'
  | 'reports'
  | 'daily_close'
  | 'settings';

interface PharmacySystemShellProps {
  user: AuthUser;
  initialLicense: LicenseInfo | null;
  onLogout: () => void;
}

export const PharmacySystemShell: React.FC<PharmacySystemShellProps> = ({
  user,
  initialLicense,
  onLogout,
}) => {
  const storeId = user.storeId!;
  const [activeTab, setActiveTab] = useState<PharmacyTab>('pos');
  const [isFullscreenPOS, setIsFullscreenPOS] = useState(false);
  const [notificationTick, setNotificationTick] = useState(0);

  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [license, setLicense] = useState<LicenseInfo | null>(initialLicense);
  const [licenseError, setLicenseError] = useState<string | null>(null);

  const [drugs, setDrugs] = useState<PharmacyDrug[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [alerts, setAlerts] = useState<PharmacyAlertsSummary | null>(null);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [pendingOfflineSales, setPendingOfflineSales] = useState<Sale[]>([]);
  const [syncing, setSyncing] = useState(false);

  const refreshPharmacyData = useCallback(async () => {
    const pending = await getPendingOfflinePharmacySales(storeId);
    setPendingOfflineSales(pending.map(pendingPharmacySaleToRecord));

    if (!navigator.onLine) {
      const [cachedDrugs, cachedSet] = await Promise.all([
        getCachedPharmacyDrugs(storeId),
        getCachedPharmacySettings(storeId),
      ]);
      if (cachedDrugs.length > 0) setDrugs(cachedDrugs);
      if (cachedSet) setSettings(cachedSet);
      return;
    }

    try {
      const [drugsRes, supRes, alertsRes, setRes] = await Promise.all([
        apiRequest<PharmacyDrug[]>('/api/pharmacy/drugs'),
        apiRequest<Supplier[]>('/api/pharmacy/suppliers'),
        apiRequest<PharmacyAlertsSummary>('/api/pharmacy/alerts?days=60'),
        apiRequest<{ settings: StoreSettings }>('/api/pharmacy/settings'),
      ]);
      setDrugs(drugsRes);
      setSuppliers(supRes);
      setAlerts(alertsRes);
      setSettings(setRes.settings);
      await Promise.all([
        cachePharmacyDrugs(storeId, drugsRes),
        cachePharmacySettings(storeId, setRes.settings),
      ]);
      setIsOnline(true);
      setNotificationTick((t) => t + 1);
    } catch (err) {
      const e = err as Error & { licenseInvalid?: boolean };
      if (e.licenseInvalid) {
        setLicenseError(e.message);
        return;
      }
      setIsOnline(false);
      const [cachedDrugs, cachedSet] = await Promise.all([
        getCachedPharmacyDrugs(storeId),
        getCachedPharmacySettings(storeId),
      ]);
      if (cachedDrugs.length > 0) setDrugs(cachedDrugs);
      if (cachedSet) setSettings(cachedSet);
    }
  }, [storeId]);

  const syncOfflineQueueAndVerifyLicense = useCallback(async () => {
    if (!navigator.onLine) {
      setIsOnline(false);
      return;
    }
    setSyncing(true);
    try {
      const hb = await apiRequest<{
        valid: boolean;
        licenseExpiresAt?: string;
        offlineGraceHours?: number;
        daysRemaining?: number;
        isPermanent?: boolean;
      }>('/api/auth/heartbeat', {
        method: 'POST',
        body: JSON.stringify({ clientVersion: '1.0.0' }),
      });
      setIsOnline(true);
      if (license && hb.licenseExpiresAt) {
        const updatedLic: LicenseInfo = {
          ...license,
          licenseExpiresAt: hb.licenseExpiresAt,
          offlineGraceHours: hb.offlineGraceHours ?? license.offlineGraceHours,
          daysRemaining: hb.daysRemaining ?? license.daysRemaining,
          isPermanent: hb.isPermanent ?? license.isPermanent,
        };
        setLicense(updatedLic);
        await cacheLicenseSnapshot(storeId, updatedLic);
      }

      const pending = await getPendingOfflinePharmacySales(storeId);
      if (pending.length > 0) {
        const res = await apiRequest<{
          results: Array<{ clientTxId: string; status: string }>;
        }>('/api/pharmacy/sync', {
          method: 'POST',
          body: JSON.stringify({
            operations: pending.map((p) => ({
              clientTxId: p.clientTxId,
              type: 'sale',
              payload: {
                items: p.items.map((i) => ({ drugId: i.drugId, quantity: i.quantity })),
                paymentMethod: p.paymentMethod,
                createdAt: p.createdAt,
              },
            })),
          }),
        });
        for (const r of res.results) {
          if (r.status === 'synced' || r.status === 'duplicate') {
            await removeSyncedPharmacySale(r.clientTxId);
          }
        }
      }
      await refreshPharmacyData();
    } catch (err) {
      const e = err as Error & { licenseInvalid?: boolean; status?: number };
      if (e.licenseInvalid || e.status === 403) {
        setLicenseError(e.message || 'تم إيقاف الحساب أو انتهت صلاحية الترخيص.');
      } else {
        setIsOnline(false);
      }
    } finally {
      setSyncing(false);
    }
  }, [storeId, license, refreshPharmacyData]);

  useEffect(() => {
    refreshPharmacyData();
  }, [refreshPharmacyData]);

  useEffect(() => {
    applyThemeCssVars(resolveThemeFromSettings(settings));
  }, [settings]);

  const sendDeviceHeartbeat = useCallback(async () => {
    if (!navigator.onLine) return;
    try {
      await apiRequest('/api/store/devices/heartbeat', {
        method: 'POST',
        body: JSON.stringify({
          deviceId: getOrCreateDeviceId(),
          deviceName: `Pharmacy System - ${user.name}`,
        }),
      });
    } catch {
      // ignore transient heartbeat failure
    }
  }, [user.name]);

  useEffect(() => {
    sendDeviceHeartbeat();
    const hbTimer = window.setInterval(sendDeviceHeartbeat, 60_000);
    return () => window.clearInterval(hbTimer);
  }, [sendDeviceHeartbeat]);

  useStoreRealtime(isOnline, ({ event }) => {
    if (event === 'settings:updated' || event === 'inventory:updated' || event === 'sale:created') {
      refreshPharmacyData();
    }
  });

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      syncOfflineQueueAndVerifyLicense();
      sendDeviceHeartbeat();
    };
    const onOffline = () => setIsOnline(false);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const interval = setInterval(() => {
      if (navigator.onLine) {
        syncOfflineQueueAndVerifyLicense();
      }
    }, 60_000);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      clearInterval(interval);
    };
  }, [syncOfflineQueueAndVerifyLicense, sendDeviceHeartbeat]);

  const handleSaleCompleted = async (
    soldItems: Array<{ drugId: number; quantity: number }>,
    offlineQueued: boolean
  ) => {
    setDrugs((prev) =>
      prev.map((d) => {
        const match = soldItems.find((s) => s.drugId === d.id);
        if (!match) return d;
        const nextValid = Number(Math.max(0, d.valid_stock_qty - match.quantity).toFixed(3));
        return {
          ...d,
          valid_stock_qty: nextValid,
          total_stock_qty: Number((nextValid + d.expired_stock_qty).toFixed(3)),
        };
      })
    );
    if (offlineQueued) {
      const pending = await getPendingOfflinePharmacySales(storeId);
      setPendingOfflineSales(pending.map(pendingPharmacySaleToRecord));
    } else {
      await refreshPharmacyData();
    }
  };

  if (licenseError) {
    return (
      <div className="min-h-screen bg-[#0B1120] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#111827] border border-red-800 rounded-2xl p-6 text-center space-y-4">
          <Lock className="w-10 h-10 text-red-400 mx-auto" />
          <h2 className="text-lg font-bold text-white">تعذر متابعة التشغيل</h2>
          <p className="text-sm text-red-300">{licenseError}</p>
          <button
            type="button"
            onClick={onLogout}
            className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-sm cursor-pointer"
          >
            العودة لشاشة تسجيل الدخول
          </button>
        </div>
      </div>
    );
  }

  const isOwner = user.role === 'store_owner';
  const perms = user.permissions || {};
  const totalAlertsCount = alerts
    ? alerts.expired.length + alerts.expiringSoon.length + alerts.outOfStock.length + alerts.lowStock.length
    : 0;

  const allNavItems: Array<{
    id: PharmacyTab;
    label: string;
    icon: React.ReactNode;
    visible: boolean;
    count?: number;
  }> = [
    { id: 'pos', label: 'كاشير الصيدلية', icon: <ShoppingCart className="w-4 h-4" />, visible: isOwner || perms.pos !== false },
    { id: 'drugs', label: 'الأدوية والتشغيلات', icon: <Pill className="w-4 h-4" />, visible: isOwner || Boolean(perms.products) },
    {
      id: 'alerts',
      label: 'الصلاحية والنواقص',
      icon: <AlertTriangle className="w-4 h-4" />,
      visible: isOwner || Boolean(perms.inventory) || Boolean(perms.products),
      count: totalAlertsCount,
    },
    { id: 'purchases', label: 'المشتريات', icon: <Truck className="w-4 h-4" />, visible: isOwner || Boolean(perms.purchases) },
    { id: 'inventory', label: 'حركة الأدوية والجرد', icon: <Boxes className="w-4 h-4" />, visible: isOwner || Boolean(perms.inventory) },
    { id: 'suppliers', label: 'الموردون والديون', icon: <Store className="w-4 h-4" />, visible: isOwner || Boolean(perms.suppliers) },
    { id: 'expenses', label: 'المصروفات', icon: <Wallet className="w-4 h-4" />, visible: isOwner || Boolean(perms.expenses) },
    { id: 'sales', label: 'المبيعات والفواتير', icon: <Receipt className="w-4 h-4" />, visible: isOwner || perms.pos !== false },
    {
      id: 'returns',
      label: 'المرتجعات',
      icon: <RotateCcw className="w-4 h-4" />,
      visible: isOwner || (perms.returns !== undefined ? Boolean(perms.returns) : perms.pos !== false),
    },
    { id: 'reports', label: 'التقارير وسجل العمليات', icon: <BarChart3 className="w-4 h-4" />, visible: isOwner || Boolean(perms.reports) },
    { id: 'daily_close', label: 'إقفال اليوم', icon: <FileText className="w-4 h-4" />, visible: isOwner || Boolean(perms.reports) },
    { id: 'settings', label: 'الإعدادات والصلاحيات', icon: <Settings className="w-4 h-4" />, visible: isOwner || Boolean(perms.settings) },
  ];
  const navItems = allNavItems.filter((item) => item.visible);

  const handleNotificationNavigate = (targetTab: string) => {
    const mapped = (targetTab === 'invoices' ? 'sales' : targetTab) as PharmacyTab;
    const exists = navItems.some((item) => item.id === mapped);
    if (exists) {
      setActiveTab(mapped);
    }
  };

  const currency = settings?.currency || 'د.ل';
  const customModuleLogo = getModuleLogoUrl(settings, 'pharmacy');

  return (
    <div
      style={{ backgroundColor: 'var(--app-bg, #0B1120)' }}
      className="flex-1 h-full min-h-0 overflow-hidden text-slate-100 flex"
    >
      {!isFullscreenPOS && (
        <aside
          style={{
            backgroundColor: 'var(--app-sidebar, #0F172A)',
            borderColor: 'var(--app-border, #1E293B)',
          }}
          className="w-60 h-full min-h-0 overflow-hidden border-l flex flex-col justify-between shrink-0"
        >
          <div className="min-h-0 flex-1 flex flex-col">
            <div
              style={{ borderColor: 'var(--app-border, #1E293B)' }}
              className="h-16 px-4 border-b flex items-center gap-2.5 shrink-0"
            >
              {customModuleLogo ? (
                <img
                  src={customModuleLogo}
                  alt="Pharmacy System"
                  className="w-8 h-8 rounded-lg object-cover border border-emerald-700/70 shrink-0"
                />
              ) : (
                <Activity className="w-5 h-5 text-emerald-400 shrink-0" />
              )}
              <div className="min-w-0">
                <div className="font-bold text-white text-sm truncate">
                  {settings?.shop_name || license?.storeName || 'Pharmacy System'}
                </div>
                <div className="text-[11px] text-slate-400 truncate">منظومة إدارة الصيدليات</div>
              </div>
            </div>

            <nav className="p-3 space-y-1 overflow-y-auto scroll-clean flex-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                    activeTab === item.id
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== undefined && item.count > 0 && (
                    <span
                      className={`text-xs font-mono-num shrink-0 ${
                        activeTab === item.id ? 'text-white font-bold' : 'text-amber-300'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              ))}
            </nav>
          </div>

          <div className="p-3 border-t border-slate-800 space-y-2 shrink-0">
            <div className="px-3 py-2 rounded-xl bg-[#0B1120] border border-slate-800 text-xs space-y-1">
              <div className="font-medium text-white truncate">{user.name}</div>
              {license && (
                <div className="text-[11px] text-emerald-400 font-mono-num">
                  {license.isPermanent
                    ? 'ترخيص دائم (مدى الحياة)'
                    : `صلاحية الترخيص: ${license.daysRemaining} يوم`}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>تسجيل الخروج</span>
            </button>
          </div>
        </aside>
      )}

      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {!isFullscreenPOS && (
          <header
            style={{
              backgroundColor: 'var(--app-sidebar, #0F172A)',
              borderColor: 'var(--app-border, #1E293B)',
            }}
            className="h-16 border-b px-6 flex items-center justify-between gap-6 shrink-0"
          >
            <div className="text-sm font-semibold text-white whitespace-nowrap shrink-0">
              {navItems.find((i) => i.id === activeTab)?.label}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              {pendingOfflineSales.length > 0 && (
                <button
                  type="button"
                  onClick={syncOfflineQueueAndVerifyLicense}
                  disabled={syncing || !isOnline}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-950/60 border border-amber-700 text-amber-300 text-xs cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>مزامنة فواتير معلقة ({pendingOfflineSales.length})</span>
                </button>
              )}

              <NotificationsCenter
                systemType="pharmacy"
                isOwner={isOwner}
                canEditSettings={Boolean(perms.settings)}
                onNavigateTab={handleNotificationNavigate}
                refreshTrigger={notificationTick}
              />

              <div
                className={`flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border ${
                  isOnline
                    ? 'bg-emerald-950/50 border-emerald-800 text-emerald-300'
                    : 'bg-red-950/50 border-red-800 text-red-300'
                }`}
              >
                {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                <span>{isOnline ? 'متصل بالخادم المركزي' : 'وضع العمل دون اتصال (Offline)'}</span>
              </div>
            </div>
          </header>
        )}

        <main
          className={`flex-1 min-h-0 ${
            activeTab === 'pos' ? 'overflow-hidden flex flex-col' : 'overflow-y-auto scroll-clean pb-8'
          } ${isFullscreenPOS ? 'p-3' : 'p-5'}`}
        >
          {activeTab === 'pos' && (
            <PharmacyCashierPOS
              storeId={storeId}
              drugs={drugs}
              settings={settings}
              license={license}
              isOnline={isOnline}
              isFullscreen={isFullscreenPOS}
              onToggleFullscreen={() => setIsFullscreenPOS((v) => !v)}
              onSaleCompleted={handleSaleCompleted}
              onReturnCompleted={refreshPharmacyData}
            />
          )}
          {activeTab === 'drugs' && (
            <PharmacyDrugsPage
              drugs={drugs}
              suppliers={suppliers}
              currency={currency}
              settings={settings}
              onRefresh={refreshPharmacyData}
            />
          )}
          {activeTab === 'alerts' && (
            <PharmacyAlertsPage alerts={alerts} onRefresh={refreshPharmacyData} />
          )}
          {activeTab === 'purchases' && (
            <PharmacyPurchasesPage
              drugs={drugs}
              suppliers={suppliers}
              currency={currency}
              onRefreshAll={refreshPharmacyData}
            />
          )}
          {activeTab === 'inventory' && (
            <PharmacyInventoryPage
              drugs={drugs}
              currency={currency}
              onRefreshAll={refreshPharmacyData}
            />
          )}
          {activeTab === 'suppliers' && (
            <PharmacySuppliersPage
              suppliers={suppliers}
              currency={currency}
              onRefresh={refreshPharmacyData}
            />
          )}
          {activeTab === 'expenses' && <PharmacyExpensesPage currency={currency} />}
          {activeTab === 'sales' && (
            <PharmacySalesInvoicesPage
              user={user}
              settings={settings}
              pendingOfflineSales={pendingOfflineSales}
              onRefreshAll={refreshPharmacyData}
            />
          )}
          {activeTab === 'returns' && <PharmacyReturnsPage currency={currency} />}
          {activeTab === 'reports' && <PharmacyReportsPage currency={currency} />}
          {activeTab === 'daily_close' && <PharmacyDailyClosePage currency={currency} />}
          {activeTab === 'settings' && (
            <PharmacySettingsPage user={user} settings={settings} drugs={drugs} onRefreshAll={refreshPharmacyData} />
          )}
        </main>
      </div>
    </div>
  );
};
