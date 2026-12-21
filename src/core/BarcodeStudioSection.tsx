import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Barcode,
  Check,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import { apiRequest } from './api';
import {
  buildBarcodeLabelsDocumentHtml,
  LABEL_SIZE_SPECS,
  renderCode128SvgMarkup,
  type LabelRenderConfig,
} from './code128';
import type { BarcodeLabelTemplate, StoreSettings } from './types';

interface SimpleCatalogItem {
  id: number;
  name: string;
  sale_price: number;
  primary_barcode: string | null;
  barcodes: string[];
  description?: string;
}

interface BarcodeStudioSectionProps {
  systemType: 'food' | 'pharmacy';
  settings: StoreSettings | null;
  items: SimpleCatalogItem[];
  onRefreshData: () => void;
  onUpdateBarcodeConfig?: (patch: { auto_barcode_enabled: number; barcode_prefix: string }) => Promise<void>;
}

const ELEMENT_LABELS: Record<string, string> = {
  shop_name: 'اسم المتجر / الصيدلية',
  product_name: 'اسم الصنف',
  price: 'السعر',
  barcode: 'الباركود والرقم (Code 128)',
  extra_info: 'معلومات إضافية',
};

const DEFAULT_ORDER = ['shop_name', 'product_name', 'price', 'barcode', 'extra_info'];

export function printLabelsHtmlSafely(
  html: string,
  settings: StoreSettings | null,
  apiBase: string
): Promise<{ ok: boolean; error?: string }> {
  return (async () => {
    try {
      if (window.desktopRuntime?.printSilentReceipt) {
        const res = await window.desktopRuntime.printSilentReceipt({
          printerName: settings?.printer_name,
          receiptSize: settings?.receipt_size,
          receiptHtml: html,
        });
        if (!res.ok) {
          await apiRequest(`${apiBase}/notifications/event`, {
            method: 'POST',
            body: JSON.stringify({
              category: 'print_failed',
              title: 'تعذر طباعة ملصق الباركود',
              message: res.error || 'الطابعة غير متصلة أو غير جاهزة.',
              severity: 'danger',
              targetTab: 'settings',
            }),
          }).catch(() => {});
        }
        return res;
      }

      // Browser runtime iframe print (avoids blocked popups and preserves active POS/Settings state)
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc || !iframe.contentWindow) {
        iframe.remove();
        throw new Error('تعذر تهيئة نافذة الطباعة في المتصفح.');
      }
      doc.open();
      doc.write(html);
      doc.close();
      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } finally {
          setTimeout(() => iframe.remove(), 1200);
        }
      }, 150);
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'تعذر الطباعة';
      await apiRequest(`${apiBase}/notifications/event`, {
        method: 'POST',
        body: JSON.stringify({
          category: 'print_failed',
          title: 'خطأ في طباعة ملصق الباركود',
          message,
          severity: 'danger',
          targetTab: 'settings',
        }),
      }).catch(() => {});
      return { ok: false, error: message };
    }
  })();
}

