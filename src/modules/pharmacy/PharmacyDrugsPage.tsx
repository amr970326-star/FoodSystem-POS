import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, CheckCircle2, Edit3, Layers, Plus, Printer, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { apiRequest } from '../../core/api';
import { printLabelsHtmlSafely } from '../../core/BarcodeStudioSection';
import { buildBarcodeLabelsDocumentHtml } from '../../core/code128';
import type {
  BarcodeLabelTemplate,
  PharmacyBatch,
  PharmacyDrug,
  StoreSettings,
  Supplier,
} from '../../core/types';
import { useBarcodeScanner } from '../../core/useBarcodeScanner';

interface PharmacyDrugsPageProps {
  drugs: PharmacyDrug[];
  suppliers: Supplier[];
  currency: string;
  settings: StoreSettings | null;
  onRefresh: () => Promise<void>;
}

const DOSAGE_FORMS = ['أقراص', 'كبسولات', 'شراب', 'حقن', 'كريم', 'مرهم', 'قطرة', 'بخاخ', 'تحاميل', 'أخرى'];

const EMPTY_DRUG_FORM = {
  id: undefined as number | undefined,
  name: '',
  barcodesText: '',
  sku: '',
  description: '',
  manufacturer: '',
  active_ingredient: '',
  concentration: '',
  dosage_form: 'أقراص',
  shelf_location: '',
  purchase_price: 0,
  sale_price: 0,
  min_stock: 5,
  supplier_id: '' as string | number,
  initial_batch_number: '',
  initial_expiry_date: '',
  initial_quantity: 0,
};

