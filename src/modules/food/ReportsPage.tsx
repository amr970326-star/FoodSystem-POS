import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../core/api';
import type { ReportSummary, UnifiedReportPeriod } from '../../core/types';
import { UnifiedInventoryReport } from '../../core/UnifiedInventoryReport';

interface ReportsPageProps {
  currency: string;
}

export const ReportsPage: React.FC<ReportsPageProps> = ({ currency }) => {
  const [period, setPeriod] = useState<UnifiedReportPeriod>('daily');
  const [report, setReport] = useState<ReportSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(async (selectedPeriod: UnifiedReportPeriod) => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<ReportSummary>(`/api/store/reports?period=${selectedPeriod}`);
      setReport(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل تقرير الجرد.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReport(period);
  }, [period, loadReport]);

  return (
    <UnifiedInventoryReport
      report={report}
      period={period}
      onPeriodChange={setPeriod}
      onRefresh={() => loadReport(period)}
      loading={loading}
      error={error}
      currency={currency}
      itemColumnLabel="المنتج"
    />
  );
};
