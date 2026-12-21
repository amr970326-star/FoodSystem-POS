import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, CheckCircle2, Edit3, Image as ImageIcon, Plus, Printer, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react';
import { apiRequest } from '../../core/api';
import { printLabelsHtmlSafely } from '../../core/BarcodeStudioSection';
import {
  ALLOWED_UPLOAD_ACCEPT,
  deleteStoreImage,
  readImageFileAsDataUrl,
  uploadStoreImage,
} from '../../core/cashierVisualConfig';
import { buildBarcodeLabelsDocumentHtml } from '../../core/code128';
import { MODULE_REGISTRY } from '../../core/moduleRegistry';
import type { BarcodeLabelTemplate, ClothingAttributesMode, Product, StoreSettings, Supplier } from '../../core/types';
import { useBarcodeScanner } from '../../core/useBarcodeScanner';

interface ProductsPageProps {
  products: Product[];
  suppliers: Supplier[];
  currency: string;
  settings: StoreSettings | null;
  systemType?: string;
  onRefresh: () => Promise<void>;
}

const EMPTY_FORM = {
  id: undefined as number | undefined,
  name: '',
  category: 'مواد غذائية',
  has_barcode: true,
  barcodesText: '',
  sku: '',
  description: '',
  color: '',
  size: '',
  purchase_price: 0,
  sale_price: 0,
  prep_time_minutes: '' as string | number,
  stock_qty: 0,
  min_stock: 5,
  expiry_date: '',
  supplier_id: '' as string | number,
  image_url: '',
};

