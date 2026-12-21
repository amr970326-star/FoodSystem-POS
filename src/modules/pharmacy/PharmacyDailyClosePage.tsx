import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { DailyClosing } from '../../core/types';

interface PharmacyDailyClosePageProps {
  currency: string;
}

export const PharmacyDailyClosePage: React.FC<PharmacyDailyClosePageProps> = ({ currency }) => {
  const [closings, setClosings] = useState<DailyClosing[]>([]);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadClosings = async () => {
    try {
      const data = await apiRequest<DailyClosing[]>('/api/pharmacy/daily-closings');
      setClosings(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل سجل الإقفال اليومي.');
    }
  };

  useEffect(() => {
    loadClosings();
  }, []);

  const handleCloseDay = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/pharmacy/daily-closings', {
        method: 'POST',
        body: JSON.stringify({ notes }),
      });
      setNotes('');
      await loadClosings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ إقفال اليوم.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">{error}</div>
      )}

      <section className="bg-[#111827] border border-slate-800 rounded-2xl p-5 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1 max-w-xl">
          <h2 className="text-base font-bold text-white">إقفال اليوم المالي للصيدلية</h2>
          <p className="text-xs text-slate-400">
            يحفظ ملخص المبيعات والمشتريات والمصروفات وصافي الربح والنقدية لليوم الحالي دون حذف أي فواتير أو تشغيلات.
          </p>
        </div>

        <form onSubmit={handleCloseDay} className="flex flex-wrap items-center gap-3 flex-1 justify-end">
          <input
            type="text"
            placeholder="ملاحظات الإقفال (اختياري)..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="px-3 py-2.5 rounded-xl bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white min-w-[220px] outline-none"
          />
          <button
            type="submit"
            disabled={saving}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer whitespace-nowrap"
          >
            <Lock className="w-4 h-4" />
            <span>{saving ? 'جاري الإقفال...' : 'إقفال اليوم وحفظ الملخص'}</span>
          </button>
        </form>
      </section>

      <section className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 font-bold text-white text-sm">أرشيف الإقفالات اليومية للصيدلية</div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right">
            <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-3 px-4">التاريخ</th>
                <th className="py-3 px-4">المبيعات</th>
                <th className="py-3 px-4">النقدية</th>
                <th className="py-3 px-4">المشتريات</th>
                <th className="py-3 px-4">المصروفات</th>
                <th className="py-3 px-4">صافي الربح</th>
                <th className="py-3 px-4">الفواتير</th>
                <th className="py-3 px-4">ملاحظات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {closings.map((dc) => (
                <tr key={dc.id} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-mono-num font-bold text-white">{dc.closing_date}</td>
                  <td className="py-3 px-4 font-mono-num text-white">
                    {dc.sales_total.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-emerald-400">
                    {dc.cash_total.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-slate-300">
                    {dc.purchases_total.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-red-400">
                    {dc.expenses_total.toFixed(2)} {currency}
                  </td>
                  <td
                    className={`py-3 px-4 font-mono-num font-bold ${
                      dc.net_profit >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                  >
                    {dc.net_profit.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-slate-300">{dc.invoices_count}</td>
                  <td className="py-3 px-4 text-slate-400">{dc.notes || '—'}</td>
                </tr>
              ))}
              {closings.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500 text-sm">
                    لم يتم تنفيذ إقفال يومي بعد.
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
