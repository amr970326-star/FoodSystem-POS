import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { InventoryMovement, Product } from '../../core/types';

interface InventoryPageProps {
  products: Product[];
  currency: string;
  onRefreshAll: () => Promise<void>;
}

const MOVEMENT_LABELS: Record<string, string> = {
  sale: 'بيع',
  purchase: 'توريد شراء',
  stocktake: 'تسوية جرد',
  cancellation: 'إرجاع إلغاء فاتورة',
  return: 'مرتجع مبيعات',
  manual_adjustment: 'تعديل رصيد',
};

export const InventoryPage: React.FC<InventoryPageProps> = ({
  products,
  currency,
  onRefreshAll,
}) => {
  const [tab, setTab] = useState<'overview' | 'movements' | 'stocktake'>('overview');
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [actualCounts, setActualCounts] = useState<Record<number, string>>({});
  const [stocktakeNotes, setStocktakeNotes] = useState('');
  const [savingStocktake, setSavingStocktake] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const loadMovements = async () => {
    const data = await apiRequest<InventoryMovement[]>('/api/store/inventory/movements');
    setMovements(data);
  };

  useEffect(() => {
    loadMovements();
  }, []);

  const alerts = useMemo(() => {
    const outOfStock = products.filter((p) => p.stock_qty <= 0);
    const lowStock = products.filter((p) => p.stock_qty > 0 && p.stock_qty <= p.min_stock);
    const today = Date.now();
    const soonExpiring = products.filter((p) => {
      if (!p.expiry_date) return false;
      const diffDays = (new Date(p.expiry_date).getTime() - today) / (1000 * 60 * 60 * 24);
      return diffDays <= 30;
    });
    return { outOfStock, lowStock, soonExpiring };
  }, [products]);

  const handleSubmitStocktake = async (e: React.FormEvent) => {
    e.preventDefault();
    const items = Object.entries(actualCounts)
      .filter(([, val]) => val !== '')
      .map(([productId, val]) => ({ productId: Number(productId), actualQty: Number(val) }));
    if (items.length === 0) return;

    setSavingStocktake(true);
    try {
      await apiRequest('/api/store/inventory/stocktakes', {
        method: 'POST',
        body: JSON.stringify({ notes: stocktakeNotes, items }),
      });
      setActualCounts({});
      setStocktakeNotes('');
      setMessage('تم حفظ الجرد الفعلي وتسوية الفروقات في المخزون بنجاح.');
      await Promise.all([loadMovements(), onRefreshAll()]);
      setTab('movements');
    } finally {
      setSavingStocktake(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#111827] border border-slate-800 rounded-xl">
          {[
            ['overview', 'المخزون والتنبيهات'],
            ['movements', 'سجل حركة المخزون'],
            ['stocktake', 'إجراء جرد فعلي'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key as typeof tab)}
              className={`px-4 py-2 rounded-lg text-xs font-medium cursor-pointer ${
                tab === key
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {message && (
          <div className="flex items-center gap-2 text-xs text-emerald-300 bg-emerald-950/60 border border-emerald-800 px-3 py-2 rounded-lg">
            <CheckCircle2 className="w-4 h-4" />
            <span>{message}</span>
          </div>
        )}
      </div>

      {tab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-[#111827] border border-red-900/50 rounded-xl p-4">
              <div className="text-xs text-red-400 flex items-center gap-1.5 mb-1">
                <AlertTriangle className="w-4 h-4" />
                <span>منتجات نافدة الكمية</span>
              </div>
              <div className="text-2xl font-bold text-white font-mono-num">{alerts.outOfStock.length}</div>
            </div>
            <div className="bg-[#111827] border border-amber-900/50 rounded-xl p-4">
              <div className="text-xs text-amber-400 flex items-center gap-1.5 mb-1">
                <AlertTriangle className="w-4 h-4" />
                <span>تنبيهات انخفاض المخزون</span>
              </div>
              <div className="text-2xl font-bold text-white font-mono-num">{alerts.lowStock.length}</div>
            </div>
            <div className="bg-[#111827] border border-slate-800 rounded-xl p-4">
              <div className="text-xs text-slate-400 mb-1">قريبة الانتهاء أو منتهية الصلاحية (30 يوم)</div>
              <div className="text-2xl font-bold text-white font-mono-num">{alerts.soonExpiring.length}</div>
            </div>
          </div>

          <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
            <table className="w-full text-sm text-right">
              <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">المنتج</th>
                  <th className="py-3 px-4">الكمية الحالية</th>
                  <th className="py-3 px-4">الحد الأدنى</th>
                  <th className="py-3 px-4">قيمة المخزون (تكلفة)</th>
                  <th className="py-3 px-4">تاريخ الصلاحية</th>
                  <th className="py-3 px-4">الحالة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {products.map((p) => {
                  const status =
                    p.stock_qty <= 0
                      ? { text: 'نافد', cls: 'text-red-400' }
                      : p.stock_qty <= p.min_stock
                      ? { text: 'مخزون منخفض', cls: 'text-amber-400' }
                      : { text: 'متوفر', cls: 'text-emerald-400' };
                  return (
                    <tr key={p.id} className="hover:bg-slate-800/30">
                      <td className="py-3 px-4 font-medium text-white">{p.name}</td>
                      <td className="py-3 px-4 font-mono-num font-bold text-white">{p.stock_qty}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-400">{p.min_stock}</td>
                      <td className="py-3 px-4 font-mono-num text-slate-300">
                        {(p.stock_qty * p.purchase_price).toFixed(2)} {currency}
                      </td>
                      <td className="py-3 px-4 font-mono-num text-xs text-slate-400">{p.expiry_date || '—'}</td>
                      <td className={`py-3 px-4 text-xs font-medium ${status.cls}`}>{status.text}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'movements' && (
        <div className="bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
          <table className="w-full text-xs text-right">
            <thead className="bg-[#0F172A] text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-3 px-4">المنتج</th>
                <th className="py-3 px-4">نوع الحركة</th>
                <th className="py-3 px-4">التغير</th>
                <th className="py-3 px-4">قبل</th>
                <th className="py-3 px-4">بعد</th>
                <th className="py-3 px-4">المرجع / الملاحظات</th>
                <th className="py-3 px-4">التاريخ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {movements.map((m) => (
                <tr key={m.id} className="hover:bg-slate-800/30">
                  <td className="py-3 px-4 font-medium text-white">{m.product_name}</td>
                  <td className="py-3 px-4 text-blue-300">{MOVEMENT_LABELS[m.movement_type] || m.movement_type}</td>
                  <td
                    className={`py-3 px-4 font-mono-num font-bold ${
                      m.quantity_delta >= 0 ? 'text-emerald-400' : 'text-red-400'
                    }`}
                    dir="ltr"
                  >
                    {m.quantity_delta >= 0 ? `+${m.quantity_delta}` : m.quantity_delta}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-slate-400">{m.before_qty}</td>
                  <td className="py-3 px-4 font-mono-num text-white">{m.after_qty}</td>
                  <td className="py-3 px-4 text-slate-400">{m.notes || m.reference_id}</td>
                  <td className="py-3 px-4 font-mono-num text-slate-500">{m.created_at.slice(0, 16)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'stocktake' && (
        <form onSubmit={handleSubmitStocktake} className="bg-[#111827] border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-bold text-white text-sm">الجرد الفعلي للمخزون وتسوية الفروقات</h3>
              <p className="text-xs text-slate-400">أدخل الكمية الفعلية الموجودة على الرفوف للمنتجات المراد تسويتها.</p>
            </div>
            <input
              type="text"
              placeholder="ملاحظات الجرد..."
              value={stocktakeNotes}
              onChange={(e) => setStocktakeNotes(e.target.value)}
              className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-xs text-white outline-none"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-right">
              <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-4">المنتج</th>
                  <th className="py-2.5 px-4">رصيد النظام</th>
                  <th className="py-2.5 px-4">الكمية الفعلية</th>
                  <th className="py-2.5 px-4">الفرق</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {products.map((p) => {
                  const val = actualCounts[p.id] ?? '';
                  const diff = val !== '' ? Number(val) - p.stock_qty : 0;
                  return (
                    <tr key={p.id}>
                      <td className="py-2.5 px-4 font-medium text-white">{p.name}</td>
                      <td className="py-2.5 px-4 font-mono-num text-slate-300">{p.stock_qty}</td>
                      <td className="py-2.5 px-4">
                        <input
                          type="number"
                          step="any"
                          placeholder={String(p.stock_qty)}
                          value={val}
                          onChange={(e) => setActualCounts({ ...actualCounts, [p.id]: e.target.value })}
                          className="w-28 px-3 py-1.5 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-white font-mono-num text-sm outline-none"
                        />
                      </td>
                      <td className="py-2.5 px-4 font-mono-num text-xs">
                        {val !== '' ? (
                          <span className={diff === 0 ? 'text-slate-400' : diff > 0 ? 'text-emerald-400' : 'text-red-400'}>
                            {diff > 0 ? `+${diff}` : diff}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingStocktake}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
            >
              {savingStocktake ? 'جاري التسوية...' : 'اعتماد الجرد وتحديث الأرصدة'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
