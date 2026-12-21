import React, { useCallback, useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { PharmacyAuditLog, PharmacyReportSummary, UnifiedReportPeriod } from '../../core/types';
import { UnifiedInventoryReport } from '../../core/UnifiedInventoryReport';

interface PharmacyReportsPageProps {
  currency: string;
}

export const PharmacyReportsPage: React.FC<PharmacyReportsPageProps> = ({ currency }) => {
  const [period, setPeriod] = useState<UnifiedReportPeriod>('daily');
  const [report, setReport] = useState<PharmacyReportSummary | null>(null);
  const [auditLogs, setAuditLogs] = useState<PharmacyAuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAuditLogs, setShowAuditLogs] = useState(false);

  const loadReport = useCallback(async (selectedPeriod: UnifiedReportPeriod) => {
    setLoading(true);
    setError(null);
    try {
      const [rep, logs] = await Promise.all([
        apiRequest<PharmacyReportSummary>(`/api/pharmacy/reports?period=${selectedPeriod}&days=60`),
        apiRequest<PharmacyAuditLog[]>('/api/pharmacy/audit-logs').catch(() => [] as PharmacyAuditLog[]),
      ]);
      setReport(rep);
      setAuditLogs(logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل تقارير الصيدلية.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReport(period);
  }, [period, loadReport]);

  return (
    <div className="space-y-6">
      <UnifiedInventoryReport
        report={report}
        period={period}
        onPeriodChange={setPeriod}
        onRefresh={() => loadReport(period)}
        loading={loading}
        error={error}
        currency={currency}
        itemColumnLabel="الدواء"
      />

      <div className="bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAuditLogs((v) => !v)}
          className="w-full p-4 flex items-center justify-between text-right hover:bg-slate-800/30 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2 font-bold text-white text-sm">
            <ShieldAlert className="w-4 h-4 text-blue-400" />
            <span>سجل عمليات الصيادلة والموظفين ({auditLogs.length})</span>
          </div>
          <span className="text-xs text-slate-400">
            {showAuditLogs ? 'إخفاء السجل' : 'عرض السجل'}
          </span>
        </button>

        {showAuditLogs && (
          <div className="overflow-x-auto max-h-80 border-t border-slate-800">
            <table className="w-full text-xs text-right">
              <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">الوقت</th>
                  <th className="py-2.5 px-3">المستخدم</th>
                  <th className="py-2.5 px-3">العملية</th>
                  <th className="py-2.5 px-3">المرجع</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-800/30">
                    <td className="py-2 px-3 font-mono-num text-slate-400">
                      {log.created_at.replace('T', ' ').slice(0, 16)}
                    </td>
                    <td className="py-2 px-3 text-white">{log.user_name || 'النظام'}</td>
                    <td className="py-2 px-3 font-mono-num text-emerald-400">{log.action}</td>
                    <td className="py-2 px-3 font-mono-num text-slate-400">
                      {log.entity_type} #{log.entity_id}
                    </td>
                  </tr>
                ))}
                {auditLogs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-slate-500">
                      لا توجد عمليات مسجلة بعد.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
