import React, { useMemo, useState } from 'react';
import { CheckCircle2, ChefHat, Clock, Flame, PackageCheck, RefreshCw } from 'lucide-react';
import type { RestaurantOrder, RestaurantOrderStatus } from '../../core/types';
import { formatReceiptQty } from '../food/thermalReceipt';

interface ChefKitchenScreenProps {
  orders: RestaurantOrder[];
  currentUserId: number;
  currentUserRole: string;
  onUpdateStatus: (orderId: number, status: RestaurantOrderStatus) => Promise<void>;
  onRefresh: () => Promise<void>;
}

const STATUS_META: Record<RestaurantOrderStatus, { label: string; badge: string }> = {
  new: { label: 'طلب جديد', badge: 'bg-blue-600/20 border-blue-500/70 text-blue-300' },
  preparing: { label: 'قيد التجهيز', badge: 'bg-amber-600/20 border-amber-500/70 text-amber-300' },
  ready: { label: 'تم التجهيز', badge: 'bg-emerald-600/20 border-emerald-500/70 text-emerald-300' },
  delivered: { label: 'تم تسليم الطلب', badge: 'bg-slate-800 border-slate-700 text-slate-400' },
};

const fmtTime = (iso: string | null) => {
  if (!iso) return '—';
  const normalized = iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z';
  const d = new Date(normalized);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('ar-LY', { hour: '2-digit', minute: '2-digit' });
};

export const ChefKitchenScreen: React.FC<ChefKitchenScreenProps> = ({
  orders,
  currentUserId,
  currentUserRole,
  onUpdateStatus,
  onRefresh,
}) => {
  const [filter, setFilter] = useState<'active' | RestaurantOrderStatus>('active');
  const [onlyMine, setOnlyMine] = useState(currentUserRole === 'chef');
  const [busyId, setBusyId] = useState<number | null>(null);

  const visibleOrders = useMemo(() => {
    return orders.filter((o) => {
      if (onlyMine && o.assigned_chef_id && o.assigned_chef_id !== currentUserId) {
        return false;
      }
      if (filter === 'active') return o.status === 'new' || o.status === 'preparing';
      return o.status === filter;
    });
  }, [orders, filter, onlyMine, currentUserId]);

  const counts = useMemo(
    () => ({
      new: orders.filter((o) => o.status === 'new').length,
      preparing: orders.filter((o) => o.status === 'preparing').length,
      ready: orders.filter((o) => o.status === 'ready').length,
      delivered: orders.filter((o) => o.status === 'delivered').length,
    }),
    [orders]
  );

  const handleTransition = async (orderId: number, status: RestaurantOrderStatus) => {
    setBusyId(orderId);
    try {
      await onUpdateStatus(orderId, status);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-[#111827] border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-600/20 border border-amber-500/40 flex items-center justify-center">
            <ChefHat className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-white">شاشة الشيف وتجهيز الطلبات (تحديث مباشر)</h2>
            <p className="text-xs text-slate-400">
              تصل الطلبات الجديدة فوراً من الكاشير دون الحاجة لتحديث الصفحة يدوياً.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {currentUserRole === 'chef' && (
            <button
              type="button"
              onClick={() => setOnlyMine((v) => !v)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer border ${
                onlyMine
                  ? 'bg-blue-600/20 border-blue-500 text-blue-300'
                  : 'bg-[#0B1120] border-slate-700 text-slate-300'
              }`}
            >
              {onlyMine ? 'طلباتي فقط' : 'جميع طلبات المطبخ'}
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* Status Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {([
          ['active', `النشطة (${counts.new + counts.preparing})`],
          ['new', `طلب جديد (${counts.new})`],
          ['preparing', `قيد التجهيز (${counts.preparing})`],
          ['ready', `تم التجهيز (${counts.ready})`],
          ['delivered', `تم التسليم (${counts.delivered})`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`px-4 py-2 rounded-xl text-xs font-bold cursor-pointer border transition-colors ${
              filter === key
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-[#111827] border-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {visibleOrders.length === 0 ? (
        <div className="bg-[#111827] border border-slate-800 rounded-2xl py-16 text-center text-slate-400 space-y-2">
          <ChefHat className="w-10 h-10 text-slate-600 mx-auto" />
          <div className="text-sm font-semibold">لا توجد طلبات في هذا القسم حالياً.</div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visibleOrders.map((order) => {
            const meta = STATUS_META[order.status] || STATUS_META.new;
            const busy = busyId === order.id;
            return (
              <div
                key={order.id}
                className={`bg-[#111827] border rounded-2xl p-4 flex flex-col gap-3 ${
                  order.status === 'new'
                    ? 'border-blue-500/70'
                    : order.status === 'preparing'
                    ? 'border-amber-500/70'
                    : order.status === 'ready'
                    ? 'border-emerald-500/70'
                    : 'border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2.5">
                  <div>
                    <div className="text-lg font-black text-white font-mono-num">
                      {order.order_number}
                      {order.table_or_label && (
                        <span className="text-xs font-bold text-amber-300 mr-2">
                          · {order.table_or_label}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400 flex items-center gap-2 mt-0.5">
                      <Clock className="w-3 h-3" />
                      <span>أُرسل: {fmtTime(order.created_at)}</span>
                      {order.completed_at && <span>· اكتمل: {fmtTime(order.completed_at)}</span>}
                    </div>
                  </div>
                  <span className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold ${meta.badge}`}>
                    {meta.label}
                  </span>
                </div>

                <div className="space-y-1.5 flex-1">
                  {order.items.map((it, idx) => (
                    <div
                      key={`${order.id}-${idx}`}
                      className="p-2.5 rounded-xl bg-[#0B1120] border border-slate-800/90 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-bold text-white">{it.product_name}</span>
                        <span className="px-2 py-0.5 rounded bg-blue-600/25 text-blue-300 font-mono-num font-black text-xs">
                          ×{formatReceiptQty(it.quantity)}
                        </span>
                      </div>
                      {it.notes && (
                        <div className="text-xs text-amber-300 bg-amber-950/40 px-2 py-1 rounded">
                          ملاحظة: {it.notes}
                        </div>
                      )}
                    </div>
                  ))}
                  {order.notes && (
                    <div className="p-2 rounded-lg bg-amber-950/40 border border-amber-700/50 text-xs text-amber-200">
                      ملاحظات الطلب: {order.notes}
                    </div>
                  )}
                </div>

                <div className="text-[11px] text-slate-400 flex items-center justify-between pt-1">
                  <span>الشيف: {order.assigned_chef_name || 'غير محدد'}</span>
                  <span>الكاشير: {order.cashier_name || '—'}</span>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  {order.status === 'new' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleTransition(order.id, 'preparing')}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
                    >
                      <Flame className="w-4 h-4" />
                      <span>بدء التجهيز</span>
                    </button>
                  )}
                  {(order.status === 'new' || order.status === 'preparing') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleTransition(order.id, 'ready')}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-black cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>تم التجهيز</span>
                    </button>
                  )}
                  {order.status === 'ready' && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleTransition(order.id, 'delivered')}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
                    >
                      <PackageCheck className="w-4 h-4" />
                      <span>تم تسليم الطلب</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
