import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardCheck, History, Save } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { PharmacyDrug, PharmacyMovement } from '../../core/types';

interface PharmacyInventoryPageProps {
  drugs: PharmacyDrug[];
  currency: string;
  onRefreshAll: () => Promise<void>;
}

interface PharmacyStocktakeRow {
  id: number;
  notes: string;
  total_variance_qty: number;
  total_variance_value: number;
  created_at: string;
}

export const PharmacyInventoryPage: React.FC<PharmacyInventoryPageProps> = ({
  drugs,
  currency,
  onRefreshAll,
}) => {
  const [filterDrugId, setFilterDrugId] = useState<string>('');
  const [movements, setMovements] = useState<PharmacyMovement[]>([]);
  const [stocktakes, setStocktakes] = useState<PharmacyStocktakeRow[]>([]);
  const [actualCounts, setActualCounts] = useState<Record<number, string>>({});
  const [stocktakeNotes, setStocktakeNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const qs = filterDrugId ? `?drugId=${filterDrugId}` : '';
      const [movRes, stRes] = await Promise.all([
        apiRequest<PharmacyMovement[]>(`/api/pharmacy/inventory/movements${qs}`),
        apiRequest<PharmacyStocktakeRow[]>('/api/pharmacy/inventory/stocktakes'),
      ]);
      setMovements(movRes);
      setStocktakes(stRes);
    } catch {
      setMovements([]);
    }
  }, [filterDrugId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const allBatches = drugs.flatMap((d) =>
    d.batches.map((b) => ({
      ...b,
      drugName: d.name,
      concentration: d.concentration,
      shelfLocation: d.shelf_location,
    }))
  );

  const handleSaveStocktake = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const items = allBatches
      .filter((b) => actualCounts[b.id] !== undefined && actualCounts[b.id] !== '')
      .map((b) => ({
        batchId: b.id,
        actualQty: Number(actualCounts[b.id]),
      }))
      .filter((i) => Number.isFinite(i.actualQty) && i.actualQty >= 0);

    if (items.length === 0) {
      setError('أدخل الكمية الفعلية لتشغيلة واحدة على الأقل لتنفيذ الجرد.');
      return;
    }

    setSaving(true);
    try {
      await apiRequest('/api/pharmacy/inventory/stocktakes', {
        method: 'POST',
        body: JSON.stringify({ notes: stocktakeNotes, items }),
      });
      setActualCounts({});
      setStocktakeNotes('');
      setNotice('تم اعتماد الجرد الفعلي للتشغيلات وتحديث الأرصدة.');
      await Promise.all([loadData(), onRefreshAll()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر اعتماد الجرد.');
    } finally {
      setSaving(false);
    }
  };

  const movementLabel = (t: PharmacyMovement['movement_type']) => {
    switch (t) {
      case 'sale':
        return 'صرف / بيع';
      case 'purchase':
        return 'توريد شراء';
      case 'stocktake':
        return 'تسوية جرد';
      case 'cancellation':
        return 'إلغاء فاتورة';
      case 'batch_adjustment':
        return 'تعديل تشغيلة';
      case 'return':
        return 'مرتجع مبيعات';
      case 'damaged_return':
        return 'مرتجع تالف';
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
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">{error}</div>
      )}

      {/* Batch Stocktake */}
      <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="w-5 h-5 text-emerald-400" />
            <h2 className="font-bold text-white text-base">الجرد الفعلي للتشغيلات الدوائية</h2>
          </div>
          <span className="text-xs text-slate-400">
            أدخل الكمية الفعلية في الصيدلية للتشغيلات المراد تسويتها فقط
          </span>
        </div>

        <form onSubmit={handleSaveStocktake} className="space-y-4">
          <div className="overflow-x-auto max-h-80 border border-slate-800 rounded-xl">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800 sticky top-0">
                <tr>
                  <th className="py-2.5 px-3">الدواء</th>
                  <th className="py-2.5 px-3">التشغيلة</th>
                  <th className="py-2.5 px-3">الصلاحية</th>
                  <th className="py-2.5 px-3">الموقع</th>
                  <th className="py-2.5 px-3">الرصيد الدفتري</th>
                  <th className="py-2.5 px-3">الكمية الفعلية</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {allBatches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-800/40">
                    <td className="py-2 px-3 font-medium text-white">
                      {b.drugName} {b.concentration ? `(${b.concentration})` : ''}
                    </td>
                    <td className="py-2 px-3 font-mono-num text-blue-300">{b.batch_number}</td>
                    <td className={`py-2 px-3 font-mono-num ${b.is_expired ? 'text-red-400 font-bold' : 'text-slate-300'}`}>
                      {b.expiry_date}
                    </td>
                    <td className="py-2 px-3 text-slate-400">{b.shelfLocation || '—'}</td>
                    <td className="py-2 px-3 font-mono-num font-bold text-white">{b.quantity}</td>
                    <td className="py-2 px-3 w-36">
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        placeholder={String(b.quantity)}
                        value={actualCounts[b.id] ?? ''}
                        onChange={(e) => setActualCounts((prev) => ({ ...prev, [b.id]: e.target.value }))}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-xs text-white font-mono-num outline-none"
                      />
                    </td>
                  </tr>
                ))}
                {allBatches.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      لا توجد تشغيلات مسجلة للجرد حالياً.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="text"
              placeholder="ملاحظات الجرد (اختياري)..."
              value={stocktakeNotes}
              onChange={(e) => setStocktakeNotes(e.target.value)}
              className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            />
            <button
              type="submit"
              disabled={saving || allBatches.length === 0}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-700 disabled:text-slate-400 text-white text-sm font-semibold cursor-pointer"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? 'جاري الحفظ...' : 'اعتماد تسوية الجرد'}</span>
            </button>
          </div>
        </form>
      </section>

      {/* Drug Movement Log */}
      <section className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-blue-400" />
            <h3 className="font-bold text-white text-sm">سجل حركة الأدوية والتشغيلات</h3>
          </div>
          <select
            value={filterDrugId}
            onChange={(e) => setFilterDrugId(e.target.value)}
            className="px-3 py-1.5 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-xs text-white outline-none"
          >
            <option value="">كل الأدوية</option>
            {drugs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-xs text-right">
            <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-2.5 px-3">التاريخ</th>
                <th className="py-2.5 px-3">الدواء</th>
                <th className="py-2.5 px-3">التشغيلة / الصلاحية</th>
                <th className="py-2.5 px-3">العملية</th>
                <th className="py-2.5 px-3">التغير</th>
                <th className="py-2.5 px-3">قبل ← بعد</th>
                <th className="py-2.5 px-3">الموظف / المرجع</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {movements.map((m) => (
                <tr key={m.id} className="hover:bg-slate-800/40">
                  <td className="py-2.5 px-3 font-mono-num text-slate-400">
                    {m.created_at.replace('T', ' ').slice(0, 16)}
                  </td>
                  <td className="py-2.5 px-3 font-medium text-white">{m.drug_name}</td>
                  <td className="py-2.5 px-3 font-mono-num text-slate-300">
                    {m.batch_number} {m.expiry_date ? `(${m.expiry_date})` : ''}
                  </td>
                  <td className="py-2.5 px-3 text-slate-200">{movementLabel(m.movement_type)}</td>
                  <td
                    className={`py-2.5 px-3 font-mono-num font-bold ${
                      m.quantity_delta >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {m.quantity_delta >= 0 ? `+${m.quantity_delta}` : m.quantity_delta}
                  </td>
                  <td className="py-2.5 px-3 font-mono-num text-slate-300">
                    {m.before_qty} ← {m.after_qty}
                  </td>
                  <td className="py-2.5 px-3 text-slate-400">
                    {m.user_name || '—'} {m.reference_id ? `(${m.reference_id})` : ''}
                  </td>
                </tr>
              ))}
              {movements.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    لا توجد حركات مسجلة.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {stocktakes.length > 0 && (
        <section className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 font-bold text-white text-sm">سجل عمليات الجرد السابقة</div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">التاريخ</th>
                  <th className="py-2.5 px-3">فرق الكمية</th>
                  <th className="py-2.5 px-3">فرق القيمة</th>
                  <th className="py-2.5 px-3">ملاحظات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {stocktakes.map((st) => (
                  <tr key={st.id} className="hover:bg-slate-800/40">
                    <td className="py-2.5 px-3 font-mono-num text-slate-300">{st.created_at.replace('T', ' ').slice(0, 16)}</td>
                    <td className="py-2.5 px-3 font-mono-num text-white">{st.total_variance_qty}</td>
                    <td className="py-2.5 px-3 font-mono-num text-amber-300">
                      {st.total_variance_value.toFixed(2)} {currency}
                    </td>
                    <td className="py-2.5 px-3 text-slate-400">{st.notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
