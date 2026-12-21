import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { UnifiedInventoryReportData, UnifiedReportPeriod } from './types';

interface UnifiedInventoryReportProps {
  report: UnifiedInventoryReportData | null;
  period: UnifiedReportPeriod;
  onPeriodChange: (period: UnifiedReportPeriod) => void;
  onRefresh: () => void;
  loading: boolean;
  error?: string | null;
  currency: string;
  itemColumnLabel?: string;
}

const PERIOD_TABS: Array<{ id: UnifiedReportPeriod; label: string }> = [
  { id: 'daily', label: 'يومي' },
  { id: 'weekly', label: 'أسبوعي' },
  { id: 'monthly', label: 'شهري' },
  { id: 'yearly', label: 'سنوي' },
];

function formatQty(value: number): string {
  const num = Number(value || 0);
  return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, '');
}

function formatMoney(value: number, currency: string): string {
  return `${Number(value || 0).toFixed(2)} ${currency}`;
}

export const UnifiedInventoryReport: React.FC<UnifiedInventoryReportProps> = ({
  report,
  period,
  onPeriodChange,
  onRefresh,
  loading,
  error,
  currency,
  itemColumnLabel = 'المنتج',
}) => {
  const defaultTitle =
    period === 'daily'
      ? 'تقرير الجرد اليومي'
      : period === 'weekly'
        ? 'تقرير الجرد الأسبوعي'
        : period === 'monthly'
          ? 'تقرير الجرد الشهري'
          : 'تقرير الجرد السنوي';

  const dateRangeLabel = report
    ? report.startDate === report.endDate
      ? report.startDate
      : `${report.startDate} — ${report.endDate}`
    : '';

  return (
    <div dir="rtl" className="bg-[#05070B] rounded-2xl p-4 sm:p-6">
      <div className="bg-[#0A0D12] border border-slate-700/70 rounded-2xl p-5 sm:p-8 space-y-7 shadow-2xl">
        {/* Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              {report?.periodLabel || defaultTitle}
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 font-mono-num tabular-nums">
              {dateRangeLabel ? `الفترة المحددة: ${dateRangeLabel}` : 'ملخص الجرد والحركة المالية'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-[#111827] border border-slate-700 rounded-xl">
              {PERIOD_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onPeriodChange(tab.id)}
                  className={`px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer ${
                    period === tab.id
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#111827] border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs font-medium cursor-pointer disabled:opacity-50"
              title="تحديث التقرير"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </header>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-950/60 border border-red-700/70 text-red-200 text-sm">
            {error}
          </div>
        )}

        {loading && !report ? (
          <div className="py-16 text-center text-slate-400 text-sm">
            جاري احتساب الجرد والبيانات المالية من قاعدة البيانات...
          </div>
        ) : report ? (
          <>
            {/* Section 1: Stocktaking Financial Summary — 4 Cards in 2 Columns */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base sm:text-lg font-bold text-white">ملخص الجرد</h2>
                {(report.totalReturns ?? 0) > 0 && (
                  <span className="text-xs text-red-300 font-mono-num tabular-nums">
                    إجمالي المبيعات قبل المرتجع: {formatMoney(report.grossSales || 0, currency)} | المرتجعات:{' '}
                    {formatMoney(report.totalReturns || 0, currency)} ({report.returnsCount || 0})
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="bg-[#111827] border border-slate-700/60 rounded-xl p-5 flex flex-col justify-between gap-2">
                  <span className="text-xs sm:text-sm font-medium text-slate-300">صافي المبيعات</span>
                  <span className="text-2xl sm:text-3xl font-extrabold text-emerald-400 font-mono-num tabular-nums">
                    {formatMoney(report.totalSales, currency)}
                  </span>
                </div>

                <div className="bg-[#111827] border border-slate-700/60 rounded-xl p-5 flex flex-col justify-between gap-2">
                  <span className="text-xs sm:text-sm font-medium text-slate-300">إجمالي المصروفات</span>
                  <span className="text-2xl sm:text-3xl font-extrabold text-red-400 font-mono-num tabular-nums">
                    {formatMoney(report.totalExpenses, currency)}
                  </span>
                </div>

                <div className="bg-[#111827] border border-slate-700/60 rounded-xl p-5 flex flex-col justify-between gap-2">
                  <span className="text-xs sm:text-sm font-medium text-slate-300">تكلفة البضاعة المباعة</span>
                  <span className="text-2xl sm:text-3xl font-extrabold text-white font-mono-num tabular-nums">
                    {formatMoney(report.cogs, currency)}
                  </span>
                </div>

                <div className="bg-[#111827] border border-slate-700/60 rounded-xl p-5 flex flex-col justify-between gap-2">
                  <span className="text-xs sm:text-sm font-medium text-slate-300">صافي الربح</span>
                  <span
                    className={`text-2xl sm:text-3xl font-extrabold font-mono-num tabular-nums ${
                      report.netProfit < 0 ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {formatMoney(report.netProfit, currency)}
                  </span>
                </div>
              </div>
            </section>

            <hr className="border-t border-slate-700/70" />

            {/* Section 2: Full Product Movement Table */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base sm:text-lg font-bold text-white">حركة المنتجات</h2>
                <span className="text-xs text-slate-400 font-mono-num tabular-nums">
                  إجمالي الأصناف النشطة: {report.productMovements.length}
                </span>
              </div>

              <div className="overflow-x-auto border border-slate-700/60 rounded-xl bg-[#111827]">
                <table className="w-full text-sm text-right border-collapse">
                  <thead className="bg-[#0F172A] text-slate-300 text-xs sm:text-sm border-b border-slate-700/70">
                    <tr>
                      <th className="py-3.5 px-4 font-bold">{itemColumnLabel}</th>
                      <th className="py-3.5 px-4 font-bold text-center">دخل</th>
                      <th className="py-3.5 px-4 font-bold text-center">انباع</th>
                      <th className="py-3.5 px-4 font-bold text-center">باقي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {report.productMovements.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-800/40 transition-colors">
                        <td className="py-3 px-4 font-semibold text-white">{row.name}</td>
                        <td className="py-3 px-4 text-center font-mono-num tabular-nums text-emerald-400 font-semibold">
                          {formatQty(row.inQty)}
                        </td>
                        <td className="py-3 px-4 text-center font-mono-num tabular-nums text-white font-semibold">
                          {formatQty(row.soldQty)}
                        </td>
                        <td
                          className={`py-3 px-4 text-center font-mono-num tabular-nums font-bold ${
                            row.remainingQty <= 0
                              ? 'text-red-400'
                              : row.remainingQty <= row.minStock
                                ? 'text-amber-400'
                                : 'text-white'
                          }`}
                        >
                          {formatQty(row.remainingQty)}
                        </td>
                      </tr>
                    ))}
                    {report.productMovements.length === 0 && (
                      <tr>
                        <td colSpan={4} className="py-10 text-center text-slate-500 text-sm">
                          لا توجد منتجات نشطة مسجلة حالياً في المخزون.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <hr className="border-t border-slate-700/70" />

            {/* Section 3: Store Status List */}
            <section className="space-y-4">
              <h2 className="text-base sm:text-lg font-bold text-white">حالة المحل</h2>

              <div className="border border-slate-700/60 rounded-xl bg-[#111827] divide-y divide-slate-800/80">
                <div className="px-5 py-3.5 flex items-center justify-between gap-4">
                  <span className="text-sm text-slate-200 font-medium">عدد المنتجات الناقصة</span>
                  <span className="text-base font-bold text-amber-400 font-mono-num tabular-nums">
                    {report.storeHealth.lowStockCount}
                  </span>
                </div>
                <div className="px-5 py-3.5 flex items-center justify-between gap-4">
                  <span className="text-sm text-slate-200 font-medium">عدد المنتجات التي نفدت</span>
                  <span className="text-base font-bold text-red-400 font-mono-num tabular-nums">
                    {report.storeHealth.outOfStockCount}
                  </span>
                </div>
                <div className="px-5 py-3.5 flex items-center justify-between gap-4">
                  <span className="text-sm text-slate-200 font-medium">عدد المنتجات التي لم تُبع خلال الفترة</span>
                  <span className="text-base font-bold text-white font-mono-num tabular-nums">
                    {report.storeHealth.unsoldCount}
                  </span>
                </div>
                <div className="px-5 py-3.5 flex items-center justify-between gap-4">
                  <span className="text-sm text-slate-200 font-medium">عدد المنتجات التي أُضيفت للمخزون</span>
                  <span className="text-base font-bold text-emerald-400 font-mono-num tabular-nums">
                    {report.storeHealth.addedProductsCount}
                  </span>
                </div>
                <div className="px-5 py-3.5 flex items-center justify-between gap-4">
                  <span className="text-sm text-slate-200 font-medium">عدد الفواتير خلال الفترة</span>
                  <span className="text-base font-bold text-blue-400 font-mono-num tabular-nums">
                    {report.storeHealth.invoicesCount}
                  </span>
                </div>
              </div>
            </section>

            <hr className="border-t border-slate-700/70" />

            {/* Section 4: Independent Expenses Table */}
            <section className="space-y-4">
              <h2 className="text-base sm:text-lg font-bold text-white">المصروفات</h2>

              <div className="overflow-x-auto border border-slate-700/60 rounded-xl bg-[#111827]">
                <table className="w-full text-sm text-right border-collapse">
                  <thead className="bg-[#0F172A] text-slate-300 text-xs sm:text-sm border-b border-slate-700/70">
                    <tr>
                      <th className="py-3.5 px-4 font-bold">اسم المصروف</th>
                      <th className="py-3.5 px-4 font-bold">نوع المصروف</th>
                      <th className="py-3.5 px-4 font-bold">المبلغ</th>
                      <th className="py-3.5 px-4 font-bold">التاريخ</th>
                      <th className="py-3.5 px-4 font-bold">الملاحظات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {report.expenses.map((exp) => (
                      <tr key={exp.id} className="hover:bg-slate-800/40 transition-colors">
                        <td className="py-3 px-4 font-semibold text-white">{exp.title}</td>
                        <td className="py-3 px-4 text-slate-300">{exp.expense_type || 'تشغيلي'}</td>
                        <td className="py-3 px-4 font-bold text-red-400 font-mono-num tabular-nums whitespace-nowrap">
                          {formatMoney(exp.amount, currency)}
                        </td>
                        <td className="py-3 px-4 font-mono-num tabular-nums text-slate-300 whitespace-nowrap">
                          {exp.expense_date}
                        </td>
                        <td className="py-3 px-4 text-slate-400">{exp.notes || '—'}</td>
                      </tr>
                    ))}
                    {report.expenses.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-500 text-sm">
                          لا توجد مصروفات مسجلة خلال هذه الفترة.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot className="bg-[#0F172A] border-t border-slate-700/70">
                    <tr>
                      <td colSpan={2} className="py-3.5 px-4 font-bold text-white">
                        إجمالي المصروفات
                      </td>
                      <td
                        colSpan={3}
                        className="py-3.5 px-4 font-extrabold text-red-400 font-mono-num tabular-nums text-base"
                      >
                        {formatMoney(report.totalExpenses, currency)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
};