export const ProductsPage: React.FC<ProductsPageProps> = ({
  products,
  suppliers,
  currency,
  settings,
  systemType = 'food',
  onRefresh,
}) => {
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'barcode' | 'manual'>('all');
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [barcodeStatus, setBarcodeStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pendingImageDataUrl, setPendingImageDataUrl] = useState<string | null>(null);
  const [removeExistingImage, setRemoveExistingImage] = useState(false);

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const autoBarcodeEnabled = (settings?.auto_barcode_enabled ?? 1) === 1;
  const isClothing = systemType === 'clothing';
  const isRestaurant = systemType === 'restaurant';
  const clothingMode: ClothingAttributesMode = settings?.clothing_attributes_mode || 'both';
  const showColor = isClothing && (clothingMode === 'both' || clothingMode === 'color_only');
  const showSize = isClothing && (clothingMode === 'both' || clothingMode === 'size_only');
  const defaultCategories = MODULE_REGISTRY[systemType]?.defaultCategories || ['مواد غذائية', 'عام'];

  const checkBarcodeDuplicates = useCallback(
    (rawCodesText: string, editingId?: number): string | null => {
      const codes = rawCodesText
        .split(/[,،\n]+/)
        .map((b) => b.trim())
        .filter(Boolean);
      for (const code of codes) {
        const conflict = products.find(
          (p) =>
            p.id !== editingId &&
            (p.primary_barcode === code || p.barcodes.some((b) => b === code))
        );
        if (conflict) {
          return `الباركود (${code}) مسجل مسبقاً للمنتج: ${conflict.name}`;
        }
      }
      return null;
    },
    [products]
  );

  const handleBarcodeRead = useCallback(
    (scannedRaw: string) => {
      const clean = scannedRaw.trim();
      if (!clean) return;
      const conflictMsg = checkBarcodeDuplicates(clean, form.id);
      if (conflictMsg) {
        setError(conflictMsg);
        setBarcodeStatus({ ok: false, text: conflictMsg });
        setForm((prev) => ({ ...prev, barcodesText: clean }));
        setTimeout(() => {
          barcodeInputRef.current?.focus();
          barcodeInputRef.current?.select();
        }, 10);
        return;
      }

      setError(null);
      setBarcodeStatus({ ok: true, text: `تمت قراءة الباركود (${clean}) بنجاح وهو متاح للتسجيل.` });
      setForm((prev) => ({ ...prev, barcodesText: clean }));
      setTimeout(() => {
        nameInputRef.current?.focus();
      }, 20);
    },
    [checkBarcodeDuplicates, form.id]
  );

  useEffect(() => {
    if (showModal && form.has_barcode && !form.id) {
      const timer = setTimeout(() => {
        barcodeInputRef.current?.focus();
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [showModal, form.has_barcode, form.id]);

  useBarcodeScanner({
    enabled: showModal && form.has_barcode,
    onScan: handleBarcodeRead,
    primaryInputRef: barcodeInputRef,
  });

  const filtered = useMemo(() => {
    return products.filter((p) => {
      if (filterType === 'barcode' && !p.has_barcode) return false;
      if (filterType === 'manual' && p.has_barcode) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          p.category.toLowerCase().includes(q) ||
          (p.sku || '').toLowerCase().includes(q) ||
          p.barcodes.some((b) => b.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [products, filterType, search]);

  const liveProfit = Number(form.sale_price) - Number(form.purchase_price);
  const liveMargin =
    Number(form.sale_price) > 0 ? ((liveProfit / Number(form.sale_price)) * 100).toFixed(1) : '0.0';

  const openAdd = () => {
    setForm({
      ...EMPTY_FORM,
      category: defaultCategories[0] || 'عام',
      has_barcode: systemType !== 'cafe' && systemType !== 'restaurant',
    });
    setError(null);
    setBarcodeStatus(null);
    setPendingImageDataUrl(null);
    setRemoveExistingImage(false);
    setShowModal(true);
  };

  const openEdit = (p: Product) => {
    setForm({
      id: p.id,
      name: p.name,
      category: p.category,
      has_barcode: Boolean(p.has_barcode),
      barcodesText: p.barcodes.join(', '),
      sku: p.sku || '',
      description: p.description || '',
      color: p.color || '',
      size: p.size || '',
      purchase_price: p.purchase_price,
      sale_price: p.sale_price,
      prep_time_minutes:
        p.prep_time_minutes !== undefined && p.prep_time_minutes !== null && p.prep_time_minutes > 0
          ? p.prep_time_minutes
          : '',
      stock_qty: p.stock_qty,
      min_stock: p.min_stock,
      expiry_date: p.expiry_date || '',
      supplier_id: p.supplier_id || '',
      image_url: p.image_url || '',
    });
    setError(null);
    setBarcodeStatus(null);
    setPendingImageDataUrl(null);
    setRemoveExistingImage(false);
    setShowModal(true);
  };

  const handleGenerateCode128 = async () => {
    setError(null);
    setGeneratingCode(true);
    try {
      const res = await apiRequest<{ barcode: string }>('/api/store/barcodes/generate', {
        method: 'POST',
        body: JSON.stringify({ prefix: settings?.barcode_prefix || undefined }),
      });
      setForm((prev) => ({
        ...prev,
        has_barcode: true,
        barcodesText: prev.barcodesText.trim()
          ? `${prev.barcodesText.trim()}, ${res.barcode}`
          : res.barcode,
      }));
      setBarcodeStatus({ ok: true, text: `تم توليد باركود Code 128 فريد: ${res.barcode}` });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر توليد باركود Code 128.');
    } finally {
      setGeneratingCode(false);
    }
  };

  const handlePrintProductLabel = async (p: Product) => {
    const code = p.primary_barcode || p.barcodes[0];
    if (!code) {
      setNotice('هذا المنتج لا يحتوي على باركود مسجل للطباعة.');
      return;
    }
    try {
      const templates = await apiRequest<BarcodeLabelTemplate[]>('/api/store/barcode-templates');
      const tpl = templates.find((t) => t.is_default === 1) || templates[0];
      let order = ['shop_name', 'product_name', 'price', 'barcode', 'extra_info'];
      if (tpl?.elements_order_json) {
        try {
          const parsed = JSON.parse(tpl.elements_order_json);
          if (Array.isArray(parsed) && parsed.length > 0) order = parsed;
        } catch {
          // keep default
        }
      }
      const html = buildBarcodeLabelsDocumentHtml(
        {
          label_size: tpl?.label_size || '50x30mm',
          show_shop_name: tpl ? tpl.show_shop_name : true,
          show_product_name: tpl ? tpl.show_product_name : true,
          show_price: tpl ? tpl.show_price : true,
          show_barcode_image: tpl ? tpl.show_barcode_image : true,
          show_barcode_text: tpl ? tpl.show_barcode_text : true,
          show_extra_info: tpl ? tpl.show_extra_info : false,
          extra_info_text: tpl?.extra_info_text || '',
          elements_order: order,
        },
        {
          shopName: settings?.shop_name || 'FoodSystem',
          productName: p.name,
          price: p.sale_price,
          currency,
          barcode: code,
          extraInfo: p.description || '',
        },
        1
      );
      const res = await printLabelsHtmlSafely(html, settings, '/api/store');
      if (res.ok) {
        setNotice(`تمت طباعة ملصق الباركود للمنتج "${p.name}" (${code}).`);
      } else {
        setNotice(`تعذر طباعة الملصق: ${res.error || 'تحقق من الطابعة'}`);
      }
    } catch {
      setNotice('تعذر تجهيز قالب طباعة الملصق.');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (form.has_barcode) {
      const conflictMsg = checkBarcodeDuplicates(form.barcodesText, form.id);
      if (conflictMsg) {
        setError(conflictMsg);
        setBarcodeStatus({ ok: false, text: conflictMsg });
        barcodeInputRef.current?.focus();
        return;
      }
    }
    setSaving(true);
    try {
      const barcodes = form.has_barcode
        ? form.barcodesText
            .split(/[,،\n]+/)
            .map((b) => b.trim())
            .filter(Boolean)
        : [];

      const previousImageUrl = form.image_url || '';
      let finalImageUrl = removeExistingImage ? '' : previousImageUrl;
      let shouldDeleteOldImage = removeExistingImage && previousImageUrl.startsWith('/api/media/');

      if (pendingImageDataUrl) {
        const uploaded = await uploadStoreImage(pendingImageDataUrl);
        finalImageUrl = uploaded.url;
        if (previousImageUrl.startsWith('/api/media/')) {
          shouldDeleteOldImage = true;
        }
      }

      const payload = {
        name: form.name,
        category: form.category,
        has_barcode: form.has_barcode,
        auto_generate_barcode: form.has_barcode && barcodes.length === 0 && autoBarcodeEnabled,
        barcodes,
        sku: form.sku,
        description: form.description,
        color: form.color,
        size: form.size,
        purchase_price: Number(form.purchase_price),
        sale_price: Number(form.sale_price),
        prep_time_minutes:
          form.prep_time_minutes === '' || form.prep_time_minutes === null
            ? null
            : Number(form.prep_time_minutes),
        stock_qty: Number(form.stock_qty),
        min_stock: Number(form.min_stock),
        expiry_date: form.expiry_date || null,
        supplier_id: form.supplier_id ? Number(form.supplier_id) : null,
        image_url: finalImageUrl,
      };

      if (form.id) {
        await apiRequest(`/api/store/products/${form.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest('/api/store/products', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      if (shouldDeleteOldImage && previousImageUrl) {
        await deleteStoreImage(previousImageUrl);
      }
      setPendingImageDataUrl(null);
      setRemoveExistingImage(false);
      setShowModal(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ المنتج.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (p: Product) => {
    await apiRequest(`/api/store/products/${p.id}`, { method: 'DELETE' });
    await onRefresh();
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-slate-400 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1 min-w-[240px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث بالاسم، التصنيف، SKU، أو الباركود..."
              className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            />
          </div>
          <div className="flex items-center gap-1 p-1 bg-[#0B1120] rounded-lg border border-slate-800">
            {([
              ['all', 'الكل'],
              ['barcode', 'بباركود'],
              ['manual', 'يدوي (بدون باركود)'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterType(key)}
                className={`px-3 py-1 text-xs rounded-md cursor-pointer font-medium ${
                  filterType === key
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={openAdd}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة منتج جديد</span>
        </button>
      </div>

      <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-400">
            لا توجد منتجات مطابقة. أضف منتجاتك بالباركود أو منتجات يدوية بدون باركود لتظهر في الكاشير.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-semibold">المنتج</th>
                  <th className="py-3 px-4 font-semibold">النوع والباركود</th>
                  <th className="py-3 px-4 font-semibold">سعر الشراء</th>
                  <th className="py-3 px-4 font-semibold">سعر البيع</th>
                  <th className="py-3 px-4 font-semibold">الربح</th>
                  <th className="py-3 px-4 font-semibold">الكمية</th>
                  <th className="py-3 px-4 font-semibold">الصلاحية والمورد</th>
                  <th className="py-3 px-4 font-semibold">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {filtered.map((p) => {
                  const profit = p.sale_price - p.purchase_price;
                  const low = p.stock_qty <= p.min_stock;
                  return (
                    <tr key={p.id} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          {p.image_url ? (
                            <img
                              src={p.image_url}
                              alt={p.name}
                              className="w-10 h-10 rounded-lg object-cover border border-slate-700 shrink-0 bg-slate-900"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-lg bg-slate-800/70 border border-slate-700/60 flex items-center justify-center text-slate-500 shrink-0">
                              <ImageIcon className="w-4 h-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="font-semibold text-white truncate">{p.name}</div>
                            <div className="text-xs text-slate-400">
                              {p.category}
                              {p.sku ? ` · ${p.sku}` : ''}
                              {showColor && p.color ? ` · اللون: ${p.color}` : ''}
                              {showSize && p.size ? ` · المقاس: ${p.size}` : ''}
                              {isRestaurant && p.prep_time_minutes ? ` · التحضير: ${p.prep_time_minutes} د` : ''}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs">
                        {p.has_barcode ? (
                          <div>
                            <div className="text-blue-300">مسح باركود</div>
                            <div className="text-slate-400 font-mono-num">{p.barcodes.join(' · ')}</div>
                          </div>
                        ) : (
                          <span className="text-amber-300">منتج يدوي (أزرار الكاشير)</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-slate-300">
                        {p.purchase_price.toFixed(2)} {currency}
                      </td>
                      <td className="py-3 px-4 font-mono-num font-semibold text-white">
                        {p.sale_price.toFixed(2)} {currency}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-emerald-400">
                        {profit.toFixed(2)} {currency}
                      </td>
                      <td className="py-3 px-4 font-mono-num">
                        <span className={low ? 'text-red-400 font-bold' : 'text-slate-200'}>
                          {p.stock_qty}
                        </span>
                        <div className="text-[11px] text-slate-500">الحد الأدنى: {p.min_stock}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-400">
                        <div className="font-mono-num">{p.expiry_date || '—'}</div>
                        <div>{p.supplier_name || '—'}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          {(p.primary_barcode || p.barcodes.length > 0) && (
                            <button
                              type="button"
                              onClick={() => handlePrintProductLabel(p)}
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-emerald-300 cursor-pointer"
                              title="طباعة ملصق باركود Code 128"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEdit(p)}
                            className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-blue-300 cursor-pointer"
                            title="تعديل"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(p)}
                            className="p-1.5 rounded bg-red-950/60 hover:bg-red-900/60 text-red-300 cursor-pointer"
                            title="حذف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#111827] border border-slate-800 rounded-2xl p-6 max-h-[90vh] overflow-y-auto scroll-clean">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-white">{form.id ? 'تعديل المنتج' : 'إضافة منتج جديد'}</h3>
              <button type="button" onClick={() => setShowModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-red-950/60 border border-red-800 text-red-300 text-xs">{error}</div>
              )}

              <div className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 space-y-2">
                <div className="text-xs text-slate-300 font-semibold">طريقة البيع في الكاشير والباركود</div>
                <div className="flex flex-wrap gap-4">
                  <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="radio"
                      className="accent-blue-500"
                      checked={form.has_barcode}
                      onChange={() => {
                        setForm({ ...form, has_barcode: true });
                        setTimeout(() => barcodeInputRef.current?.focus(), 20);
                      }}
                    />
                    <span>يحتوي على باركود (أو توليد Code 128 تلقائي)</span>
                  </label>
                  <label className="flex items-center gap-2 text-xs text-amber-300 cursor-pointer">
                    <input
                      type="radio"
                      className="accent-blue-500"
                      checked={!form.has_barcode}
                      onChange={() => {
                        setBarcodeStatus(null);
                        setForm({ ...form, has_barcode: false });
                        setTimeout(() => nameInputRef.current?.focus(), 20);
                      }}
                    />
                    <span>بدون باركود (منتج يدوي يظهر كمربع سريع بالكاشير)</span>
                  </label>
                </div>

                {form.has_barcode && (
                  <div className="pt-2 space-y-1.5">
                    <label className="block text-xs text-slate-400">
                      {autoBarcodeEnabled
                        ? 'امسح الباركود بـ USB أو اضغط توليد Code 128 — أو اتركه فارغاً للتوليد التلقائي عند الحفظ'
                        : 'امسح الباركود بـ USB الآن (يمكن فصل أكثر من باركود بفاصلة ,)'}
                    </label>
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Barcode className="w-4 h-4 text-blue-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          ref={barcodeInputRef}
                          type="text"
                          required={!autoBarcodeEnabled}
                          autoFocus={!form.id}
                          dir="ltr"
                          value={form.barcodesText}
                          onChange={(e) => {
                            const val = e.target.value;
                            setForm({ ...form, barcodesText: val });
                            const conflictMsg = checkBarcodeDuplicates(val, form.id);
                            if (conflictMsg) {
                              setBarcodeStatus({ ok: false, text: conflictMsg });
                            } else if (val.trim()) {
                              setBarcodeStatus({ ok: true, text: 'الباركود متاح للتسجيل.' });
                            } else {
                              setBarcodeStatus(null);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleBarcodeRead(form.barcodesText);
                            }
                          }}
                          placeholder={autoBarcodeEnabled ? 'فارغ = توليد Code 128 تلقائياً' : 'مرّر قارئ الباركود USB هنا...'}
                          className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#111827] border border-blue-500/40 focus:border-blue-500 focus:outline-none text-sm text-white text-left font-mono-num"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={generatingCode}
                        onClick={handleGenerateCode128}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-blue-300 text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${generatingCode ? 'animate-spin' : ''}`} />
                        <span>توليد Code 128</span>
                      </button>
                    </div>
                    {barcodeStatus && (
                      <div
                        className={`text-[11px] flex items-center gap-1.5 ${
                          barcodeStatus.ok ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {barcodeStatus.ok && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                        <span>{barcodeStatus.text}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-300 mb-1">اسم المنتج</label>
                  <input
                    ref={nameInputRef}
                    type="text"
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">التصنيف</label>
                  <input
                    type="text"
                    list="product-categories-list"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  />
                  <datalist id="product-categories-list">
                    {defaultCategories.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>
              </div>

              {(showColor || showSize) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {showColor && (
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">اللون</label>
                      <input
                        type="text"
                        value={form.color}
                        onChange={(e) => setForm({ ...form, color: e.target.value })}
                        placeholder="أبيض، أسود، أزرق..."
                        className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                      />
                    </div>
                  )}
                  {showSize && (
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">المقاس</label>
                      <input
                        type="text"
                        value={form.size}
                        onChange={(e) => setForm({ ...form, size: e.target.value })}
                        placeholder="S, M, L, XL, 42..."
                        className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">رمز الصنف / SKU (اختياري)</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={form.sku}
                    onChange={(e) => setForm({ ...form, sku: e.target.value })}
                    placeholder="SKU-101"
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num text-left outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">وصف إضافي / للملصق (اختياري)</label>
                  <input
                    type="text"
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  />
                </div>
              </div>

              <div className={`grid grid-cols-1 ${isRestaurant ? 'sm:grid-cols-4' : 'sm:grid-cols-3'} gap-3`}>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">سعر الشراء</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={form.purchase_price}
                    onChange={(e) => setForm({ ...form, purchase_price: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">سعر البيع</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    required
                    value={form.sale_price}
                    onChange={(e) => setForm({ ...form, sale_price: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                  />
                </div>
                {isRestaurant && (
                  <div>
                    <label className="block text-xs text-amber-300 mb-1 font-medium">
                      وقت تحضير الوجبة (بالدقائق)
                    </label>
                    <input
                      type="number"
                      step={1}
                      min={1}
                      max={1440}
                      value={form.prep_time_minutes}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          prep_time_minutes: e.target.value === '' ? '' : Number(e.target.value),
                        })
                      }
                      placeholder="مثال: 15"
                      className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-amber-500/50 focus:border-amber-400 text-sm text-white font-mono-num outline-none"
                    />
                  </div>
                )}
                <div className="bg-[#0B1120] border border-slate-800 rounded-lg px-3 py-2 flex flex-col justify-center">
                  <span className="text-[11px] text-slate-400">الربح المحسوب للوحدة</span>
                  <span className={`text-sm font-bold font-mono-num ${liveProfit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {liveProfit.toFixed(2)} {currency} ({liveMargin}%)
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">الكمية الحالية</label>
                  <input
                    type="number"
                    step="any"
                    value={form.stock_qty}
                    onChange={(e) => setForm({ ...form, stock_qty: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">الحد الأدنى للتنبيه</label>
                  <input
                    type="number"
                    step="any"
                    value={form.min_stock}
                    onChange={(e) => setForm({ ...form, min_stock: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">تاريخ الصلاحية</label>
                  <input
                    type="date"
                    value={form.expiry_date}
                    onChange={(e) => setForm({ ...form, expiry_date: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">المورد</label>
                  <select
                    value={form.supplier_id}
                    onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  >
                    <option value="">بدون مورد</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Optional Product Image Upload & Live Preview */}
              <div className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  {!removeExistingImage && (pendingImageDataUrl || form.image_url) ? (
                    <img
                      src={pendingImageDataUrl || form.image_url}
                      alt={form.name || 'معاينة صورة المنتج'}
                      className="w-16 h-16 rounded-xl object-cover border border-slate-700 shrink-0 bg-slate-900"
                    />
                  ) : (
                    <div className="w-16 h-16 rounded-xl bg-slate-900 border border-dashed border-slate-700 flex items-center justify-center text-slate-500 shrink-0">
                      <ImageIcon className="w-6 h-6" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">صورة المنتج (اختيارية)</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {pendingImageDataUrl
                        ? 'تم اختيار الصورة — معاينة قبل الحفظ النهائي.'
                        : !removeExistingImage && form.image_url
                          ? 'الصورة محفوظة على السيرفر وتظهر في مربعات الكاشير.'
                          : 'يمكن ترك المنتج بدون صورة وسيظهر بالتصميم العادي.'}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept={ALLOWED_UPLOAD_ACCEPT}
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setError(null);
                      try {
                        const dataUrl = await readImageFileAsDataUrl(file);
                        setPendingImageDataUrl(dataUrl);
                        setRemoveExistingImage(false);
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'تعذر قراءة الصورة.');
                      }
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{!removeExistingImage && (pendingImageDataUrl || form.image_url) ? 'تغيير الصورة' : 'رفع صورة'}</span>
                  </button>
                  {!removeExistingImage && (pendingImageDataUrl || form.image_url) && (
                    <button
                      type="button"
                      onClick={() => {
                        setPendingImageDataUrl(null);
                        setRemoveExistingImage(true);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>إزالة</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-700 text-slate-300 text-sm cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ المنتج'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
