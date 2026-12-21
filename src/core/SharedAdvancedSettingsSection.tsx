import React, { useCallback, useEffect, useState } from 'react';
import {
  ChefHat,
  Eye,
  LayoutGrid,
  Palette,
  RefreshCw,
  Save,
  Server,
  Shirt,
  UserPlus,
  Wifi,
} from 'lucide-react';
import { apiRequest } from './api';
import {
  buildCashierLayoutPatch,
  normalizePanelSize,
  resolveCashierLayout,
  writeLocalLayoutCache,
} from './cashierLayout';
import {
  applyThemeCssVars,
  resolveThemeFromSettings,
  THEME_PRESETS,
} from './themeConfig';
import type {
  ClothingAttributesMode,
  ManualPanelPosition,
  ManualPanelSize,
  StoreDevice,
  StoreSettings,
  StoreSubUser,
} from './types';

interface SharedAdvancedSettingsSectionProps {
  systemType: string;
  isOwner: boolean;
  settings: StoreSettings | null;
  apiPrefix?: '/api/store' | '/api/pharmacy';
  onSaved: () => Promise<void>;
  onSettingsUpdated?: (updated: StoreSettings) => void;
}

export const SharedAdvancedSettingsSection: React.FC<SharedAdvancedSettingsSectionProps> = ({
  systemType,
  isOwner,
  settings,
  apiPrefix = '/api/store',
  onSaved,
  onSettingsUpdated,
}) => {
  const [themeId, setThemeId] = useState(settings?.theme_id || 'navy_blue');
  const [primaryColor, setPrimaryColor] = useState(settings?.theme_primary_color || '#2563eb');
  const [accentColor, setAccentColor] = useState(settings?.theme_accent_color || '#10b981');
  const [bgColor, setBgColor] = useState(settings?.theme_bg_color || '#0b1120');
  const [surfaceColor, setSurfaceColor] = useState(settings?.theme_surface_color || '#111827');

  const initialLayout = resolveCashierLayout(settings, systemType, settings?.theme_id);
  const [panelPosition, setPanelPosition] = useState<ManualPanelPosition>(
    initialLayout.position
  );
  const [panelSize, setPanelSize] = useState<ManualPanelSize>(
    initialLayout.size
  );
  const [showManual, setShowManual] = useState<boolean>(
    (settings?.show_manual_products_in_pos ?? 1) !== 0
  );
  const [clothingMode, setClothingMode] = useState<ClothingAttributesMode>(
    settings?.clothing_attributes_mode || 'both'
  );
  const [defaultChefId, setDefaultChefId] = useState<string>(
    settings?.restaurant_default_chef_id ? String(settings.restaurant_default_chef_id) : ''
  );

  const [devices, setDevices] = useState<StoreDevice[]>([]);
  const [connectedCount, setConnectedCount] = useState(1);
  const [chefs, setChefs] = useState<StoreSubUser[]>([]);
  const [newChef, setNewChef] = useState({ name: '', email: '', phone: '', password: '' });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    const effectiveTheme = settings.theme_id || 'navy_blue';
    const resolvedLayout = resolveCashierLayout(settings, systemType, effectiveTheme);
    setThemeId(effectiveTheme);
    setPrimaryColor(settings.theme_primary_color || '#2563eb');
    setAccentColor(settings.theme_accent_color || '#10b981');
    setBgColor(settings.theme_bg_color || '#0b1120');
    setSurfaceColor(settings.theme_surface_color || '#111827');
    setPanelPosition(resolvedLayout.position);
    setPanelSize(resolvedLayout.size);
    setShowManual((settings.show_manual_products_in_pos ?? 1) !== 0);
    setClothingMode(settings.clothing_attributes_mode || 'both');
    setDefaultChefId(settings.restaurant_default_chef_id ? String(settings.restaurant_default_chef_id) : '');
  }, [settings, systemType]);

  const loadDevicesAndChefs = useCallback(async () => {
    try {
      const devRes = await apiRequest<{ devices: StoreDevice[]; connectedClients: number }>(
        '/api/store/devices'
      );
      setDevices(devRes.devices || []);
      setConnectedCount(devRes.connectedClients || 1);
    } catch {
      // ignore offline
    }
    if (systemType === 'restaurant') {
      try {
        const chefList = await apiRequest<StoreSubUser[]>('/api/store/chefs');
        setChefs(chefList || []);
      } catch {
        // ignore offline
      }
    }
  }, [systemType]);

  useEffect(() => {
    loadDevicesAndChefs();
  }, [loadDevicesAndChefs]);

  const handlePreviewPreset = (presetId: string) => {
    const preset = THEME_PRESETS.find((t) => t.id === presetId);
    if (!preset) return;
    setThemeId(preset.id);
    setPrimaryColor(preset.primaryColor);
    setAccentColor(preset.accentColor);
    setBgColor(preset.bgColor);
    setSurfaceColor(preset.surfaceColor);
    const themeLayout = resolveCashierLayout(settings, systemType, preset.id);
    setPanelPosition(themeLayout.position);
    setPanelSize(themeLayout.size);
    applyThemeCssVars({
      themeId: preset.id,
      bgColor: preset.bgColor,
      surfaceColor: preset.surfaceColor,
      sidebarColor: preset.sidebarColor,
      primaryColor: preset.primaryColor,
      accentColor: preset.accentColor,
      borderColor: preset.borderColor,
    });
  };

  const persistLayoutNow = async (
    nextPos: ManualPanelPosition,
    nextSize: ManualPanelSize,
    nextShowManual: boolean
  ) => {
    const normalizedSize = normalizePanelSize(nextSize, 'medium');
    setPanelPosition(nextPos);
    setPanelSize(normalizedSize);
    setShowManual(nextShowManual);
    setNotice(null);
    setError(null);

    const patch = buildCashierLayoutPatch(settings, systemType, themeId, {
      position: nextPos,
      size: normalizedSize,
    });
    writeLocalLayoutCache(settings?.store_id, systemType, themeId, {
      position: patch.manual_panel_position,
      size: normalizePanelSize(patch.manual_panel_size, 'medium'),
    });

    if (settings && onSettingsUpdated) {
      onSettingsUpdated({
        ...settings,
        manual_panel_position: patch.manual_panel_position,
        manual_panel_size: patch.manual_panel_size,
        cashier_layouts_json: patch.cashier_layouts_json,
        show_manual_products_in_pos: nextShowManual ? 1 : 0,
      });
    }

    try {
      const updated = await apiRequest<StoreSettings>('/api/store/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...patch,
          show_manual_products_in_pos: nextShowManual,
        }),
      });
      if (updated && onSettingsUpdated) {
        onSettingsUpdated(updated);
      }
      setNotice('تم تحديث توزيع شاشة الكاشير فوراً وحفظه لهذا القالب والمنظومة.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ توزيع شاشة الكاشير.');
    }
  };

  const handleSaveAdvanced = async () => {
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const normalizedSize = normalizePanelSize(panelSize, 'medium');
      const layoutPatch = buildCashierLayoutPatch(settings, systemType, themeId, {
        position: panelPosition,
        size: normalizedSize,
      });
      writeLocalLayoutCache(settings?.store_id, systemType, themeId, {
        position: layoutPatch.manual_panel_position,
        size: normalizedSize,
      });
      const endpoint = apiPrefix === '/api/pharmacy' ? '/api/store/settings' : '/api/store/settings';
      const updated = await apiRequest<StoreSettings>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({
          theme_id: themeId,
          theme_primary_color: primaryColor,
          theme_accent_color: accentColor,
          theme_bg_color: bgColor,
          theme_surface_color: surfaceColor,
          ...layoutPatch,
          show_manual_products_in_pos: showManual,
          clothing_attributes_mode: clothingMode,
          restaurant_default_chef_id: defaultChefId ? Number(defaultChefId) : null,
        }),
      });
      if (updated && onSettingsUpdated) {
        onSettingsUpdated(updated);
      }
      setNotice('تم حفظ القالب والألوان وإعدادات الواجهة وتطبيقها على المنظومة.');
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ الإعدادات المتقدمة.');
    } finally {
      setSaving(false);
    }
  };

  const handleResetPreview = () => {
    const current = resolveThemeFromSettings(settings);
    setThemeId(current.themeId);
    setPrimaryColor(current.primaryColor);
    setAccentColor(current.accentColor);
    setBgColor(current.bgColor);
    setSurfaceColor(current.surfaceColor);
    applyThemeCssVars(current);
  };

  const handleCreateChef = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    try {
      await apiRequest('/api/store/users', {
        method: 'POST',
        body: JSON.stringify({
          name: newChef.name,
          email: newChef.email,
          phone: newChef.phone,
          password: newChef.password,
          role: 'chef',
          permissions: { pos: false, orders: true },
        }),
      });
      setNewChef({ name: '', email: '', phone: '', password: '' });
      setNotice('تم إنشاء حساب الشيف بنجاح، ويمكنه الدخول مباشرة من شاشة تسجيل الدخول.');
      await loadDevicesAndChefs();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء حساب الشيف.');
    }
  };

  const handleToggleChefStatus = async (chef: StoreSubUser) => {
    const next = chef.status === 'active' ? 'suspended' : 'active';
    await apiRequest(`/api/store/users/${chef.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    await loadDevicesAndChefs();
  };

  const supportsManualWindowControls = ['food', 'clothing', 'cleaning', 'bookstore'].includes(systemType);

  return (
    <div className="space-y-6">
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-sm">
          {notice}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">
          {error}
        </div>
      )}

      {/* 1. Themes & Colors Customizer with Live Preview */}
      <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Palette className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="font-bold text-white text-base">القوالب والألوان وتخصيص التصميم</h2>
              <p className="text-xs text-slate-400">
                اختر قالباً للمعاينة الفورية قبل الحفظ، أو خصص الألوان الرئيسية لتطبيقها على جميع صفحات المنظومة.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetPreview}
              className="px-3 py-2 rounded-xl border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              إلغاء المعاينة
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveAdvanced}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'جاري الحفظ...' : 'حفظ وتطبيق التصميم'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {THEME_PRESETS.map((preset) => {
            const active = themeId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handlePreviewPreset(preset.id)}
                className={`p-3.5 rounded-xl border text-right transition-all cursor-pointer space-y-2 ${
                  active
                    ? 'border-blue-500 bg-blue-950/30 ring-1 ring-blue-500/40'
                    : 'border-slate-800 bg-[#0B1120] hover:border-slate-600'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-bold text-white">{preset.nameAr}</span>
                  <div className="flex items-center gap-1">
                    <span className="w-4 h-4 rounded-full border border-white/20" style={{ backgroundColor: preset.bgColor }} />
                    <span className="w-4 h-4 rounded-full border border-white/20" style={{ backgroundColor: preset.primaryColor }} />
                    <span className="w-4 h-4 rounded-full border border-white/20" style={{ backgroundColor: preset.accentColor }} />
                  </div>
                </div>
                <div className="text-[11px] text-slate-400">{preset.descriptionAr}</div>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-800">
          <label className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>اللون الأساسي</span>
            <input type="color" value={primaryColor} onChange={(e) => { setPrimaryColor(e.target.value); applyThemeCssVars({ ...resolveThemeFromSettings(settings), themeId, bgColor, surfaceColor, primaryColor: e.target.value, accentColor }); }} className="w-8 h-7 rounded cursor-pointer bg-transparent" />
          </label>
          <label className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>لون التأكيد</span>
            <input type="color" value={accentColor} onChange={(e) => { setAccentColor(e.target.value); applyThemeCssVars({ ...resolveThemeFromSettings(settings), themeId, bgColor, surfaceColor, primaryColor, accentColor: e.target.value }); }} className="w-8 h-7 rounded cursor-pointer bg-transparent" />
          </label>
          <label className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>لون الخلفية</span>
            <input type="color" value={bgColor} onChange={(e) => { setBgColor(e.target.value); applyThemeCssVars({ ...resolveThemeFromSettings(settings), themeId, bgColor: e.target.value, surfaceColor, primaryColor, accentColor }); }} className="w-8 h-7 rounded cursor-pointer bg-transparent" />
          </label>
          <label className="bg-[#0B1120] border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>لون البطاقات</span>
            <input type="color" value={surfaceColor} onChange={(e) => { setSurfaceColor(e.target.value); applyThemeCssVars({ ...resolveThemeFromSettings(settings), themeId, bgColor, surfaceColor: e.target.value, primaryColor, accentColor }); }} className="w-8 h-7 rounded cursor-pointer bg-transparent" />
          </label>
        </div>
      </section>

      {/* 2. Manual Products Window Controls */}
      {supportsManualWindowControls && (
        <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <LayoutGrid className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="font-bold text-white text-base">التحكم في نافذة المنتجات بدون باركود</h2>
              <p className="text-xs text-slate-400">
                اضبط موقع وحجم وإظهار نافذة المنتجات السريعة داخل شاشة الكاشير وسيتم حفظ اختياراتك تلقائياً.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-3.5 space-y-2">
              <div className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5 text-blue-400" />
                <span>الإظهار والإخفاء</span>
              </div>
              <div className="flex gap-1.5">
                <button type="button" onClick={() => persistLayoutNow(panelPosition, panelSize, true)} className={`flex-1 py-2 rounded-lg text-xs font-bold cursor-pointer ${showManual ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300'}`}>ظاهرة</button>
                <button type="button" onClick={() => persistLayoutNow(panelPosition, panelSize, false)} className={`flex-1 py-2 rounded-lg text-xs font-bold cursor-pointer ${!showManual ? 'bg-slate-700 text-white' : 'bg-slate-800 text-slate-300'}`}>مخفية</button>
              </div>
            </div>

            <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-3.5 space-y-2">
              <div className="text-xs font-bold text-slate-200">موقع النافذة</div>
              <div className="grid grid-cols-3 gap-1.5">
                {([
                  ['bottom', 'أسفل'],
                  ['right', 'يمين'],
                  ['left', 'يسار'],
                ] as const).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => persistLayoutNow(val, panelSize, showManual)}
                    className={`py-2 rounded-lg text-xs font-bold cursor-pointer ${panelPosition === val ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-3.5 space-y-2">
              <div className="text-xs font-bold text-slate-200">حجم النافذة (تبقى الفاتورة ظاهرة دائماً)</div>
              <div className="grid grid-cols-3 gap-1.5">
                {([
                  ['compact', 'صغير'],
                  ['medium', 'وسط'],
                  ['large', 'كبير (50/50)'],
                ] as const).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => persistLayoutNow(panelPosition, val, showManual)}
                    className={`py-2 rounded-lg text-[11px] font-bold cursor-pointer ${normalizePanelSize(panelSize, 'medium') === val ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveAdvanced}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>حفظ إعدادات نافذة المنتجات</span>
            </button>
          </div>
        </section>
      )}

      {/* 3. Clothing Color & Size Independent Settings */}
      {systemType === 'clothing' && (
        <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Shirt className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="font-bold text-white text-base">إعدادات اللون والمقاس (منظومة الملابس)</h2>
              <p className="text-xs text-slate-400">
                تؤثر هذه الإعدادات مباشرة على شاشة الكاشير وإضافة المنتجات والمخزون والفواتير.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {([
              ['both', 'إظهار اللون والمقاس معاً'],
              ['color_only', 'إظهار اللون فقط'],
              ['size_only', 'إظهار المقاس فقط'],
              ['none', 'إخفاء اللون والمقاس معاً'],
            ] as const).map(([val, lbl]) => (
              <button
                key={val}
                type="button"
                onClick={() => setClothingMode(val)}
                className={`p-3 rounded-xl border text-xs font-bold cursor-pointer ${
                  clothingMode === val
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-600'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveAdvanced}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>حفظ إعدادات اللون والمقاس</span>
            </button>
          </div>
        </section>
      )}

      {/* 4. Restaurant Chef Accounts Management */}
      {systemType === 'restaurant' && isOwner && (
        <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ChefHat className="w-5 h-5 text-amber-400" />
              <div>
                <h2 className="font-bold text-white text-base">إدارة الشيفات وتوزيع الطلبات</h2>
                <p className="text-xs text-slate-400">
                  أنشئ حسابات مستقلة للشيفات وحدد الشيف المسؤول الافتراضي لاستلام الطلبات مباشرة من الكاشير.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={defaultChefId}
                onChange={(e) => setDefaultChefId(e.target.value)}
                className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-xs text-white outline-none"
              >
                <option value="">توزيع تلقائي بالتساوي على الشيفات</option>
                {chefs.filter((c) => c.status === 'active').map((c) => (
                  <option key={c.id} value={c.id}>
                    الشيف الافتراضي: {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={handleSaveAdvanced}
                className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer"
              >
                حفظ الاختيار
              </button>
            </div>
          </div>

          <form onSubmit={handleCreateChef} className="bg-[#0B1120] border border-slate-800 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-5 gap-3">
            <input type="text" required placeholder="اسم الشيف" value={newChef.name} onChange={(e) => setNewChef({ ...newChef, name: e.target.value })} className="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white outline-none" />
            <input type="text" required dir="ltr" placeholder="البريد أو اسم المستخدم" value={newChef.email} onChange={(e) => setNewChef({ ...newChef, email: e.target.value })} className="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white text-left outline-none" />
            <input type="text" dir="ltr" placeholder="الهاتف (اختياري)" value={newChef.phone} onChange={(e) => setNewChef({ ...newChef, phone: e.target.value })} className="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white text-left outline-none" />
            <input type="password" required minLength={8} dir="ltr" placeholder="كلمة المرور (8+)" value={newChef.password} onChange={(e) => setNewChef({ ...newChef, password: e.target.value })} className="px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white text-left outline-none" />
            <button type="submit" className="flex items-center justify-center gap-1.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer">
              <UserPlus className="w-4 h-4" />
              <span>إضافة شيف</span>
            </button>
          </form>

          {chefs.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-4">لا يوجد شيفات مسجلون بعد.</div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {chefs.map((c) => (
                <div key={c.id} className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-white truncate">{c.name}</div>
                    <div className="text-[11px] text-slate-400 truncate font-mono-num">{c.email}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleToggleChefStatus(c)}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer shrink-0 ${
                      c.status === 'active'
                        ? 'bg-emerald-950/70 border border-emerald-700 text-emerald-300'
                        : 'bg-red-950/70 border border-red-700 text-red-300'
                    }`}
                  >
                    {c.status === 'active' ? 'نشط' : 'موقوف'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 5. Server & Multi-Device Live Sync Panel */}
      <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Server className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="font-bold text-white text-base">السيرفر المركزي وربط الأجهزة والمزامنة</h2>
              <p className="text-xs text-slate-400">
                تتم مزامنة المبيعات والفواتير والمخزون لحظياً بين جميع الأجهزة المتصلة بنفس حساب المالك مع منع تكرار العمليات.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-700 text-emerald-300 text-xs font-bold">
              <Wifi className="w-3.5 h-3.5" />
              <span>جلسات متصلة الآن: {connectedCount}</span>
            </span>
            <button
              type="button"
              onClick={loadDevicesAndChefs}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              title="تحديث قائمة الأجهزة"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {devices.length === 0 ? (
          <div className="text-xs text-slate-500 py-3">سيظهر هذا الجهاز وبقية أجهزة الكاشير المرتبطة بالحساب هنا تلقائياً.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2 px-3">الجهاز</th>
                  <th className="py-2 px-3">المعرّف</th>
                  <th className="py-2 px-3">آخر مستخدم</th>
                  <th className="py-2 px-3">آخر تواصل</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {devices.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 px-3 font-bold text-white">{d.device_name}</td>
                    <td className="py-2 px-3 font-mono-num text-slate-400">{d.device_id}</td>
                    <td className="py-2 px-3 text-slate-300">{d.user_name || '—'}</td>
                    <td className="py-2 px-3 font-mono-num text-emerald-400">{d.last_seen_at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
