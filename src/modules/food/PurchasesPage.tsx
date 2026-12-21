import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { Product, Purchase, Supplier } from '../../core/types';

interface PurchasesPageProps {
  products: Product[];
  suppliers: Supplier[];
  currency: string;
  onRefreshAll: () => Promise<void>;
}

export const PurchasesPage: React.FC<PurchasesPageProps> = ({
  products,
  suppliers,
  currency,
  onRefreshAll,
}) => {
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [supplierId, setSupplierId] = useState<string>('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [paidAmount, setPaidAmount] = useState<number>(0);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Array<{ productId: number; quantity: number; unitCost: number }>>([]);
  const [selectedProdId, setSelectedProdId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPurchases = async () => {
    const data = await apiRequest<Purchase[]>('/api/store/purchases');
    setPurchases(data);
  };

  useEffect(() => {
    loadPurchases();
  }, []);

  const addLine = () => {
    const prod = products.find((p) => p.id === Number(selectedProdId));
    if (!prod) return;
    setLines((prev) => [
      ...prev,
      { productId: prod.id, quantity: 1, unitCost: prod.purchase_price },
    ]);
    setSelectedProdId('');
  };

  const totalAmount = lines.reduce((sum, l) => sum + l.quantity * l.unitCost, 0);
  const remainingAmount = Math.max(0, totalAmount - paidAmount);

  const handleSavePurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (lines.length === 0) {
      setError('يرجى إضافة منتج واحد على الأقل.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest('/api/store/purchases', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: supplierId ? Number(supplierId) : null,
          invoiceNumber,
          paidAmount,
          notes,
          items: lines,
        }),
      });
      setLines([]);
      setInvoiceNumber('');
      setPaidAmount(0);
      setNotes('');
      await Promise.all([loadPurchases(), onRefreshAll()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ فاتورة الشراء.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <section className="lg:col-span-5 bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
        <h2 className="font-bold text-white text-base">تسجيل فاتورة مشتريات جديدة</h2>
        {error && (
          <div className="p-3 rounded-lg bg-red-950/60 border border-red-800 text-red-300 text-xs">{error}</div>
        )}

        <form onSubmit={handleSavePurchase} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">المورد</label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              >
                <option value="">مورد نقدي / بدون</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">رقم فاتورة المورد (اختياري)</label>
              <input
                type="text"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                placeholder="تلقائي"
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
              />
            </div>
          </div>

          <div className="flex gap-2">
            <select
              value={selectedProdId}
              onChange={(e) => setSelectedProdId(e.target.value)}
              className="flex-1 px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            >
              <option value="">اختر منتجاً لإضافته...</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} (المخزون: {p.stock_qty})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={addLine}
              className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-blue-300 text-xs font-semibold cursor-pointer flex items-center gap-1"
            >
              <Plus className="w-4 h-4" />
              <span>إضافة</span>
            </button>
          </div>

          {lines.length > 0 && (
            <div className="space-y-2 max-h-56 overflow-y-auto scroll-clean">
              {lines.map((line, idx) => {
                const prod = products.find((p) => p.id === line.productId);
                return (
                  <div
                    key={`${line.productId}-${idx}`}
                    className="p-2.5 rounded-lg bg-[#0B1120] border border-slate-800 grid grid-cols-12 gap-2 items-center text-xs"
                  >
                    <div className="col-span-5 font-medium text-white truncate">{prod?.name}</div>
                    <div className="col-span-3">
                      <input
                        type="number"
                        min={0.1}
                        step="any"
                        value={line.quantity}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) } : x))
                          )
                        }
                        className="w-full px-2 py-1 rounded bg-[#111827] border border-slate-700 text-white font-mono-num"
                        title="الكمية"
                      />
                    </div>
                    <div className="col-span-3">
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={line.unitCost}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, unitCost: Number(e.target.value) } : x))
                          )
                        }
                        className="w-full px-2 py-1 rounded bg-[#111827] border border-slate-700 text-white font-mono-num"
                        title="سعر شراء الوحدة"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                      className="col-span-1 text-red-400 hover:text-red-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-3 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-400">إجمالي الفاتورة:</span>
              <span className="font-bold text-white font-mono-num">
                {totalAmount.toFixed(2)} {currency}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-400">المبلغ المدفوع:</span>
              <input
                type="number"
                min={0}
                step="0.01"
                value={paidAmount}
                onChange={(e) => setPaidAmount(Number(e.target.value))}
                className="w-28 px-2 py-1 rounded bg-[#111827] border border-slate-700 text-white text-left font-mono-num"
              />
            </div>
            <div className="flex justify-between pt-1 border-t border-slate-800">
              <span className="text-slate-400">المتبقي (يضاف لدين المورد):</span>
              <span className="font-bold text-amber-400 font-mono-num">
                {remainingAmount.toFixed(2)} {currency}
              </span>
            </div>
          </div>

          <input
            type="text"
            placeholder="ملاحظات اختيارية..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white outline-none"
          />

          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
          >
            {saving ? 'جاري الحفظ وتحديث المخزون...' : 'حفظ الفاتورة وزيادة المخزون'}
          </button>
        </form>
      </section>

      <section className="lg:col-span-7 bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 font-bold text-white text-sm">سجل فواتير المشتريات</div>
        {purchases.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">لم يتم تسجيل فواتير مشتريات بعد.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">رقم الفاتورة</th>
                  <th className="py-3 px-4">المورد</th>
                  <th className="py-3 px-4">الإجمالي</th>
                  <th className="py-3 px-4">المدفوع</th>
                  <th className="py-3 px-4">المتبقي</th>
                  <th className="py-3 px-4">التاريخ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {purchases.map((pu) => (
                  <tr key={pu.id} className="hover:bg-slate-800/30">
                    <td className="py-3 px-4 font-mono-num font-semibold text-white">{pu.invoice_number}</td>
                    <td className="py-3 px-4 text-slate-300">{pu.supplier_name || 'نقدي'}</td>
                    <td className="py-3 px-4 font-mono-num text-white">{pu.total_amount.toFixed(2)}</td>
                    <td className="py-3 px-4 font-mono-num text-emerald-400">{pu.paid_amount.toFixed(2)}</td>
                    <td className="py-3 px-4 font-mono-num text-amber-400">{pu.remaining_amount.toFixed(2)}</td>
                    <td className="py-3 px-4 font-mono-num text-slate-400">{pu.created_at.slice(0, 16)}</td>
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
