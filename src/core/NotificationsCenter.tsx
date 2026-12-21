import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, Settings2, Trash2, X } from 'lucide-react';
import { apiRequest } from './api';
import type { NotificationSettings, StoreNotification } from './types';

interface NotificationsCenterProps {
  systemType: 'food' | 'pharmacy';
  isOwner: boolean;
  canEditSettings: boolean;
  onNavigateTab: (tabId: string) => void;
  refreshTrigger?: number;
}

export const NotificationsCenter: React.FC<NotificationsCenterProps> = ({
  systemType,
  isOwner,
  canEditSettings,
  onNavigateTab,
  refreshTrigger = 0,
}) => {
  const apiBase = systemType === 'pharmacy' ? '/api/pharmacy' : '/api/store';
  const [open, setOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [filterUnreadOnly, setFilterUnreadOnly] = useState(false);
  const [items, setItems] = useState<StoreNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await apiRequest<{ items: StoreNotification[]; unreadCount: number }>(
        `${apiBase}/notifications`
      );
      setItems(data.items || []);
      setUnreadCount(data.unreadCount || 0);
    } catch {
      // Ignore offline errors quietly
    }
  }, [apiBase]);

  useEffect(() => {
    loadNotifications();
    const timer = setInterval(loadNotifications, 30_000);
    return () => clearInterval(timer);
  }, [loadNotifications, refreshTrigger]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  const openSettingsModal = async () => {
    try {
      const cfg = await apiRequest<NotificationSettings>(`${apiBase}/notifications/settings`);
      setSettings(cfg);
      setShowSettings(true);
      setOpen(false);
    } catch {
      // ignore
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    await apiRequest(`${apiBase}/notifications/settings`, {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    setShowSettings(false);
    loadNotifications();
  };

  const handleNotificationClick = async (n: StoreNotification) => {
    if (n.is_read === 0) {
      await apiRequest(`${apiBase}/notifications/${n.id}/read`, { method: 'PATCH' }).catch(() => {});
    }
    setOpen(false);
    if (n.target_tab) {
      onNavigateTab(n.target_tab);
    }
    loadNotifications();
  };

  const handleMarkAllRead = async () => {
    await apiRequest(`${apiBase}/notifications/read-all`, { method: 'POST' }).catch(() => {});
    loadNotifications();
  };

  const handleDismiss = async (e: React.MouseEvent, id: number) => {
    e.stopPropagation();
    await apiRequest(`${apiBase}/notifications/${id}/dismiss`, { method: 'PATCH' }).catch(() => {});
    loadNotifications();
  };

  const visibleItems = filterUnreadOnly ? items.filter((i) => i.is_read === 0) : items;

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) loadNotifications();
        }}
        className="relative flex items-center justify-center w-9 h-9 rounded-xl bg-[#0B1120] border border-slate-700 hover:border-blue-500 text-slate-200 transition-colors cursor-pointer"
        title="مركز الإشعارات والتنبيهات"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center font-mono-num">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          dir="rtl"
          className="absolute left-0 mt-2 w-80 sm:w-96 bg-[#111827] border border-slate-700 rounded-2xl shadow-2xl z-50 overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-slate-800 bg-[#0F172A] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-400" />
              <span className="text-sm font-bold text-white">الإشعارات ({unreadCount})</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFilterUnreadOnly((prev) => !prev)}
                className={`px-2 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                  filterUnreadOnly
                    ? 'bg-blue-600 text-white'
                    : 'bg-[#0B1120] text-slate-300 border border-slate-700'
                }`}
              >
                غير المقروءة
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="p-1.5 rounded-lg text-blue-400 hover:bg-slate-800 cursor-pointer"
                  title="تحديد الكل كمقروء"
                >
                  <CheckCheck className="w-4 h-4" />
                </button>
              )}
              {(isOwner || canEditSettings) && (
                <button
                  type="button"
                  onClick={openSettingsModal}
                  className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer"
                  title="إعدادات التنبيهات"
                >
                  <Settings2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <div className="max-h-96 overflow-y-auto divide-y divide-slate-800/80">
            {visibleItems.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-500">
                لا توجد إشعارات {filterUnreadOnly ? 'غير مقروءة' : ''} حالياً.
              </div>
            ) : (
              visibleItems.map((n) => (
                <div
                  key={n.id}
                  onClick={() => handleNotificationClick(n)}
                  className={`p-3.5 cursor-pointer transition-colors hover:bg-slate-800/40 ${
                    n.is_read === 0 ? 'bg-blue-950/20' : 'bg-transparent opacity-80'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            n.severity === 'danger'
                              ? 'bg-red-500'
                              : n.severity === 'warning'
                                ? 'bg-amber-400'
                                : 'bg-blue-400'
                          }`}
                        />
                        <span className="text-xs font-bold text-white truncate">{n.title}</span>
                      </div>
                      <p className="text-[11px] text-slate-300 leading-relaxed">{n.message}</p>
                      {(n.batch_number || n.expiry_date) && (
                        <div className="text-[10px] text-amber-300 font-mono-num">
                          {n.batch_number ? `تشغيلة: ${n.batch_number} ` : ''}
                          {n.expiry_date ? `| الانتهاء: ${n.expiry_date}` : ''}
                        </div>
                      )}
                      <div className="text-[10px] text-slate-500 font-mono-num">
                        {new Date(n.created_at).toLocaleString('ar-LY')}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={(e) => handleDismiss(e, n.id)}
                      className="p-1 rounded text-slate-500 hover:text-red-400 cursor-pointer shrink-0"
                      title="إخفاء"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {showSettings && settings && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleSaveSettings}
            className="w-full max-w-md bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">تخصيص تنبيهات المنظومة</h3>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                { key: 'enable_low_stock', label: 'قرب نفاد المخزون' },
                { key: 'enable_out_of_stock', label: 'نفاد المخزون' },
                { key: 'enable_expiry_soon', label: 'قرب انتهاء الصلاحية' },
                { key: 'enable_expired', label: 'منتهي الصلاحية' },
                { key: 'enable_unsold', label: 'الأصناف الراكدة' },
                { key: 'enable_sale_completed', label: 'تنبيهات البيع الجديد' },
                { key: 'enable_return_completed', label: 'تنبيهات المرتجعات' },
                { key: 'enable_print_failed', label: 'أخطاء الطابعة' },
                { key: 'enable_backup_failed', label: 'أخطاء النسخ الاحتياطي' },
              ].map((t) => (
                <label
                  key={t.key}
                  className="flex items-center gap-2 p-2.5 rounded-xl bg-[#0B1120] border border-slate-800 text-slate-200 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={Number(settings[t.key as keyof NotificationSettings]) === 1}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        [t.key]: e.target.checked ? 1 : 0,
                      })
                    }
                    className="accent-blue-500"
                  />
                  <span>{t.label}</span>
                </label>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">تنبيه الصلاحية (يوم)</label>
                <input
                  type="number"
                  min={1}
                  value={settings.expiry_warning_days}
                  onChange={(e) =>
                    setSettings({ ...settings, expiry_warning_days: Number(e.target.value) || 60 })
                  }
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">الركود (يوم)</label>
                <input
                  type="number"
                  min={1}
                  value={settings.unsold_days_threshold}
                  onChange={(e) =>
                    setSettings({ ...settings, unsold_days_threshold: Number(e.target.value) || 30 })
                  }
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-xs font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">حد نقص موحد</label>
                <input
                  type="number"
                  min={0}
                  value={settings.low_stock_threshold_override}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      low_stock_threshold_override: Number(e.target.value) || 0,
                    })
                  }
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-xs font-mono-num"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
            >
              حفظ إعدادات التنبيهات
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
