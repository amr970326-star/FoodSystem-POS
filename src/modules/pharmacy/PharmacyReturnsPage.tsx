import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, RotateCcw, Search, Wallet } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { SaleReturn } from '../../core/types';

interface PharmacyReturnsPageProps {
  currency: string;
}

export const PharmacyReturnsPage: React.FC<PharmacyReturnsPageProps> = ({ currency }) => {
  const [returnsList, setReturnsList] = useState<SaleReturn[]>([]);
  const [cashBalance, setCashBalance] = useState(0);
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams();
      if (search.trim()) q.set('search', search.trim());
      if (dateFilter) q.set('date', dateFilter);

      const [retRes, cashRes] = await Promise.all([
        apiRequest<SaleReturn[]>(`/api/pharmacy/returns?${q.toString()}`),
        apiRequest<{ cashBalance: number }>('/api/pharmacy/cash-balance'),
      ]);
      setReturnsList(retRes);
      setCashBalance(Number(cashRes.cashBalance || 0));
    } finally {
      setLoading(false);
    }
  }, [search, dateFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const totalRefunded = useMemo(
    () => Number(returnsList.reduce((sum, r) => sum + Number(r.total_refund || 0), 0).toFixed(2)),
    [returnsList]
  );

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400 mb-1">الرصيد النقدي المتاح بصندوق الصيدلية</div>
            <div className="text-2xl font-extrabold text-emerald-400 font-mono-num">
              {cashBalance.toFixed(2)} <span className="text-xs font-semibold">{currency}</span>
            </div>
          </div>
          <Wallet className="w-7 h-7 text-emerald-400" />
        </div>

        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400 mb-1">إجمالي المرتجعات المستردة نقداً</div>
            <div className="text-2xl font-extrabold text-red-400 font-mono-num">
              {totalRefunded.toFixed(2)} <span className="text-xs font-semibold">{currency}</span>
            </div>
          </div>
          <RotateCcw className="w-7 h-7 text-red-400" />
        </div>

        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex items-center justify-between">
          <div>
            <div className="text-xs text-slate-400 mb-1">عدد عمليات مرتجع الأدوية</div>
            <div className="text-2xl font-extrabold text-white font-mono-num">{returnsList.length}</div>
          </div>
          <div className="text-[11px] text-emerald-300 bg-emerald-950/50 border border-emerald-800 px-2.5 py-1 rounded-lg">
            فحص الصلاحية والتشغيلة تلقائي
          </div>
        </div>
      </div>

      <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-1 min-w-[260px]">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="بحث برقم المرتجع، الفاتورة، أو اسم الدواء..."
                className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white focus:border-blue-500 focus:outline-none"
              />
            </div>
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
            />
          </div>

          <button
            type="button"
            onClick={loadData}
            className="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs font-semibold cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>تحديث السجل</span>
          </button>
        </div>

        <div className="overflow-x-auto border border-slate-800 rounded-xl">
          <table className="w-full text-sm text-right border-collapse">
            <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
              <tr>
                <th className="py-3 px-4 font-semibold">رقم المرتجع</th>
                <th className="py-3 px-4 font-semibold">الفاتورة</th>
                <th className="py-3 px-4 font-semibold">الدواء والتشغيلة</th>
                <th className="py-3 px-4 font-semibold text-center">الكمية</th>
                <th className="py-3 px-4 font-semibold text-center">الدفع الأصلي</th>
                <th className="py-3 px-4 font-semibold text-center">الاسترداد</th>
                <th className="py-3 px-4 font-semibold text-center">الحالة</th>
                <th className="py-3 px-4 font-semibold text-left">القيمة المستردة</th>
                <th className="py-3 px-4 font-semibold">الصيدلي والتاريخ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {loading ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-400 text-sm">
                    جاري تحميل سجل مرتجعات الصيدلية...
                  </td>
                </tr>
              ) : returnsList.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500 text-sm">
                    لا توجد مرتجعات مسجلة. لتنفيذ إرجاع سريع من كاشير الصيدلية: حدد الدواء واضغط Ctrl.
                  </td>
                </tr>
              ) : (
                returnsList.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-800/40">
                    <td className="py-2.5 px-4 font-mono-num text-xs text-amber-300 font-bold">{r.return_number}</td>
                    <td className="py-2.5 px-4 font-mono-num text-xs text-slate-300">{r.invoice_number}</td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-white">{r.item_name}</div>
                      {(r.batch_number || r.expiry_date) && (
                        <div className="text-[11px] text-slate-400 font-mono-num">
                          {r.batch_number ? `تشغيلة: ${r.batch_number} ` : ''}
                          {r.expiry_date ? `| انتهاء: ${r.expiry_date}` : ''}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-center font-mono-num">{r.quantity}</td>
                    <td className="py-2.5 px-4 text-center text-xs text-slate-300">{r.original_payment_method}</td>
                    <td className="py-2.5 px-4 text-center text-xs text-emerald-400 font-semibold">{r.refund_method}</td>
                    <td className="py-2.5 px-4 text-center text-xs">
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          r.item_condition === 'damaged'
                            ? 'bg-red-950/60 border border-red-800 text-red-300'
                            : 'bg-emerald-950/60 border border-emerald-800 text-emerald-300'
                        }`}
                      >
                        {r.item_condition === 'damaged' ? 'تالف/منتهي (لم يُعد للصالح)' : 'سليم (أُعيد للتشغيلة)'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-left font-bold text-red-400 font-mono-num">
                      {Number(r.total_refund).toFixed(2)} {currency}
                    </td>
                    <td className="py-2.5 px-4 text-xs text-slate-400">
                      <div>{r.cashier_name || '—'}</div>
                      <div className="font-mono-num text-[11px]">{new Date(r.created_at).toLocaleString('ar-LY')}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
