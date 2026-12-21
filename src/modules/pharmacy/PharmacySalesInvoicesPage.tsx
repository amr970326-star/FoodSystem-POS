import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, Printer, RotateCcw, Search, X } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { AuthUser, Sale, StoreSettings } from '../../core/types';
import { ReceiptModal } from '../food/ReceiptModal';

interface PharmacySalesInvoicesPageProps {
  user: AuthUser;
  settings: StoreSettings | null;
  pendingOfflineSales: Sale[];
  onRefreshAll: () => Promise<void>;
}

export const PharmacySalesInvoicesPage: React.FC<PharmacySalesInvoicesPageProps> = ({
  user,
  settings,
  pendingOfflineSales,
  onRefreshAll,
}) => {
  const [sales, setSales] = useState<Sale[]>([]);
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [reprintSale, setReprintSale] = useState<Sale | null>(null);
  const [cancellingSale, setCancellingSale] = useState<Sale | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  const currency = settings?.currency || 'د.ل';
  const canCancel = user.role === 'store_owner' || Boolean(user.permissions.cancelSale);

  const loadSales = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (dateFilter) params.set('date', dateFilter);
      const data = await apiRequest<Sale[]>(`/api/pharmacy/sales?${params.toString()}`);
      setSales(data);
    } catch {
      setSales([]);
    }
  }, [search, dateFilter]);

  useEffect(() => {
    loadSales();
  }, [loadSales]);

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancellingSale) return;
    setError(null);
    try {
      await apiRequest(`/api/pharmacy/sales/${cancellingSale.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason }),
      });
      setCancellingSale(null);
      setCancelReason('');
      await Promise.all([loadSales(), onRefreshAll()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إلغاء الفاتورة.');
    }
  };

  const combined = [...pendingOfflineSales, ...sales];

  const summary = useMemo(() => {
    let grossTotal = 0;
    let totalReturns = 0;
    let returnedInvoices = 0;
    for (const s of combined) {
      if (s.status === 'cancelled') continue;
      grossTotal += Number(s.total_amount || 0);
      const retSum = (s.returns || []).reduce((acc, r) => acc + Number(r.total_refund || 0), 0);
      if (retSum > 0) {
        totalReturns += retSum;
        returnedInvoices += 1;
      }
    }
    return {
      grossTotal,
      totalReturns,
      netTotal: Math.max(0, grossTotal - totalReturns),
      returnedInvoices,
    };
  }, [combined]);

  return (
    <div className="space-y-4">
      {/* Totals Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-[#111827] border border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-400">إجمالي فواتير الصيدلية</div>
          <div className="text-xl font-black text-emerald-400 font-mono-num mt-1">
            {summary.grossTotal.toFixed(2)} {currency}
          </div>
        </div>
        <div className="bg-[#111827] border border-red-900/40 rounded-xl p-4">
          <div className="text-xs text-slate-400 flex items-center justify-between">
            <span>إجمالي المرتجعات</span>
            {summary.returnedInvoices > 0 && (
              <span className="text-[11px] text-red-400 font-mono-num">({summary.returnedInvoices} فاتورة)</span>
            )}
          </div>
          <div className="text-xl font-black text-red-400 font-mono-num mt-1">
            {summary.totalReturns.toFixed(2)} {currency}
          </div>
        </div>
        <div className="bg-[#111827] border border-emerald-900/40 rounded-xl p-4">
          <div className="text-xs text-slate-400">صافي المبيعات بعد المرتجعات</div>
          <div className="text-xl font-black text-white font-mono-num mt-1">
            {summary.netTotal.toFixed(2)} {currency}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1 min-w-[260px]">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="بحث برقم الفاتورة..."
              className="w-full pr-9 pl-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
            />
          </div>
          <input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
          />
          {dateFilter && (
            <button
              type="button"
              onClick={() => setDateFilter('')}
              className="text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              كل التواريخ
            </button>
          )}
        </div>
      </div>

      <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-right">
            <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
              <tr>
                <th className="py-3 px-4 font-semibold">رقم الفاتورة</th>
                <th className="py-3 px-4 font-semibold">التاريخ</th>
                <th className="py-3 px-4 font-semibold">الصيدلي / البائع</th>
                <th className="py-3 px-4 font-semibold">الأصناف</th>
                <th className="py-3 px-4 font-semibold">طريقة الدفع</th>
                <th className="py-3 px-4 font-semibold">الإجمالي / المرتجع</th>
                <th className="py-3 px-4 font-semibold">الربح الإجمالي</th>
                <th className="py-3 px-4 font-semibold">الحالة</th>
                <th className="py-3 px-4 font-semibold">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {combined.map((s) => {
                const returnedTotal = (s.returns || []).reduce((sum, r) => sum + Number(r.total_refund || 0), 0);
                return (
                  <tr key={s.client_tx_id} className="hover:bg-slate-800/40">
                    <td className="py-3 px-4 font-mono-num font-bold text-white">
                      {s.invoice_number}
                      {s.isOfflinePending && (
                        <div className="text-[11px] text-amber-400 font-normal">بانتظار المزامنة</div>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-xs text-slate-300">
                      {s.created_at.replace('T', ' ').slice(0, 16)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-300">{s.cashier_name || '—'}</td>
                    <td className="py-3 px-4 font-mono-num text-slate-300">{s.items_count}</td>
                    <td className="py-3 px-4 text-xs text-slate-200">{s.payment_method || 'نقدي'}</td>
                    <td className="py-3 px-4 font-mono-num">
                      <div className="font-bold text-emerald-400">
                        {s.total_amount.toFixed(2)} {currency}
                      </div>
                      {returnedTotal > 0 && (
                        <div className="text-[11px] text-red-400 flex items-center gap-1 mt-0.5">
                          <RotateCcw className="w-3 h-3" />
                          <span>مرتجع: {returnedTotal.toFixed(2)} {currency}</span>
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono-num text-slate-200">
                      {s.isOfflinePending ? '—' : `${s.gross_profit.toFixed(2)} ${currency}`}
                    </td>
                    <td className="py-3 px-4 text-xs">
                      {s.status === 'cancelled' ? (
                        <div>
                          <span className="text-red-400 font-medium">ملغاة</span>
                          {s.cancellation_reason && (
                            <div className="text-[11px] text-slate-500">{s.cancellation_reason}</div>
                          )}
                        </div>
                      ) : returnedTotal > 0 ? (
                        <div>
                          <span className="text-amber-300 font-medium">مكتملة (بها مرتجع)</span>
                          <div className="text-[11px] text-slate-400 font-mono-num">
                            {s.returns?.length || 1} عملية مرتجع
                          </div>
                        </div>
                      ) : (
                        <span className="text-emerald-400 font-medium">مكتملة</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setReprintSale(s)}
                          className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-blue-300 text-xs flex items-center gap-1 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>إعادة طباعة</span>
                        </button>
                        {canCancel && !s.isOfflinePending && s.status !== 'cancelled' && (
                          <button
                            type="button"
                            onClick={() => {
                              setError(null);
                              setCancellingSale(s);
                            }}
                            className="px-2.5 py-1 rounded bg-red-950/60 hover:bg-red-900/60 text-red-300 text-xs flex items-center gap-1 cursor-pointer"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>إلغاء</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {combined.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-10 text-center text-slate-500 text-sm">
                    لا توجد فواتير مبيعات مسجلة.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {cancellingSale && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#111827] border border-slate-700 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white">إلغاء الفاتورة {cancellingSale.invoice_number}</h3>
              <button type="button" onClick={() => setCancellingSale(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              سيتم الاحتفاظ بسجل الفاتورة مع إرجاع الكميات المباعة تلقائياً إلى تشغيلاتها الأصلية.
            </p>
            {error && (
              <div className="p-2.5 rounded bg-red-950/60 border border-red-800 text-red-300 text-xs">{error}</div>
            )}
            <form onSubmit={handleConfirmCancel} className="space-y-3">
              <textarea
                rows={3}
                required
                placeholder="سبب إلغاء الفاتورة..."
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-sm text-white outline-none focus:border-blue-500"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-sm font-semibold cursor-pointer"
              >
                تأكيد الإلغاء وإرجاع المخزون للتشغيلات
              </button>
            </form>
          </div>
        </div>
      )}

      {reprintSale && (
        <ReceiptModal sale={reprintSale} settings={settings} onClose={() => setReprintSale(null)} />
      )}
    </div>
  );
};