export const BarcodeStudioSection: React.FC<BarcodeStudioSectionProps> = ({
  systemType,
  settings,
  items,
  onRefreshData,
  onUpdateBarcodeConfig,
}) => {
  const apiBase = systemType === 'pharmacy' ? '/api/pharmacy' : '/api/store';
  const currency = settings?.currency || 'د.ل';
  const shopName = settings?.shop_name || (systemType === 'pharmacy' ? 'صيدلية' : 'متجر');

  // Auto-generation setting state
  const [autoBarcodeEnabled, setAutoBarcodeEnabled] = useState<boolean>(
    (settings?.auto_barcode_enabled ?? 1) === 1
  );
  const [barcodePrefix, setBarcodePrefix] = useState<string>(settings?.barcode_prefix || '');

  // Create item + Code 128 form
  const [itemName, setItemName] = useState('');
  const [salePrice, setSalePrice] = useState('');
  const [purchasePrice, setPurchasePrice] = useState('');
  const [description, setDescription] = useState('');
  const [sku, setSku] = useState('');
  const [manualBarcode, setManualBarcode] = useState('');
  const [stockQty, setStockQty] = useState('0');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [creating, setCreating] = useState(false);

  // Label templates
  const [templates, setTemplates] = useState<BarcodeLabelTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(null);
  const [tplName, setTplName] = useState('قالب مخصص');
  const [labelSize, setLabelSize] = useState('50x30mm');
  const [showShopName, setShowShopName] = useState(true);
  const [showProductName, setShowProductName] = useState(true);
  const [showPrice, setShowPrice] = useState(true);
  const [showBarcodeImage, setShowBarcodeImage] = useState(true);
  const [showBarcodeText, setShowBarcodeText] = useState(true);
  const [showExtraInfo, setShowExtraInfo] = useState(false);
  const [extraInfoText, setExtraInfoText] = useState('');
  const [elementsOrder, setElementsOrder] = useState<string[]>(DEFAULT_ORDER);
  const [isDefaultTpl, setIsDefaultTpl] = useState(true);

  // Preview & Printing
  const [previewItemId, setPreviewItemId] = useState<number | ''>('');
  const [copies, setCopies] = useState<number>(1);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lastCreatedItem, setLastCreatedItem] = useState<SimpleCatalogItem | null>(null);

  useEffect(() => {
    setAutoBarcodeEnabled((settings?.auto_barcode_enabled ?? 1) === 1);
    setBarcodePrefix(settings?.barcode_prefix || '');
  }, [settings?.auto_barcode_enabled, settings?.barcode_prefix]);

  const applyTemplateToEditor = useCallback((tpl: BarcodeLabelTemplate) => {
    setSelectedTemplateId(tpl.id);
    setTplName(tpl.name);
    setLabelSize(tpl.label_size || '50x30mm');
    setShowShopName(tpl.show_shop_name === 1);
    setShowProductName(tpl.show_product_name === 1);
    setShowPrice(tpl.show_price === 1);
    setShowBarcodeImage(tpl.show_barcode_image === 1);
    setShowBarcodeText(tpl.show_barcode_text === 1);
    setShowExtraInfo(tpl.show_extra_info === 1);
    setExtraInfoText(tpl.extra_info_text || '');
    setIsDefaultTpl(tpl.is_default === 1);
    try {
      const parsed = JSON.parse(tpl.elements_order_json || '[]') as string[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        setElementsOrder(parsed);
      } else {
        setElementsOrder(DEFAULT_ORDER);
      }
    } catch {
      setElementsOrder(DEFAULT_ORDER);
    }
  }, []);

  const loadTemplates = useCallback(async () => {
    try {
      const rows = await apiRequest<BarcodeLabelTemplate[]>(`${apiBase}/barcode-templates`);
      setTemplates(rows);
      if (rows.length > 0) {
        const def = rows.find((r) => r.is_default === 1) || rows[0];
        applyTemplateToEditor(def);
      }
    } catch {
      // ignore if offline
    }
  }, [apiBase, applyTemplateToEditor]);

  useEffect(() => {
    loadTemplates();
  }, [loadTemplates]);

  const activeConfig: LabelRenderConfig = useMemo(
    () => ({
      label_size: labelSize,
      show_shop_name: showShopName,
      show_product_name: showProductName,
      show_price: showPrice,
      show_barcode_image: showBarcodeImage,
      show_barcode_text: showBarcodeText,
      show_extra_info: showExtraInfo,
      extra_info_text: extraInfoText,
      elements_order: elementsOrder,
    }),
    [
      labelSize,
      showShopName,
      showProductName,
      showPrice,
      showBarcodeImage,
      showBarcodeText,
      showExtraInfo,
      extraInfoText,
      elementsOrder,
    ]
  );

  const previewTarget = useMemo(() => {
    if (previewItemId) {
      const found = items.find((i) => i.id === Number(previewItemId));
      if (found) return found;
    }
    if (lastCreatedItem) return lastCreatedItem;
    const withBarcode = items.find((i) => i.primary_barcode || i.barcodes?.length);
    if (withBarcode) return withBarcode;
    return {
      id: 0,
      name: itemName.trim() || (systemType === 'pharmacy' ? 'باراسيتامول 500 ملغ' : 'صنف تجريبي'),
      sale_price: Number(salePrice) || 12.5,
      primary_barcode: manualBarcode.trim() || (systemType === 'pharmacy' ? 'PH0100001128' : 'FS0100001128'),
      barcodes: [manualBarcode.trim() || (systemType === 'pharmacy' ? 'PH0100001128' : 'FS0100001128')],
      description: description.trim(),
    };
  }, [previewItemId, items, lastCreatedItem, itemName, salePrice, manualBarcode, description, systemType]);

  const handleGenerateCodeOnly = async () => {
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ barcode: string }>(`${apiBase}/barcodes/generate`, {
        method: 'POST',
        body: JSON.stringify({ prefix: barcodePrefix }),
      });
      setManualBarcode(res.barcode);
      setNotice(`تم توليد باركود Code 128 فريد: ${res.barcode}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر توليد الباركود.');
    }
  };

  const handleCreateItemAndBarcode = async (andPrint: boolean) => {
    setErrorMsg(null);
    setNotice(null);
    if (!itemName.trim()) {
      setErrorMsg(systemType === 'pharmacy' ? 'اسم الدواء مطلوب.' : 'اسم المنتج مطلوب.');
      return;
    }
    const priceNum = Number(salePrice);
    if (!Number.isFinite(priceNum) || priceNum < 0) {
      setErrorMsg('يرجى إدخال سعر بيع صحيح.');
      return;
    }

    setCreating(true);
    try {
      const res = await apiRequest<{ barcode: string; item: SimpleCatalogItem }>(
        `${apiBase}/barcodes/create-item`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: itemName.trim(),
            sale_price: priceNum,
            purchase_price: Number(purchasePrice || 0),
            description: description.trim(),
            sku: sku.trim(),
            barcode: manualBarcode.trim() || undefined,
            stock_qty: Number(stockQty || 0),
            batch_number: batchNumber.trim() || undefined,
            expiry_date: expiryDate.trim() || undefined,
          }),
        }
      );

      setLastCreatedItem(res.item);
      setPreviewItemId(res.item.id);
      setNotice(`تم حفظ الصنف (${res.item.name}) بالباركود Code 128: ${res.barcode} في قاعدة البيانات.`);
      setItemName('');
      setSalePrice('');
      setPurchasePrice('');
      setDescription('');
      setSku('');
      setManualBarcode('');
      setStockQty('0');
      setBatchNumber('');
      setExpiryDate('');
      onRefreshData();

      if (andPrint) {
        const html = buildBarcodeLabelsDocumentHtml(
          activeConfig,
          {
            shopName,
            productName: res.item.name,
            price: res.item.sale_price,
            currency,
            barcode: res.barcode,
            extraInfo: res.item.description || extraInfoText,
          },
          copies
        );
        const printRes = await printLabelsHtmlSafely(html, settings, apiBase);
        if (!printRes.ok) {
          setErrorMsg(
            `تم حفظ الصنف والباركود (${res.barcode}) بنجاح في قاعدة البيانات، لكن تعذر الطباعة: ${printRes.error || 'الطابعة غير متصلة'}.`
          );
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر إنشاء الصنف والباركود.');
    } finally {
      setCreating(false);
    }
  };

  const handleSaveTemplate = async (asNew = false) => {
    setErrorMsg(null);
    setNotice(null);
    try {
      const saved = await apiRequest<BarcodeLabelTemplate>(`${apiBase}/barcode-templates`, {
        method: 'POST',
        body: JSON.stringify({
          id: asNew ? undefined : selectedTemplateId || undefined,
          name: tplName.trim() || 'قالب ملصق',
          label_size: labelSize,
          show_shop_name: showShopName,
          show_product_name: showProductName,
          show_price: showPrice,
          show_barcode_image: showBarcodeImage,
          show_barcode_text: showBarcodeText,
          show_extra_info: showExtraInfo,
          extra_info_text: extraInfoText,
          elements_order: elementsOrder,
          is_default: isDefaultTpl,
        }),
      });
      await loadTemplates();
      setSelectedTemplateId(saved.id);
      setNotice(`تم حفظ قالب الملصق "${saved.name}" بنجاح.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ القالب.');
    }
  };

  const handleDeleteTemplate = async () => {
    if (!selectedTemplateId) return;
    setErrorMsg(null);
    try {
      await apiRequest(`${apiBase}/barcode-templates/${selectedTemplateId}`, { method: 'DELETE' });
      await loadTemplates();
      setNotice('تم حذف القالب.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حذف القالب.');
    }
  };

  const handlePrintPreviewLabels = async () => {
    setErrorMsg(null);
    const barcodeValue = previewTarget.primary_barcode || previewTarget.barcodes?.[0] || 'FS0100001000';
    const html = buildBarcodeLabelsDocumentHtml(
      activeConfig,
      {
        shopName,
        productName: previewTarget.name,
        price: previewTarget.sale_price,
        currency,
        barcode: barcodeValue,
        extraInfo: previewTarget.description || extraInfoText,
      },
      copies
    );
    const res = await printLabelsHtmlSafely(html, settings, apiBase);
    if (res.ok) {
      setNotice(`تم إرسال ${copies} ملصق باركود (${barcodeValue}) إلى الطابعة.`);
    } else {
      setErrorMsg(`فشلت طباعة الملصق: ${res.error || 'تحقق من الطابعة'}`);
    }
  };

  const moveElement = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= elementsOrder.length) return;
    const copy = [...elementsOrder];
    const [picked] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, picked);
    setElementsOrder(copy);
  };

  const previewBarcodeCode = previewTarget.primary_barcode || previewTarget.barcodes?.[0] || 'FS0100001128';
  const previewSvg = useMemo(
    () => renderCode128SvgMarkup(previewBarcodeCode, { height: 42 }),
    [previewBarcodeCode]
  );

  const previewSpec = LABEL_SIZE_SPECS[labelSize] || LABEL_SIZE_SPECS['50x30mm'];

  return (
    <div className="space-y-5">
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs flex items-center gap-2">
          <Check className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{notice}</span>
        </div>
      )}
      {errorMsg && (
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-xs">
          {errorMsg}
        </div>
      )}

      {/* Auto-Generation Toggle Card */}
      <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <Barcode className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="text-base font-bold text-white">إنشاء باركود (Code 128)</h2>
              <p className="text-xs text-slate-400">
                توليد تلقائي لباركود Code 128 غير مكرر ومتوافق مع قارئ الباركود، مع محرر قوالب الملصقات
              </p>
            </div>
          </div>

          {onUpdateBarcodeConfig && (
            <button
              type="button"
              onClick={async () => {
                await onUpdateBarcodeConfig({
                  auto_barcode_enabled: autoBarcodeEnabled ? 1 : 0,
                  barcode_prefix: barcodePrefix,
                });
                setNotice('تم حفظ إعدادات التوليد التلقائي للباركود.');
              }}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              <span>حفظ إعداد التوليد التلقائي</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
          <label className="flex items-center gap-3 p-3 rounded-xl bg-[#0B1120] border border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={autoBarcodeEnabled}
              onChange={(e) => setAutoBarcodeEnabled(e.target.checked)}
              className="accent-blue-500 w-4 h-4"
            />
            <div>
              <div className="text-sm font-semibold text-white">توليد باركود تلقائياً عند ترك الخانة فارغة</div>
              <div className="text-[11px] text-slate-400">
                يُنشئ رمز Code 128 فريد تلقائياً عند إضافة صنف بدون باركود يدوي (دون تغيير الباركود اليدوي إن وُجد)
              </div>
            </div>
          </label>

          <div>
            <label className="block text-xs text-slate-400 mb-1">بادئة الباركود الاختيارية (أحرف/أرقام إنجليزية فقط)</label>
            <input
              type="text"
              dir="ltr"
              value={barcodePrefix}
              onChange={(e) => setBarcodePrefix(e.target.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 6))}
              placeholder={systemType === 'pharmacy' ? 'PH' : 'FS'}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm font-mono-num outline-none"
            />
          </div>
        </div>
      </div>

      {/* Direct Item + Barcode Creator & Label Studio Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Left Column: Create Item + Barcode Directly from Settings */}
        <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Plus className="w-4 h-4 text-blue-400" />
            <span>
              {systemType === 'pharmacy' ? 'إضافة دواء وإنشاء باركود مباشرة' : 'إضافة منتج وإنشاء باركود مباشرة'}
            </span>
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs text-slate-400 mb-1">
                {systemType === 'pharmacy' ? 'اسم الدواء *' : 'اسم المنتج *'}
              </label>
              <input
                type="text"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder={systemType === 'pharmacy' ? 'مثال: أموكسيسيلين 500 ملغ' : 'مثال: زيت زيتون بكر 1 لتر'}
                className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm outline-none"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">سعر البيع ({currency}) *</label>
              <input
                type="number"
                step="any"
                min={0}
                value={salePrice}
                onChange={(e) => setSalePrice(e.target.value)}
                placeholder="0.00"
                className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm font-mono-num outline-none"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">سعر الشراء / التكلفة</label>
              <input
                type="number"
                step="any"
                min={0}
                value={purchasePrice}
                onChange={(e) => setPurchasePrice(e.target.value)}
                placeholder="0.00"
                className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm font-mono-num outline-none"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">رمز الصنف / SKU (اختياري)</label>
              <input
                type="text"
                value={sku}
                onChange={(e) => setSku(e.target.value)}
                placeholder="SKU-101"
                className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm font-mono-num outline-none"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">الكمية الافتتاحية</label>
              <input
                type="number"
                step="any"
                min={0}
                value={stockQty}
                onChange={(e) => setStockQty(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm font-mono-num outline-none"
              />
            </div>

            {systemType === 'pharmacy' && (
              <>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">رقم التشغيلة (اختياري عند الإنشاء)</label>
                  <input
                    type="text"
                    value={batchNumber}
                    onChange={(e) => setBatchNumber(e.target.value)}
                    placeholder="BATCH-01"
                    className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm font-mono-num outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">تاريخ الانتهاء</label>
                  <input
                    type="date"
                    value={expiryDate}
                    onChange={(e) => setExpiryDate(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm font-mono-num outline-none"
                  />
                </div>
              </>
            )}

            <div className="sm:col-span-2">
              <label className="block text-xs text-slate-400 mb-1">وصف إضافي (اختياري)</label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="ملاحظات أو وزن أو مواصفات..."
                className="w-full px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-sm outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs text-slate-400 mb-1">
                الباركود (اتركه فارغاً للتوليد التلقائي Code 128 أو امسحه بالباركود اليدوي)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  dir="ltr"
                  value={manualBarcode}
                  onChange={(e) => setManualBarcode(e.target.value)}
                  placeholder="توليد تلقائي Code 128 عند الترك فارغاً"
                  className="flex-1 px-3.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-emerald-300 text-sm font-mono-num outline-none"
                />
                <button
                  type="button"
                  onClick={handleGenerateCodeOnly}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-blue-400" />
                  <span>توليد Code 128</span>
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5 pt-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreateItemAndBarcode(false)}
              className="flex-1 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {creating ? 'جاري الحفظ...' : 'حفظ وإنشاء الباركود'}
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreateItemAndBarcode(true)}
              className="flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-4 h-4" />
              <span>حفظ وطباعة الملصق</span>
            </button>
          </div>
        </div>

        {/* Right Column: Custom Label Template Editor & Live Preview */}
        <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white">محرر قالب ملصق الباركود</h3>
            <div className="flex items-center gap-2">
              <select
                value={selectedTemplateId || ''}
                onChange={(e) => {
                  const found = templates.find((t) => t.id === Number(e.target.value));
                  if (found) applyTemplateToEditor(found);
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#0B1120] border border-slate-700 text-white text-xs outline-none"
              >
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.label_size}) {t.is_default === 1 ? '★' : ''}
                  </option>
                ))}
              </select>
              {templates.length > 1 && (
                <button
                  type="button"
                  onClick={handleDeleteTemplate}
                  className="p-1.5 rounded-lg text-red-400 hover:bg-red-950/50 cursor-pointer"
                  title="حذف القالب"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">اسم القالب</label>
              <input
                type="text"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-xs outline-none"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">مقاس الملصق الحراري</label>
              <select
                value={labelSize}
                onChange={(e) => setLabelSize(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white text-xs outline-none"
              >
                {Object.entries(LABEL_SIZE_SPECS).map(([key, spec]) => (
                  <option key={key} value={key}>
                    {spec.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Field Toggles */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            {[
              { label: 'اسم المحل', checked: showShopName, set: setShowShopName },
              { label: 'اسم المنتج', checked: showProductName, set: setShowProductName },
              { label: 'السعر', checked: showPrice, set: setShowPrice },
              { label: 'صورة Code 128', checked: showBarcodeImage, set: setShowBarcodeImage },
              { label: 'الرقم أسفل الباركود', checked: showBarcodeText, set: setShowBarcodeText },
              { label: 'معلومات إضافية', checked: showExtraInfo, set: setShowExtraInfo },
            ].map((opt) => (
              <label
                key={opt.label}
                className="flex items-center gap-2 p-2 rounded-lg bg-[#0B1120] border border-slate-800 text-slate-200 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={opt.checked}
                  onChange={(e) => opt.set(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>{opt.label}</span>
              </label>
            ))}
          </div>

          {showExtraInfo && (
            <div>
              <label className="block text-xs text-slate-400 mb-1">نص المعلومات الإضافية الافتراضي</label>
              <input
                type="text"
                value={extraInfoText}
                onChange={(e) => setExtraInfoText(e.target.value)}
                placeholder="صنع في ... / هاتف المحل ..."
                className="w-full px-3 py-1.5 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-xs outline-none"
              />
            </div>
          )}

          {/* Element Order Controls */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-400">ترتيب العناصر داخل الملصق:</div>
            <div className="space-y-1">
              {elementsOrder.map((key, idx) => (
                <div
                  key={key}
                  className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#0B1120] border border-slate-800 text-xs text-slate-200"
                >
                  <span>
                    {idx + 1}. {ELEMENT_LABELS[key] || key}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveElement(idx, -1)}
                      className="p-1 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5 text-blue-400" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === elementsOrder.length - 1}
                      onClick={() => moveElement(idx, 1)}
                      className="p-1 rounded hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5 text-blue-400" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isDefaultTpl}
              onChange={(e) => setIsDefaultTpl(e.target.checked)}
              className="accent-blue-500"
            />
            <span>اعتماد هذا القالب كقالب افتراضي للطباعة</span>
          </label>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => handleSaveTemplate(false)}
              className="flex-1 py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer"
            >
              حفظ تعديلات القالب
            </button>
            <button
              type="button"
              onClick={() => handleSaveTemplate(true)}
              className="py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
            >
              حفظ كقالب جديد
            </button>
          </div>

          {/* Live Sticker Preview + Batch Copy Print */}
          <div className="border-t border-slate-800 pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-200">
                معاينة حية للملصق ({previewSpec.label})
              </span>
              <select
                value={previewItemId}
                onChange={(e) => setPreviewItemId(e.target.value ? Number(e.target.value) : '')}
                className="max-w-[200px] px-2.5 py-1 rounded-lg bg-[#0B1120] border border-slate-700 text-white text-xs outline-none"
              >
                <option value="">عينة تلقائية / آخر صنف</option>
                {items.slice(0, 120).map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.name} ({it.primary_barcode || 'بدون باركود'})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex justify-center p-4 rounded-xl bg-[#0B1120] border border-slate-800">
              <div
                dir="rtl"
                style={{
                  width: `${Math.round(previewSpec.widthMm * 4.5)}px`,
                  minHeight: `${Math.round(previewSpec.heightMm * 4.5)}px`,
                }}
                className="bg-white text-black rounded-md p-2.5 shadow-lg flex flex-col justify-between items-center text-center gap-1"
              >
                {elementsOrder.map((key) => {
                  if (key === 'shop_name' && showShopName) {
                    return (
                      <div key={key} className="text-[11px] font-bold text-slate-700 truncate max-w-full">
                        {shopName}
                      </div>
                    );
                  }
                  if (key === 'product_name' && showProductName) {
                    return (
                      <div key={key} className="text-xs font-extrabold text-black truncate max-w-full">
                        {previewTarget.name}
                      </div>
                    );
                  }
                  if (key === 'price' && showPrice) {
                    return (
                      <div key={key} className="text-xs font-black text-black font-mono-num" dir="ltr">
                        {Number(previewTarget.sale_price || 0).toFixed(2)} {currency}
                      </div>
                    );
                  }
                  if (key === 'barcode' && (showBarcodeImage || showBarcodeText)) {
                    return (
                      <div key={key} className="w-full flex flex-col items-center">
                        {showBarcodeImage && (
                          <div
                            className="w-[92%] h-9"
                            dangerouslySetInnerHTML={{ __html: previewSvg }}
                          />
                        )}
                        {showBarcodeText && (
                          <div className="text-[10px] font-bold font-mono-num text-black tracking-wider" dir="ltr">
                            {previewBarcodeCode}
                          </div>
                        )}
                      </div>
                    );
                  }
                  if (key === 'extra_info' && showExtraInfo) {
                    const txt = previewTarget.description || extraInfoText;
                    if (!txt) return null;
                    return (
                      <div key={key} className="text-[10px] text-slate-700 truncate max-w-full">
                        {txt}
                      </div>
                    );
                  }
                  return null;
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-2">
                <label className="text-xs text-slate-400 whitespace-nowrap">عدد النسخ:</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={copies}
                  onChange={(e) => setCopies(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
                  className="w-20 px-2.5 py-2 rounded-xl bg-[#0B1120] border border-slate-700 text-white text-xs text-center font-mono-num outline-none"
                />
              </div>
              <button
                type="button"
                onClick={handlePrintPreviewLabels}
                className="flex-1 flex items-center justify-center gap-2 py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>طباعة {copies} ملصق باركود</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