export const PharmacyDrugsPage: React.FC<PharmacyDrugsPageProps> = ({
  drugs,
  suppliers,
  currency,
  settings,
  onRefresh,
}) => {
  const [search, setSearch] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState(EMPTY_DRUG_FORM);
  const [saving, setSaving] = useState(false);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [barcodeStatus, setBarcodeStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const [batchDrug, setBatchDrug] = useState<PharmacyDrug | null>(null);
  const [batchForm, setBatchForm] = useState({
    batchId: undefined as number | undefined,
    batch_number: '',
    expiry_date: '',
    quantity: 0,
    purchase_price: 0,
    sale_price: 0,
  });
  const [batchError, setBatchError] = useState<string | null>(null);
  const [savingBatch, setSavingBatch] = useState(false);

  const barcodeInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const autoBarcodeEnabled = (settings?.auto_barcode_enabled ?? 1) === 1;

  const checkBarcodeDuplicates = useCallback(
    (rawCodesText: string, editingId?: number): string | null => {
      const codes = rawCodesText
        .split(/[,،\n]+/)
        .map((b) => b.trim())
        .filter(Boolean);
      for (const code of codes) {
        const conflict = drugs.find(
          (d) =>
            d.id !== editingId &&
            (d.primary_barcode === code || d.barcodes.some((b) => b === code))
        );
        if (conflict) {
          return `الباركود (${code}) مسجل مسبقاً للدواء: ${conflict.name}`;
        }
      }
      return null;
    },
    [drugs]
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
    if (showModal && !form.id) {
      const timer = setTimeout(() => barcodeInputRef.current?.focus(), 40);
      return () => clearTimeout(timer);
    }
  }, [showModal, form.id]);

  useBarcodeScanner({
    enabled: showModal,
    onScan: handleBarcodeRead,
    primaryInputRef: barcodeInputRef,
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return drugs;
    return drugs.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.active_ingredient.toLowerCase().includes(q) ||
        d.manufacturer.toLowerCase().includes(q) ||
        d.shelf_location.toLowerCase().includes(q) ||
        (d.sku || '').toLowerCase().includes(q) ||
        d.primary_barcode.toLowerCase().includes(q) ||
        d.barcodes.some((b) => b.toLowerCase().includes(q))
    );
  }, [drugs, search]);

  const openAdd = () => {
    setForm(EMPTY_DRUG_FORM);
    setError(null);
    setBarcodeStatus(null);
    setShowModal(true);
  };

  const openEdit = (d: PharmacyDrug) => {
    setForm({
      id: d.id,
      name: d.name,
      barcodesText: d.barcodes.join(', '),
      sku: d.sku || '',
      description: d.description || '',
      manufacturer: d.manufacturer,
      active_ingredient: d.active_ingredient,
      concentration: d.concentration,
      dosage_form: d.dosage_form || 'أقراص',
      shelf_location: d.shelf_location,
      purchase_price: d.purchase_price,
      sale_price: d.sale_price,
      min_stock: d.min_stock,
      supplier_id: d.supplier_id || '',
      initial_batch_number: '',
      initial_expiry_date: '',
      initial_quantity: 0,
    });
    setError(null);
    setBarcodeStatus(null);
    setShowModal(true);
  };

  const openBatchesModal = (d: PharmacyDrug) => {
    setBatchDrug(d);
    setBatchForm({
      batchId: undefined,
      batch_number: '',
      expiry_date: '',
      quantity: 0,
      purchase_price: d.purchase_price,
      sale_price: d.sale_price,
    });
    setBatchError(null);
  };

  const handleGenerateCode128 = async () => {
    setError(null);
    setGeneratingCode(true);
    try {
      const res = await apiRequest<{ barcode: string }>('/api/pharmacy/barcodes/generate', {
        method: 'POST',
        body: JSON.stringify({ prefix: settings?.barcode_prefix || undefined }),
      });
      setForm((prev) => ({
        ...prev,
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

  const handlePrintDrugLabel = async (d: PharmacyDrug) => {
    const code = d.primary_barcode || d.barcodes[0];
    if (!code) {
      setNotice('هذا الدواء لا يحتوي على باركود مسجل للطباعة.');
      return;
    }
    try {
      const templates = await apiRequest<BarcodeLabelTemplate[]>('/api/pharmacy/barcode-templates');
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
          shopName: settings?.shop_name || 'Pharmacy System',
          productName: d.name,
          price: d.sale_price,
          currency,
          barcode: code,
          extraInfo: d.description || d.concentration || '',
        },
        1
      );
      const res = await printLabelsHtmlSafely(html, settings, '/api/pharmacy');
      if (res.ok) {
        setNotice(`تمت طباعة ملصق الباركود للدواء "${d.name}" (${code}).`);
      } else {
        setNotice(`تعذر طباعة الملصق: ${res.error || 'تحقق من الطابعة'}`);
      }
    } catch {
      setNotice('تعذر تجهيز قالب طباعة الملصق.');
    }
  };

  const handleSaveDrug = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const conflictMsg = checkBarcodeDuplicates(form.barcodesText, form.id);
    if (conflictMsg) {
      setError(conflictMsg);
      setBarcodeStatus({ ok: false, text: conflictMsg });
      barcodeInputRef.current?.focus();
      return;
    }

    const barcodes = form.barcodesText
      .split(/[,،\n]+/)
      .map((b) => b.trim())
      .filter(Boolean);
    if (barcodes.length === 0 && !autoBarcodeEnabled) {
      setError('جميع الأدوية تتطلب مسح باركود واحد أو تفعيل التوليد التلقائي من الإعدادات.');
      barcodeInputRef.current?.focus();
      return;
    }

    if (!form.id) {
      if (!form.initial_batch_number.trim() || !form.initial_expiry_date.trim()) {
        setError('يرجى إدخال رقم التشغيلة وتاريخ الصلاحية للتشغيلة الأولى.');
        return;
      }
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name: form.name,
        barcodes,
        auto_generate_barcode: barcodes.length === 0 && autoBarcodeEnabled,
        sku: form.sku,
        description: form.description,
        manufacturer: form.manufacturer,
        active_ingredient: form.active_ingredient,
        concentration: form.concentration,
        dosage_form: form.dosage_form,
        shelf_location: form.shelf_location,
        purchase_price: Number(form.purchase_price),
        sale_price: Number(form.sale_price),
        min_stock: Number(form.min_stock),
        supplier_id: form.supplier_id ? Number(form.supplier_id) : null,
      };

      if (!form.id) {
        payload.initial_batch = {
          batch_number: form.initial_batch_number.trim(),
          expiry_date: form.initial_expiry_date.trim(),
          quantity: Number(form.initial_quantity || 0),
        };
        await apiRequest('/api/pharmacy/drugs', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest(`/api/pharmacy/drugs/${form.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      }
      setShowModal(false);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ بيانات الدواء.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batchDrug) return;
    setBatchError(null);
    setSavingBatch(true);
    try {
      await apiRequest(`/api/pharmacy/drugs/${batchDrug.id}/batches`, {
        method: 'POST',
        body: JSON.stringify(batchForm),
      });
      await onRefresh();
      setBatchForm({
        batchId: undefined,
        batch_number: '',
        expiry_date: '',
        quantity: 0,
        purchase_price: batchDrug.purchase_price,
        sale_price: batchDrug.sale_price,
      });
      const latestDrugs = await apiRequest<PharmacyDrug[]>('/api/pharmacy/drugs');
      const updatedDrug = latestDrugs.find((x) => x.id === batchDrug.id);
      if (updatedDrug) setBatchDrug(updatedDrug);
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : 'تعذر حفظ التشغيلة.');
    } finally {
      setSavingBatch(false);
    }
  };

  const handleDeleteDrug = async (d: PharmacyDrug) => {
    await apiRequest(`/api/pharmacy/drugs/${d.id}`, { method: 'DELETE' });
    await onRefresh();
  };

  const editBatchRow = (b: PharmacyBatch) => {
    setBatchForm({
      batchId: b.id,
      batch_number: b.batch_number,
      expiry_date: b.expiry_date,
      quantity: b.quantity,
      purchase_price: b.purchase_price,
      sale_price: b.sale_price,
    });
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div className="p-3 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-300 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="relative flex-1 min-w-[260px] max-w-md">
          <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="بحث باسم الدواء، المادة الفعالة، الشركة، SKU، أو الباركود..."
            className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
          />
        </div>

        <button
          type="button"
          onClick={openAdd}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة دواء جديد</span>
        </button>
      </div>

      <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-400">
            لا توجد أدوية مسجلة حالياً. أضف الأدوية بالباركود مع تحديد رقم التشغيلة وتاريخ الصلاحية.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4 font-semibold">الدواء والمادة الفعالة</th>
                  <th className="py-3 px-4 font-semibold">الباركود</th>
                  <th className="py-3 px-4 font-semibold">الشكل / التركيز / الموقع</th>
                  <th className="py-3 px-4 font-semibold">الشراء / البيع</th>
                  <th className="py-3 px-4 font-semibold">الرصيد الصالح (FEFO)</th>
                  <th className="py-3 px-4 font-semibold">أقرب صلاحية وتشغيلة</th>
                  <th className="py-3 px-4 font-semibold">التشغيلات والإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filtered.map((d) => {
                  const low = d.valid_stock_qty <= d.min_stock;
                  return (
                    <tr key={d.id} className="hover:bg-slate-800/40">
                      <td className="py-3 px-4">
                        <div className="font-semibold text-white">{d.name}</div>
                        <div className="text-xs text-slate-400">
                          {d.active_ingredient || '—'} · {d.manufacturer || '—'}
                          {d.sku ? ` · ${d.sku}` : ''}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs font-mono-num text-blue-300">
                        {d.barcodes.join(' · ')}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-300">
                        <div>
                          {d.dosage_form} {d.concentration ? `· ${d.concentration}` : ''}
                        </div>
                        <div className="text-slate-500">الموقع: {d.shelf_location || '—'}</div>
                      </td>
                      <td className="py-3 px-4 font-mono-num text-xs">
                        <div className="text-slate-400">
                          شراء: {d.purchase_price.toFixed(2)} {currency}
                        </div>
                        <div className="text-emerald-400 font-bold">
                          بيع: {d.sale_price.toFixed(2)} {currency}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono-num text-xs">
                        <div className={low ? 'text-red-400 font-bold' : 'text-emerald-400 font-bold'}>
                          صالح: {d.valid_stock_qty} (الحد: {d.min_stock})
                        </div>
                        {d.expired_stock_qty > 0 && (
                          <div className="text-red-400">منتهي: {d.expired_stock_qty}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-mono-num text-slate-300">
                        <div>{d.nearest_expiry_date || '—'}</div>
                        <div className="text-slate-500">
                          تشغيلة: {d.nearest_batch_number || '—'} ({d.batches.length} تشغيلات)
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openBatchesModal(d)}
                            className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-blue-300 text-xs flex items-center gap-1 cursor-pointer"
                            title="إدارة التشغيلات"
                          >
                            <Layers className="w-3.5 h-3.5" />
                            <span>التشغيلات</span>
                          </button>
                          {(d.primary_barcode || d.barcodes.length > 0) && (
                            <button
                              type="button"
                              onClick={() => handlePrintDrugLabel(d)}
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-emerald-300 cursor-pointer"
                              title="طباعة ملصق باركود Code 128"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openEdit(d)}
                            className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
                            title="تعديل"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteDrug(d)}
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

      {/* Add / Edit Drug Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl bg-[#111827] border border-slate-700 rounded-2xl p-6 max-h-[92vh] overflow-y-auto scroll-clean">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-white">{form.id ? 'تعديل بيانات الدواء' : 'إضافة دواء جديد'}</h3>
              <button type="button" onClick={() => setShowModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveDrug} className="space-y-4">
              {error && (
                <div className="p-3 rounded-lg bg-red-950/60 border border-red-800 text-red-300 text-xs">{error}</div>
              )}

              <div className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 space-y-1.5">
                <label className="block text-xs text-slate-300 font-medium">
                  {autoBarcodeEnabled
                    ? 'باركود الدواء (امسح بـ USB أو ولّد Code 128 أو اتركه فارغاً للتوليد التلقائي)'
                    : 'باركود الدواء (امسح بـ USB مباشرة — إجباري لجميع الأدوية)'}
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
                      className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 focus:outline-none text-sm text-white text-left font-mono-num"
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
                  <div className={`text-[11px] flex items-center gap-1.5 ${barcodeStatus.ok ? 'text-emerald-400' : 'text-red-400'}`}>
                    {barcodeStatus.ok && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                    <span>{barcodeStatus.text}</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">اسم الدواء</label>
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
                  <label className="block text-xs text-slate-300 mb-1">الشركة المصنعة</label>
                  <input
                    type="text"
                    value={form.manufacturer}
                    onChange={(e) => setForm({ ...form, manufacturer: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-300 mb-1">المادة الفعالة</label>
                  <input
                    type="text"
                    value={form.active_ingredient}
                    onChange={(e) => setForm({ ...form, active_ingredient: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">التركيز</label>
                  <input
                    type="text"
                    placeholder="مثال: 500mg"
                    value={form.concentration}
                    onChange={(e) => setForm({ ...form, concentration: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">الشكل الدوائي</label>
                  <select
                    value={form.dosage_form}
                    onChange={(e) => setForm({ ...form, dosage_form: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
                  >
                    {DOSAGE_FORMS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-300 mb-1">رمز الدواء / SKU (اختياري)</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={form.sku}
                    onChange={(e) => setForm({ ...form, sku: e.target.value })}
                    placeholder="DRUG-101"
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

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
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
                <div>
                  <label className="block text-xs text-slate-300 mb-1">الحد الأدنى للمخزون</label>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    value={form.min_stock}
                    onChange={(e) => setForm({ ...form, min_stock: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-300 mb-1">الموقع بالصيدلية</label>
                  <input
                    type="text"
                    placeholder="مثال: رف A3"
                    value={form.shelf_location}
                    onChange={(e) => setForm({ ...form, shelf_location: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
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

              {!form.id && (
                <div className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 space-y-2">
                  <div className="text-xs font-semibold text-emerald-400">
                    التشغيلة الأولى (Batch) والرصيد الافتتاحي
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">رقم التشغيلة</label>
                      <input
                        type="text"
                        required
                        placeholder="مثال: B-2026-01"
                        value={form.initial_batch_number}
                        onChange={(e) => setForm({ ...form, initial_batch_number: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">تاريخ الصلاحية</label>
                      <input
                        type="date"
                        required
                        value={form.initial_expiry_date}
                        onChange={(e) => setForm({ ...form, initial_expiry_date: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-300 mb-1">الكمية المتوفرة</label>
                      <input
                        type="number"
                        step="any"
                        min={0}
                        required
                        value={form.initial_quantity}
                        onChange={(e) => setForm({ ...form, initial_quantity: Number(e.target.value) })}
                        className="w-full px-3 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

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
                  {saving ? 'جاري الحفظ...' : 'حفظ الدواء'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Multi-Batch Manager Modal */}
      {batchDrug && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-3xl bg-[#111827] border border-slate-700 rounded-2xl p-6 max-h-[92vh] overflow-y-auto scroll-clean space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-white">تشغيلات الدواء: {batchDrug.name}</h3>
                <p className="text-xs text-slate-400">
                  الصرف في الكاشير يتبع نظام الأقرب انتهاءً أولاً (FEFO) مع منع بيع التشغيلات المنتهية.
                </p>
              </div>
              <button type="button" onClick={() => setBatchDrug(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-xl border border-slate-800 overflow-hidden">
              <table className="w-full text-xs text-right">
                <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">رقم التشغيلة</th>
                    <th className="py-2.5 px-3">تاريخ الصلاحية</th>
                    <th className="py-2.5 px-3">الكمية</th>
                    <th className="py-2.5 px-3">الحالة</th>
                    <th className="py-2.5 px-3">تعديل</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {batchDrug.batches.map((b) => (
                    <tr key={b.id} className="bg-[#0B1120]">
                      <td className="py-2.5 px-3 font-mono-num font-bold text-white">{b.batch_number}</td>
                      <td className="py-2.5 px-3 font-mono-num text-slate-300">{b.expiry_date}</td>
                      <td className="py-2.5 px-3 font-mono-num font-bold text-emerald-400">{b.quantity}</td>
                      <td className="py-2.5 px-3">
                        {b.is_expired ? (
                          <span className="text-red-400 font-semibold">منتهية الصلاحية (موقوفة عن البيع)</span>
                        ) : (b.days_to_expiry ?? 999) <= 60 ? (
                          <span className="text-amber-400">قريبة الانتهاء ({b.days_to_expiry} يوم)</span>
                        ) : (
                          <span className="text-emerald-400">صالحة للصرف</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => editBatchRow(b)}
                          className="text-blue-400 hover:text-blue-300 cursor-pointer"
                        >
                          تعديل الكمية / الصلاحية
                        </button>
                      </td>
                    </tr>
                  ))}
                  {batchDrug.batches.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-500">
                        لا توجد تشغيلات مسجلة لهذا الدواء بعد.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <form onSubmit={handleSaveBatch} className="p-4 rounded-xl bg-[#0B1120] border border-slate-800 space-y-3">
              <div className="text-xs font-bold text-white">
                {batchForm.batchId ? 'تعديل التشغيلة المحددة' : 'إضافة تشغيلة جديدة للدواء'}
              </div>
              {batchError && (
                <div className="p-2.5 rounded bg-red-950/60 border border-red-800 text-red-300 text-xs">{batchError}</div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">رقم التشغيلة</label>
                  <input
                    type="text"
                    required
                    value={batchForm.batch_number}
                    onChange={(e) => setBatchForm({ ...batchForm, batch_number: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">تاريخ الصلاحية</label>
                  <input
                    type="date"
                    required
                    value={batchForm.expiry_date}
                    onChange={(e) => setBatchForm({ ...batchForm, expiry_date: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">الكمية</label>
                  <input
                    type="number"
                    step="any"
                    min={0}
                    required
                    value={batchForm.quantity}
                    onChange={(e) => setBatchForm({ ...batchForm, quantity: Number(e.target.value) })}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">سعر الشراء</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={batchForm.purchase_price}
                    onChange={(e) => setBatchForm({ ...batchForm, purchase_price: Number(e.target.value) })}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">سعر البيع</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={batchForm.sale_price}
                    onChange={(e) => setBatchForm({ ...batchForm, sale_price: Number(e.target.value) })}
                    className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white font-mono-num"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                {batchForm.batchId && (
                  <button
                    type="button"
                    onClick={() =>
                      setBatchForm({
                        batchId: undefined,
                        batch_number: '',
                        expiry_date: '',
                        quantity: 0,
                        purchase_price: batchDrug.purchase_price,
                        sale_price: batchDrug.sale_price,
                      })
                    }
                    className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 cursor-pointer"
                  >
                    إلغاء التعديل
                  </button>
                )}
                <button
                  type="submit"
                  disabled={savingBatch}
                  className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                >
                  {savingBatch ? 'جاري الحفظ...' : batchForm.batchId ? 'تحديث التشغيلة' : 'إضافة التشغيلة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
