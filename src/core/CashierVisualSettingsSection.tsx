import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  Image as ImageIcon,
  LayoutGrid,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest } from './api';
import {
  ALLOWED_UPLOAD_ACCEPT,
  deleteStoreImage,
  parseCashierVisualConfig,
  readImageFileAsDataUrl,
  TILE_SIZE_OPTIONS,
  uploadStoreImage,
} from './cashierVisualConfig';
import { MODULE_REGISTRY } from './moduleRegistry';
import type { CashierTileBgMode, CashierTileSize, CashierVisualConfig, StoreSettings } from './types';

interface Props {
  settings: StoreSettings | null;
  moduleCode: string;
  canEdit: boolean;
  logoOnly?: boolean;
  onSettingsUpdated: (settings: StoreSettings) => void;
}

export const CashierVisualSettingsSection: React.FC<Props> = ({
  settings,
  moduleCode,
  canEdit,
  logoOnly = false,
  onSettingsUpdated,
}) => {
  const savedConfig = parseCashierVisualConfig(settings?.cashier_visual_config_json);
  const [draft, setDraft] = useState<CashierVisualConfig>(savedConfig);

  // Pending local previews (not uploaded/committed until user confirms Save)
  const [pendingModuleLogo, setPendingModuleLogo] = useState<string | null>(null);
  const [removeModuleLogo, setRemoveModuleLogo] = useState(false);

  const [pendingTileBg, setPendingTileBg] = useState<string | null>(null);
  const [removeTileBg, setRemoveTileBg] = useState(false);

  const [pendingCashierBg, setPendingCashierBg] = useState<string | null>(null);
  const [removeCashierBg, setRemoveCashierBg] = useState(false);

  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const moduleLogoInputRef = useRef<HTMLInputElement>(null);
  const tileBgInputRef = useRef<HTMLInputElement>(null);
  const cashierBgInputRef = useRef<HTMLInputElement>(null);

  const moduleName = MODULE_REGISTRY[moduleCode]?.nameAr || moduleCode;

  const currentModuleLogoPreview = removeModuleLogo
    ? ''
    : pendingModuleLogo || draft.moduleLogos[moduleCode] || '';
  const currentTileBgPreview = removeTileBg ? '' : pendingTileBg || draft.tileBgImageUrl || '';
  const currentCashierBgPreview = removeCashierBg
    ? ''
    : pendingCashierBg || draft.cashierBgImageUrl || '';

  const pickImage = async (
    e: React.ChangeEvent<HTMLInputElement>,
    onPicked: (dataUrl: string) => void
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setStatusMsg(null);
    try {
      const dataUrl = await readImageFileAsDataUrl(file);
      onPicked(dataUrl);
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر قراءة الصورة المختارة.',
      });
    }
  };

  const handleSave = async () => {
    if (!canEdit || !settings) return;
    setSaving(true);
    setStatusMsg(null);

    const oldUrlsToDelete: string[] = [];
    const nextConfig: CashierVisualConfig = {
      ...savedConfig,
      moduleLogos: { ...savedConfig.moduleLogos },
      ...(logoOnly
        ? {}
        : {
            tileSize: draft.tileSize,
            tileBgMode: draft.tileBgMode,
            tileBgOverlayOpacity: draft.tileBgOverlayOpacity,
            cashierBgOpacity: draft.cashierBgOpacity,
          }),
    };

    try {
      // 1) Module logo (independent per module)
      if (pendingModuleLogo) {
        const uploaded = await uploadStoreImage(pendingModuleLogo);
        if (savedConfig.moduleLogos[moduleCode]) {
          oldUrlsToDelete.push(savedConfig.moduleLogos[moduleCode]);
        }
        nextConfig.moduleLogos[moduleCode] = uploaded.url;
      } else if (removeModuleLogo) {
        if (savedConfig.moduleLogos[moduleCode]) {
          oldUrlsToDelete.push(savedConfig.moduleLogos[moduleCode]);
        }
        delete nextConfig.moduleLogos[moduleCode];
      }

      // 2) Product tile background image
      if (!logoOnly) {
        if (pendingTileBg) {
          const uploaded = await uploadStoreImage(pendingTileBg);
          if (savedConfig.tileBgImageUrl) {
            oldUrlsToDelete.push(savedConfig.tileBgImageUrl);
          }
          nextConfig.tileBgImageUrl = uploaded.url;
        } else if (removeTileBg) {
          if (savedConfig.tileBgImageUrl) {
            oldUrlsToDelete.push(savedConfig.tileBgImageUrl);
          }
          nextConfig.tileBgImageUrl = '';
          if (nextConfig.tileBgMode === 'custom_image') {
            nextConfig.tileBgMode = 'default';
          }
        }

        // 3) Cashier screen background image
        if (pendingCashierBg) {
          const uploaded = await uploadStoreImage(pendingCashierBg);
          if (savedConfig.cashierBgImageUrl) {
            oldUrlsToDelete.push(savedConfig.cashierBgImageUrl);
          }
          nextConfig.cashierBgImageUrl = uploaded.url;
        } else if (removeCashierBg) {
          if (savedConfig.cashierBgImageUrl) {
            oldUrlsToDelete.push(savedConfig.cashierBgImageUrl);
          }
          nextConfig.cashierBgImageUrl = '';
        }
      }

      const updated = await apiRequest<StoreSettings>('/api/store/settings', {
        method: 'PUT',
        body: JSON.stringify({
          cashier_visual_config_json: JSON.stringify(nextConfig),
        }),
      });

      // Delete old files ONLY AFTER settings update succeeds and user explicitly replaced/removed them
      for (const oldUrl of oldUrlsToDelete) {
        await deleteStoreImage(oldUrl);
      }

      setDraft(parseCashierVisualConfig(updated.cashier_visual_config_json));
      setPendingModuleLogo(null);
      setRemoveModuleLogo(false);
      setPendingTileBg(null);
      setRemoveTileBg(false);
      setPendingCashierBg(null);
      setRemoveCashierBg(false);
      onSettingsUpdated(updated);
      setStatusMsg({ type: 'ok', text: 'تم حفظ إعدادات الصور والتصميم بنجاح على السيرفر.' });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'تعذر حفظ إعدادات الصور والتصميم.',
      });
    } finally {
      setSaving(false);
    }
  };

  const hasUnsavedChanges =
    Boolean(pendingModuleLogo) ||
    removeModuleLogo ||
    (!logoOnly &&
      (Boolean(pendingTileBg) ||
        removeTileBg ||
        Boolean(pendingCashierBg) ||
        removeCashierBg ||
        draft.tileSize !== savedConfig.tileSize ||
        draft.tileBgMode !== savedConfig.tileBgMode ||
        draft.tileBgOverlayOpacity !== savedConfig.tileBgOverlayOpacity ||
        draft.cashierBgOpacity !== savedConfig.cashierBgOpacity));

  const previewOverlayAlpha = Math.max(0.25, Math.min(0.9, draft.tileBgOverlayOpacity / 100));

  return (
    <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <ImageIcon className="w-5 h-5 text-blue-400" />
            {logoOnly ? `صورة وشعار منظومة ${moduleName}` : 'تخصيص الصور وتصميم الكاشير'}
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            {logoOnly
              ? 'تظهر هذه الصورة بجانب اسم المنظومة فقط ولا تؤثر على أي منظومة أخرى.'
              : 'تُحفظ الصور بشكل دائم على السيرفر وتظهر معاينتها هنا قبل التأكيد والحفظ.'}
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            disabled={saving || !hasUnsavedChanges}
            onClick={handleSave}
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-2 cursor-pointer transition-colors"
          >
            <CheckCircle2 className="w-4 h-4" />
            {saving ? 'جاري الحفظ...' : 'حفظ تخصيص الصور'}
          </button>
        )}
      </div>

      {statusMsg && (
        <div
          className={`px-3.5 py-2.5 rounded-xl text-xs font-medium border ${
            statusMsg.type === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-red-500/10 border-red-500/30 text-red-300'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      {/* 1. Module Logo (independent per module) */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-white">صورة / شعار منظومة {moduleName}</div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              تُعرض بجانب اسم المنظومة بحجم مناسب — مستقل لكل منظومة.
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={moduleLogoInputRef}
              type="file"
              accept={ALLOWED_UPLOAD_ACCEPT}
              className="hidden"
              onChange={(e) =>
                pickImage(e, (dataUrl) => {
                  setPendingModuleLogo(dataUrl);
                  setRemoveModuleLogo(false);
                })
              }
            />
            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => moduleLogoInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {currentModuleLogoPreview ? 'تغيير الصورة' : 'رفع صورة'}
                </button>
                {currentModuleLogoPreview && (
                  <button
                    type="button"
                    onClick={() => {
                      setPendingModuleLogo(null);
                      setRemoveModuleLogo(true);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    حذف
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 p-3 rounded-lg bg-[#0B1120] border border-slate-800/80">
          {currentModuleLogoPreview ? (
            <img
              src={currentModuleLogoPreview}
              alt={moduleName}
              className="w-10 h-10 rounded-lg object-cover border border-slate-700 shrink-0"
            />
          ) : (
            <div className="w-10 h-10 rounded-lg bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-400 shrink-0">
              <ImageIcon className="w-5 h-5" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-sm font-bold text-white truncate">
              {settings?.shop_name || moduleName}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              معاينة الظهور بجانب اسم المنظومة ({moduleName})
              {pendingModuleLogo ? ' — بانتظار الضغط على حفظ' : ''}
            </div>
          </div>
        </div>
      </div>

      {!logoOnly && (
        <>
          {/* 2. Product Tile Size Control */}
          <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
            <div>
              <div className="text-sm font-semibold text-white flex items-center gap-2">
                <LayoutGrid className="w-4 h-4 text-emerald-400" />
                حجم مربعات المنتجات في شاشة الكاشير
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                اختر الحجم المناسب لمربعات الأصناف في المطعم/المقهى؛ الأصغر يعرض أصنافاً أكثر والأكبر يبرز الصور.
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {TILE_SIZE_OPTIONS.map((opt) => {
                const active = draft.tileSize === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={!canEdit}
                    onClick={() => setDraft((prev) => ({ ...prev, tileSize: opt.value as CashierTileSize }))}
                    className={`p-3 rounded-xl border text-right transition-colors cursor-pointer disabled:opacity-60 ${
                      active
                        ? 'bg-blue-600/20 border-blue-500 text-white'
                        : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-600'
                    }`}
                  >
                    <div className="text-xs font-bold">{opt.label}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Product Tile Background Mode */}
          <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-white">خلفية مربعات المنتجات</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  اختر الخلفية العادية، أو استخدام صورة كل منتج كخلفية لمربعه، أو رفع صورة خلفية موحدة لجميع المربعات.
                </div>
              </div>
              {canEdit && draft.tileBgMode !== 'default' && (
                <button
                  type="button"
                  onClick={() => setDraft((prev) => ({ ...prev, tileBgMode: 'default' }))}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  العودة للخلفية العادية
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(
                [
                  { id: 'default', label: 'الخلفية العادية' },
                  { id: 'product_image', label: 'صورة المنتج كخلفية' },
                  { id: 'custom_image', label: 'صورة خلفية مخصصة' },
                ] as Array<{ id: CashierTileBgMode; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => setDraft((prev) => ({ ...prev, tileBgMode: m.id }))}
                  className={`px-3 py-2 rounded-lg border text-xs font-semibold cursor-pointer transition-colors disabled:opacity-60 ${
                    draft.tileBgMode === m.id
                      ? 'bg-emerald-600/20 border-emerald-500 text-emerald-200'
                      : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-600'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {draft.tileBgMode === 'custom_image' && (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <input
                  ref={tileBgInputRef}
                  type="file"
                  accept={ALLOWED_UPLOAD_ACCEPT}
                  className="hidden"
                  onChange={(e) =>
                    pickImage(e, (dataUrl) => {
                      setPendingTileBg(dataUrl);
                      setRemoveTileBg(false);
                    })
                  }
                />
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={() => tileBgInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {currentTileBgPreview ? 'تغيير صورة الخلفية' : 'رفع صورة خلفية'}
                    </button>
                    {currentTileBgPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setPendingTileBg(null);
                          setRemoveTileBg(true);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        حذف الصورة
                      </button>
                    )}
                  </>
                )}
              </div>
            )}

            {draft.tileBgMode !== 'default' && (
              <div className="flex flex-wrap items-center gap-4 pt-2">
                <div
                  className="relative w-40 h-24 rounded-xl border border-slate-700 overflow-hidden bg-slate-900 flex flex-col justify-between p-2.5 shrink-0"
                >
                  {currentTileBgPreview && draft.tileBgMode === 'custom_image' ? (
                    <img
                      src={currentTileBgPreview}
                      alt="معاينة خلفية المربع"
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                  ) : (
                    <div className="absolute inset-0 bg-gradient-to-br from-blue-900/70 via-slate-800 to-emerald-900/70" />
                  )}
                  <div
                    className="absolute inset-0"
                    style={{
                      background: `linear-gradient(to top, rgba(2,6,23,${Math.min(0.95, previewOverlayAlpha + 0.18)}), rgba(2,6,23,${previewOverlayAlpha * 0.7}))`,
                    }}
                  />
                  <div className="relative z-10 text-[11px] font-bold text-white drop-shadow">
                    معاينة اسم المنتج
                  </div>
                  <div className="relative z-10 text-xs font-mono-num font-bold text-emerald-300 drop-shadow">
                    15.00 د.ل
                  </div>
                </div>
                <div className="flex-1 min-w-[200px] space-y-1.5">
                  <label className="text-xs text-slate-300 flex items-center justify-between">
                    <span>درجة التعتيم لوضوح النص والسعر</span>
                    <span className="font-mono-num text-blue-300">{draft.tileBgOverlayOpacity}%</span>
                  </label>
                  <input
                    type="range"
                    min={25}
                    max={90}
                    disabled={!canEdit}
                    value={draft.tileBgOverlayOpacity}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        tileBgOverlayOpacity: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-blue-500 cursor-pointer"
                  />
                </div>
              </div>
            )}
          </div>

          {/* 4. Cashier Screen Background Image */}
          <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-semibold text-white">صورة خلفية شاشة الكاشير</div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  تظهر خلف أزرار المنتجات بشفافية مناسبة دون التأثير على سرعة الكاشير أو وضوح الفاتورة.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={cashierBgInputRef}
                  type="file"
                  accept={ALLOWED_UPLOAD_ACCEPT}
                  className="hidden"
                  onChange={(e) =>
                    pickImage(e, (dataUrl) => {
                      setPendingCashierBg(dataUrl);
                      setRemoveCashierBg(false);
                    })
                  }
                />
                {canEdit && (
                  <>
                    <button
                      type="button"
                      onClick={() => cashierBgInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      {currentCashierBgPreview ? 'تغيير الخلفية' : 'رفع خلفية'}
                    </button>
                    {currentCashierBgPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          setPendingCashierBg(null);
                          setRemoveCashierBg(true);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        حذف الخلفية
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {currentCashierBgPreview && (
              <div className="flex flex-wrap items-center gap-4">
                <div className="relative w-52 h-28 rounded-xl border border-slate-700 overflow-hidden bg-[#0B1120] shrink-0">
                  <img
                    src={currentCashierBgPreview}
                    alt="معاينة خلفية شاشة الكاشير"
                    className="w-full h-full object-cover"
                    style={{ opacity: draft.cashierBgOpacity / 100 }}
                  />
                  <div className="absolute inset-0 flex items-center justify-center">
                    <span className="px-2.5 py-1 rounded-lg bg-[#111827]/90 border border-slate-700 text-[11px] font-semibold text-white">
                      معاينة شاشة الكاشير
                    </span>
                  </div>
                </div>
                <div className="flex-1 min-w-[200px] space-y-1.5">
                  <label className="text-xs text-slate-300 flex items-center justify-between">
                    <span>وضوح صورة الخلفية</span>
                    <span className="font-mono-num text-blue-300">{draft.cashierBgOpacity}%</span>
                  </label>
                  <input
                    type="range"
                    min={5}
                    max={85}
                    disabled={!canEdit}
                    value={draft.cashierBgOpacity}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        cashierBgOpacity: Number(e.target.value),
                      }))
                    }
                    className="w-full accent-blue-500 cursor-pointer"
                  />
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
