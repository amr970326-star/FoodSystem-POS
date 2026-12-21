import React, { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { apiRequest } from '../../core/api';
import { resolveBarcodeCandidates, useBarcodeScanner } from '../../core/useBarcodeScanner';
import type { PharmacyDrug, PharmacyPurchase, Supplier } from '../../core/types';

interface PharmacyPurchasesPageProps {
  drugs: PharmacyDrug[];
  suppliers: Supplier[];
  currency: string;
  onRefreshAll: () => Promise<void>;
}

interface PurchaseDraftRow {
  drugId: number;
  batchNumber: string;
  expiryDate: string;
  quantity: number;
  unitCost: number;
  salePrice: number;
}

export const PharmacyPurchasesPage: React.FC<PharmacyPurchasesPageProps> = ({
  drugs,
  suppliers,
  currency,
  onRefreshAll,
}) => {
  const [purchases, setPurchases] = useState<PharmacyPurchase[]>([]);
  const [supplierId, setSupplierId] = useState<number | ''>('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [paidAmount, setPaidAmount] = useState<number>(0);
  const [notes, setNotes] = useState('');

  const [selectedDrugId, setSelectedDrugId] = useState<number | ''>('');
  const [batchNumber, setBatchNumber] = useState('');
  const [expiryDate, setExpiryDate] = useState('');
  const [rowQty, setRowQty] = useState<number>(1);
  const [rowCost, setRowCost] = useState<number>(0);
  const [rowSalePrice, setRowSalePrice] = useState<number>(0);

  const [rows, setRows] = useState<PurchaseDraftRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPurchases = async () => {
    try {
      const data = await apiRequest<PharmacyPurchase[]>('/api/pharmacy/purchases');
      setPurchases(data);
    } catch {
      setPurchases([]);
    }
  };

  useEffect(() => {
    loadPurchases();
  }, []);

  const handleSelectDrug = (drugId: number) => {
    setSelectedDrugId(drugId);
    const drug = drugs.find((d) => d.id === drugId);
    if (drug) {
      setRowCost(drug.purchase_price);
      setRowSalePrice(drug.sale_price);
      setBatchNumber(`B-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}`);
    }
  };

  useBarcodeScanner({
    enabled: drugs.length > 0,
    onScan: (raw) => {
      const candidates = resolveBarcodeCandidates(raw);
      const found = drugs.find((d) =>
        candidates.some(
          (c) =>
            d.primary_barcode === c ||
            (Array.isArray(d.barcodes) && d.barcodes.includes(c))
        )
      );
      if (found) {
        handleSelectDrug(found.id);
        setNotice(`تم اختيار الدواء: ${found.name}`);
      } else {
        setError(`الباركود غير مسجل في قائمة الأدوية: ${raw}`);
      }
    },
  });

  const handleAddRow = () => {
    setError(null);
    if (!selectedDrugId) {
      setError('اختر الدواء أولاً.');
      return;
    }
    if (!batchNumber.trim()) {
      setError('رقم التشغيلة مطلوب لكل صنف دوائي.');
      return;
    }
    if (!expiryDate) {
      setError('تاريخ الصلاحية مطلوب لكل تشغيلة.');
      return;
    }
    if (rowQty <= 0) {
      setError('الكمية يجب أن تكون أكبر من صفر.');
      return;
    }
    setRows((prev) => [
      ...prev,
      {
        drugId: Number(selectedDrugId),
        batchNumber: batchNumber.trim(),
        expiryDate,
        quantity: Number(rowQty),
        unitCost: Number(rowCost) || 0,
        salePrice: Number(rowSalePrice) || 0,
      },
    ]);
    setSelectedDrugId('');
    setBatchNumber('');
    setExpiryDate('');
    setRowQty(1);
    setRowCost(0);
    setRowSalePrice(0);
  };

  const totalAmount = rows.reduce((s, r) => s + r.quantity * r.unitCost, 0);

  const handleSubmitPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (rows.length === 0) {
      setError('أضف دواءً واحداً على الأقل في فاتورة الشراء.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/api/pharmacy/purchases', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: supplierId === '' ? null : Number(supplierId),
          invoiceNumber: invoiceNumber.trim() || undefined,
          paidAmount: Number(paidAmount) || 0,
          notes,
          items: rows,
        }),
      });
      setRows([]);
      setInvoiceNumber('');
      setPaidAmount(0);
      setNotes('');
      setNotice('تم تسجيل فاتورة المشتريات وإضافة التشغيلات إلى المخزون بنجاح.');
      await Promise.all([loadPurchases(), onRefreshAll()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل فاتورة المشتريات.');
    } finally {
      setSaving(false);
    }
  };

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

      {/* New Purchase Form */}
      <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold text-white text-base">تسجيل فاتورة مشتريات دوائية جديدة (تحديث التشغيلات والصلاحية)</h2>
          <span className="text-xs text-slate-400">يمكنك مسح باركود الدواء مباشرة لاختياره</span>
        </div>

        <form onSubmit={handleSubmitPurchase} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">المورد / الشركة الموزعة</label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : '')}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              >
                <option value="">بدون مورد محدد (نقدي)</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">رقم فاتورة المورد</label>
              <input
                type="text"
                placeholder="تلقائي عند الترك فارغاً"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">المبلغ المدفوع</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={paidAmount}
                onChange={(e) => setPaidAmount(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">ملاحظات</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              />
            </div>
          </div>

          {/* Add Batch Item Row */}
          <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-3 grid grid-cols-1 md:grid-cols-7 gap-2.5 items-end">
            <div className="md:col-span-2">
              <label className="block text-[11px] text-slate-400 mb-1">الدواء</label>
              <select
                value={selectedDrugId}
                onChange={(e) => handleSelectDrug(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white outline-none"
              >
                <option value="">اختر دواء...</option>
                {drugs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.concentration || d.dosage_form || d.primary_barcode})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">رقم التشغيلة</label>
              <input
                type="text"
                value={batchNumber}
                onChange={(e) => setBatchNumber(e.target.value)}
                placeholder="BATCH-01"
                className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white font-mono-num outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">تاريخ الصلاحية</label>
              <input
                type="date"
                value={expiryDate}
                onChange={(e) => setExpiryDate(e.target.value)}
                className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white font-mono-num outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">الكمية</label>
              <input
                type="number"
                step="0.01"
                min={0.01}
                value={rowQty}
                onChange={(e) => setRowQty(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white font-mono-num outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">سعر الشراء / البيع</label>
              <div className="flex gap-1">
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  title="سعر الشراء"
                  value={rowCost}
                  onChange={(e) => setRowCost(Number(e.target.value))}
                  className="w-1/2 px-2 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-white font-mono-num outline-none"
                />
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  title="سعر البيع"
                  value={rowSalePrice}
                  onChange={(e) => setRowSalePrice(Number(e.target.value))}
                  className="w-1/2 px-2 py-2 rounded-lg bg-[#111827] border border-slate-700 focus:border-blue-500 text-xs text-emerald-300 font-mono-num outline-none"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={handleAddRow}
              className="flex items-center justify-center gap-1 py-2 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>إضافة</span>
            </button>
          </div>

          {/* Draft Rows Table */}
          {rows.length > 0 && (
            <div className="overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-xs text-right">
                <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">الدواء</th>
                    <th className="py-2.5 px-3">التشغيلة</th>
                    <th className="py-2.5 px-3">الصلاحية</th>
                    <th className="py-2.5 px-3">الكمية</th>
                    <th className="py-2.5 px-3">سعر الشراء</th>
                    <th className="py-2.5 px-3">سعر البيع</th>
                    <th className="py-2.5 px-3">الإجمالي</th>
                    <th className="py-2.5 px-3">حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {rows.map((r, idx) => {
                    const drug = drugs.find((d) => d.id === r.drugId);
                    return (
                      <tr key={`${r.drugId}-${r.batchNumber}-${idx}`} className="hover:bg-slate-800/40">
                        <td className="py-2 px-3 text-white font-medium">{drug?.name || r.drugId}</td>
                        <td className="py-2 px-3 font-mono-num text-blue-300">{r.batchNumber}</td>
                        <td className="py-2 px-3 font-mono-num text-amber-300">{r.expiryDate}</td>
                        <td className="py-2 px-3 font-mono-num text-white">{r.quantity}</td>
                        <td className="py-2 px-3 font-mono-num text-slate-300">
                          {r.unitCost.toFixed(2)} {currency}
                        </td>
                        <td className="py-2 px-3 font-mono-num text-emerald-400">
                          {r.salePrice.toFixed(2)} {currency}
                        </td>
                        <td className="py-2 px-3 font-mono-num font-bold text-white">
                          {(r.quantity * r.unitCost).toFixed(2)} {currency}
                        </td>
                        <td className="py-2 px-3">
                          <button
                            type="button"
                            onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                            className="p-1 text-red-400 hover:text-red-300 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-800">
            <div className="flex items-center gap-6 text-sm">
              <div>
                <span className="text-slate-400">إجمالي الفاتورة: </span>
                <span className="font-bold font-mono-num text-white">
                  {totalAmount.toFixed(2)} {currency}
                </span>
              </div>
              <div>
                <span className="text-slate-400">المتبقي للمورد: </span>
                <span className="font-bold font-mono-num text-amber-300">
                  {Math.max(0, totalAmount - paidAmount).toFixed(2)} {currency}
                </span>
              </div>
            </div>

            <button
              type="submit"
              disabled={saving || rows.length === 0}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 disabled:text-slate-400 text-white text-sm font-semibold cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'جاري الحفظ...' : 'اعتماد فاتورة الشراء وتوريد التشغيلات'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Purchase History */}
      <section className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 font-bold text-white text-sm">سجل فواتير المشتريات الدوائية</div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-3 px-4">رقم الفاتورة</th>
                <th className="py-3 px-4">المورد</th>
                <th className="py-3 px-4">الأصناف والتشغيلات</th>
                <th className="py-3 px-4">الإجمالي</th>
                <th className="py-3 px-4">المدفوع</th>
                <th className="py-3 px-4">المتبقي</th>
                <th className="py-3 px-4">التاريخ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {purchases.map((p) => (
                <tr key={p.id} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-mono-num font-bold text-white">{p.invoice_number}</td>
                  <td className="py-3 px-4 text-slate-300">{p.supplier_name || 'نقدي / مباشر'}</td>
                  <td className="py-3 px-4 text-slate-300">
                    {(p.items || []).map((it, idx) => (
                      <div key={idx} className="text-[11px]">
                        {it.drug_name} — <span className="font-mono-num text-blue-300">{it.batch_number}</span> ({it.expiry_date}) × {it.quantity}
                      </div>
                    ))}
                  </td>
                  <td className="py-3 px-4 font-mono-num font-bold text-white">
                    {p.total_amount.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-emerald-400">
                    {p.paid_amount.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-amber-300">
                    {p.remaining_amount.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-slate-400">{p.created_at.slice(0, 10)}</td>
                </tr>
              ))}
              {purchases.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 text-sm">
                    لا توجد فواتير مشتريات مسجلة بعد.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
