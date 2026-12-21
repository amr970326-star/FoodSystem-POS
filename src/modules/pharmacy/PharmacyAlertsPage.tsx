import React, { useEffect, useState } from 'react';
import { AlertTriangle, CalendarX2, Clock, PackageX, RefreshCw, TrendingDown } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { PharmacyAlertsSummary } from '../../core/types';

interface PharmacyAlertsPageProps {
  alerts: PharmacyAlertsSummary | null;
  onRefresh: () => Promise<void>;
}

export const PharmacyAlertsPage: React.FC<PharmacyAlertsPageProps> = ({ alerts: initialAlerts, onRefresh }) => {
  const [days, setDays] = useState<number>(initialAlerts?.daysThreshold || 60);
  const [alerts, setAlerts] = useState<PharmacyAlertsSummary | null>(initialAlerts);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setAlerts(initialAlerts);
  }, [initialAlerts]);

  const loadThreshold = async (nextDays: number) => {
    setDays(nextDays);
    setLoading(true);
    try {
      const data = await apiRequest<PharmacyAlertsSummary>(`/api/pharmacy/alerts?days=${nextDays}`);
      setAlerts(data);
    } finally {
      setLoading(false);
    }
  };

  const handleRefresh = async () => {
    setLoading(true);
    try {
      await onRefresh();
      const data = await apiRequest<PharmacyAlertsSummary>(`/api/pharmacy/alerts?days=${days}`);
      setAlerts(data);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="bg-[#111827] border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <AlertTriangle className="w-5 h-5 text-amber-400" />
          <div>
            <h2 className="font-bold text-white text-sm">تنبيهات الصلاحية ونواقص المخزون</h2>
            <p className="text-xs text-slate-400">متابعة التشغيلات المنتهية أو القريبة من الانتهاء والأدوية النافدة أو المنخفضة.</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-400">نطاق قرب الانتهاء:</span>
          {[30, 60, 90].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => loadThreshold(d)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono-num cursor-pointer ${
                days === d
                  ? 'bg-blue-600 text-white font-semibold'
                  : 'bg-[#0B1120] border border-slate-700 text-slate-300 hover:border-blue-500'
              }`}
            >
              {d} يوم
            </button>
          ))}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B1120] border border-slate-700 hover:border-blue-500 text-slate-200 text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#111827] border border-red-900/60 rounded-2xl p-4">
          <div className="flex items-center justify-between text-red-400 text-xs mb-1">
            <span>تشغيلات منتهية الصلاحية</span>
            <CalendarX2 className="w-4 h-4" />
          </div>
          <div className="text-2xl font-bold text-red-400 font-mono-num">{alerts?.expired.length || 0}</div>
        </div>
        <div className="bg-[#111827] border border-amber-800/60 rounded-2xl p-4">
          <div className="flex items-center justify-between text-amber-400 text-xs mb-1">
            <span>قريبة الانتهاء ({days} يوم)</span>
            <Clock className="w-4 h-4" />
          </div>
          <div className="text-2xl font-bold text-amber-300 font-mono-num">{alerts?.expiringSoon.length || 0}</div>
        </div>
        <div className="bg-[#111827] border border-rose-900/60 rounded-2xl p-4">
          <div className="flex items-center justify-between text-rose-400 text-xs mb-1">
            <span>أدوية نافدة المخزون الصالح</span>
            <PackageX className="w-4 h-4" />
          </div>
          <div className="text-2xl font-bold text-rose-400 font-mono-num">{alerts?.outOfStock.length || 0}</div>
        </div>
        <div className="bg-[#111827] border border-amber-800/50 rounded-2xl p-4">
          <div className="flex items-center justify-between text-amber-300 text-xs mb-1">
            <span>أدوية دون الحد الأدنى</span>
            <TrendingDown className="w-4 h-4" />
          </div>
          <div className="text-2xl font-bold text-amber-300 font-mono-num">{alerts?.lowStock.length || 0}</div>
        </div>
      </div>

      {/* Expired & Expiring Soon Batches */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-[#111827] border border-red-900/50 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-red-400 text-sm">التشغيلات المنتهية الصلاحية (ممنوع البيع)</h3>
            <span className="text-xs font-mono-num text-red-300">{alerts?.expired.length || 0} تشغيلة</span>
          </div>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">الدواء</th>
                  <th className="py-2.5 px-3">التشغيلة</th>
                  <th className="py-2.5 px-3">الانتهاء</th>
                  <th className="py-2.5 px-3">الكمية</th>
                  <th className="py-2.5 px-3">الرف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {(alerts?.expired || []).map((b) => (
                  <tr key={b.batch_id} className="hover:bg-red-950/20">
                    <td className="py-2.5 px-3 font-medium text-white">
                      {b.drug_name}
                      {b.concentration && <div className="text-[11px] text-slate-400">{b.concentration}</div>}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-slate-300">{b.batch_number}</td>
                    <td className="py-2.5 px-3 font-mono-num text-red-400 font-bold">{b.expiry_date}</td>
                    <td className="py-2.5 px-3 font-mono-num text-white">{b.quantity}</td>
                    <td className="py-2.5 px-3 text-slate-400">{b.shelf_location || '—'}</td>
                  </tr>
                ))}
                {(alerts?.expired || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">
                      لا توجد تشغيلات منتهية الصلاحية بمخزون حالي.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="bg-[#111827] border border-amber-800/50 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-amber-300 text-sm">التشغيلات القريبة من الانتهاء (خلال {days} يوم)</h3>
            <span className="text-xs font-mono-num text-amber-300">{alerts?.expiringSoon.length || 0} تشغيلة</span>
          </div>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">الدواء</th>
                  <th className="py-2.5 px-3">التشغيلة</th>
                  <th className="py-2.5 px-3">الانتهاء</th>
                  <th className="py-2.5 px-3">المتبقي</th>
                  <th className="py-2.5 px-3">الكمية</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {(alerts?.expiringSoon || []).map((b) => (
                  <tr key={b.batch_id} className="hover:bg-amber-950/20">
                    <td className="py-2.5 px-3 font-medium text-white">
                      {b.drug_name}
                      {b.concentration && <div className="text-[11px] text-slate-400">{b.concentration}</div>}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-slate-300">{b.batch_number}</td>
                    <td className="py-2.5 px-3 font-mono-num text-amber-300">{b.expiry_date}</td>
                    <td className="py-2.5 px-3 font-mono-num text-amber-400 font-bold">{b.days_remaining} يوم</td>
                    <td className="py-2.5 px-3 font-mono-num text-white">{b.quantity}</td>
                  </tr>
                ))}
                {(alerts?.expiringSoon || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">
                      لا توجد تشغيلات قريبة الانتهاء خلال هذا النطاق.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Out of Stock & Low Stock */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-[#111827] border border-rose-900/50 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-rose-400 text-sm">أدوية نافدة المخزون الصالح</h3>
            <span className="text-xs font-mono-num text-slate-400">{alerts?.outOfStock.length || 0} صنف</span>
          </div>
          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">الدواء</th>
                  <th className="py-2.5 px-3">الباركود</th>
                  <th className="py-2.5 px-3">الحد الأدنى</th>
                  <th className="py-2.5 px-3">المنتهي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {(alerts?.outOfStock || []).map((d) => (
                  <tr key={d.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-3 font-medium text-white">{d.name}</td>
                    <td className="py-2.5 px-3 font-mono-num text-slate-300" dir="ltr">
                      {d.primary_barcode}
                    </td>
                    <td className="py-2.5 px-3 font-mono-num text-slate-400">{d.min_stock}</td>
                    <td className="py-2.5 px-3 font-mono-num text-red-400">{d.expired_stock_qty}</td>
                  </tr>
                ))}
                {(alerts?.outOfStock || []).length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500">
                      لا توجد نواقص صفرية حالياً.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
          <div className="p-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="font-bold text-amber-300 text-sm">أدوية وصلت للحد الأدنى للطلب</h3>
            <span className="text-xs font-mono-num text-slate-400">{alerts?.lowStock.length || 0} صنف</span>
          </div>
          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">الدواء</th>
                  <th className="py-2.5 px-3">المتوفر الصالح</th>
                  <th className="py-2.5 px-3">الحد الأدنى</th>
                  <th className="py-2.5 px-3">الشركة / المورد</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {(alerts?.lowStock || []).map((d) => (
                  <tr key={d.id} className="hover:bg-slate-800/30">
                    <td className="py-2.5 px-3 font-medium text-white">{d.name}</td>
                    <td className="py-2.5 px-3 font-mono-num font-bold text-amber-300">{d.valid_stock_qty}</td>
                    <td className="py-2.5 px-3 font-mono-num text-slate-300">{d.min_stock}</td>
                    <td className="py-2.5 px-3 text-slate-400">{d.supplier_name || d.manufacturer || '—'}</td>
                  </tr>
                ))}
                {(alerts?.lowStock || []).length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500">
                      جميع الأصناف أعلى من الحد الأدنى.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
