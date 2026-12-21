import React, { useState } from 'react';
import { DollarSign, Plus, X } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { Supplier } from '../../core/types';

interface PharmacySuppliersPageProps {
  suppliers: Supplier[];
  currency: string;
  onRefresh: () => Promise<void>;
}

export const PharmacySuppliersPage: React.FC<PharmacySuppliersPageProps> = ({
  suppliers,
  currency,
  onRefresh,
}) => {
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);
  const [form, setForm] = useState({ name: '', phone: '', address: '', notes: '' });

  const [paymentSupplier, setPaymentSupplier] = useState<Supplier | null>(null);
  const [payAmount, setPayAmount] = useState(0);
  const [payNotes, setPayNotes] = useState('');
  const [selectedSupplier, setSelectedSupplier] = useState<Supplier | null>(null);
  const [error, setError] = useState<string | null>(null);

  const totalAllDebt = suppliers.reduce((s, x) => s + x.total_debt, 0);

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      if (editing) {
        await apiRequest(`/api/pharmacy/suppliers/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(form),
        });
      } else {
        await apiRequest('/api/pharmacy/suppliers', {
          method: 'POST',
          body: JSON.stringify(form),
        });
      }
      setShowAdd(false);
      setEditing(null);
      setForm({ name: '', phone: '', address: '', notes: '' });
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ المورد.');
    }
  };

  const handlePayDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentSupplier) return;
    setError(null);
    try {
      await apiRequest(`/api/pharmacy/suppliers/${paymentSupplier.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ amount: payAmount, paymentMethod: 'نقدي', notes: payNotes }),
      });
      setPaymentSupplier(null);
      setPayAmount(0);
      setPayNotes('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدفعة.');
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="p-3 rounded-xl bg-red-950/60 border border-red-800 text-red-300 text-sm">{error}</div>
      )}

      <div className="bg-[#111827] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-xs text-slate-400">إجمالي المستحقات لشركات ومخازن الأدوية</div>
          <div className="text-2xl font-bold text-amber-300 font-mono-num">
            {totalAllDebt.toFixed(2)} {currency}
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditing(null);
            setForm({ name: '', phone: '', address: '', notes: '' });
            setShowAdd(true);
          }}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة مورد / مخزن أدوية</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 bg-[#111827] border border-slate-800 rounded-xl overflow-hidden">
          <table className="w-full text-sm text-right">
            <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
              <tr>
                <th className="py-3 px-4">المورد / الشركة</th>
                <th className="py-3 px-4">الهاتف</th>
                <th className="py-3 px-4">الرصيد المتبقي</th>
                <th className="py-3 px-4">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {suppliers.map((sup) => (
                <tr
                  key={sup.id}
                  onClick={() => setSelectedSupplier(sup)}
                  className={`hover:bg-slate-800/40 cursor-pointer ${
                    selectedSupplier?.id === sup.id ? 'bg-blue-950/30' : ''
                  }`}
                >
                  <td className="py-3 px-4">
                    <div className="font-semibold text-white">{sup.name}</div>
                    <div className="text-xs text-slate-400">{sup.address}</div>
                  </td>
                  <td className="py-3 px-4 font-mono-num text-xs text-slate-300" dir="ltr">
                    {sup.phone || '—'}
                  </td>
                  <td className="py-3 px-4 font-mono-num font-bold text-amber-300">
                    {sup.total_debt.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentSupplier(sup);
                          setPayAmount(sup.total_debt);
                        }}
                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs cursor-pointer flex items-center gap-1"
                      >
                        <DollarSign className="w-3 h-3" />
                        <span>تسديد دفعة</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditing(sup);
                          setForm({
                            name: sup.name,
                            phone: sup.phone,
                            address: sup.address,
                            notes: sup.notes,
                          });
                          setShowAdd(true);
                        }}
                        className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
                      >
                        تعديل
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {suppliers.length === 0 && (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-slate-500 text-sm">
                    لا يوجد موردو أدوية مسجلون بعد.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="lg:col-span-5 bg-[#111827] border border-slate-800 rounded-xl p-4 space-y-4">
          {selectedSupplier ? (
            <>
              <div className="border-b border-slate-800 pb-3">
                <h3 className="font-bold text-white">{selectedSupplier.name}</h3>
                <div className="text-xs text-amber-300 font-mono-num mt-1">
                  المتبقي: {selectedSupplier.total_debt.toFixed(2)} {currency}
                </div>
              </div>
              <div>
                <h4 className="text-xs font-semibold text-slate-300 mb-2">فواتير المورد</h4>
                <div className="space-y-1.5 max-h-40 overflow-y-auto scroll-clean text-xs">
                  {(selectedSupplier.purchases || []).map((pu) => (
                    <div key={pu.id} className="p-2 rounded bg-[#0B1120] border border-slate-800 flex justify-between">
                      <span className="font-mono-num text-white">{pu.invoice_number}</span>
                      <span className="font-mono-num text-slate-300">إجمالي: {pu.total_amount}</span>
                      <span className="font-mono-num text-amber-300">متبقي: {pu.remaining_amount}</span>
                    </div>
                  ))}
                  {(selectedSupplier.purchases || []).length === 0 && (
                    <div className="text-slate-500">لا توجد فواتير مسجلة.</div>
                  )}
                </div>
              </div>
              <div>
                <h4 className="text-xs font-semibold text-slate-300 mb-2">سجل الدفعات المسددة</h4>
                <div className="space-y-1.5 max-h-40 overflow-y-auto scroll-clean text-xs">
                  {(selectedSupplier.payments || []).map((pay) => (
                    <div key={pay.id} className="p-2 rounded bg-[#0B1120] border border-slate-800 flex justify-between">
                      <span className="font-mono-num text-emerald-400">
                        {pay.amount.toFixed(2)} {currency}
                      </span>
                      <span className="text-slate-400">{pay.notes || 'دفعة حساب'}</span>
                      <span className="font-mono-num text-slate-500">{pay.created_at.slice(0, 10)}</span>
                    </div>
                  ))}
                  {(selectedSupplier.payments || []).length === 0 && (
                    <div className="text-slate-500">لا توجد دفعات مسجلة.</div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-xs text-slate-500">
              اختر مورداً لعرض فواتيره ودفعاته.
            </div>
          )}
        </div>
      </div>

      {showAdd && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#111827] border border-slate-700 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white">{editing ? 'تعديل المورد' : 'إضافة مورد جديد'}</h3>
              <button type="button" onClick={() => setShowAdd(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveSupplier} className="space-y-3">
              <input
                type="text"
                required
                placeholder="اسم المورد أو مخزن الأدوية"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              />
              <input
                type="text"
                placeholder="رقم الهاتف"
                dir="ltr"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white text-left font-mono-num outline-none"
              />
              <input
                type="text"
                placeholder="العنوان"
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
              >
                حفظ المورد
              </button>
            </form>
          </div>
        </div>
      )}

      {paymentSupplier && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#111827] border border-slate-700 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-white">تسجيل دفعة للمورد: {paymentSupplier.name}</h3>
              <button type="button" onClick={() => setPaymentSupplier(null)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handlePayDebt} className="space-y-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">المبلغ المدفوع</label>
                <input
                  type="number"
                  step="0.01"
                  min={0.01}
                  required
                  value={payAmount}
                  onChange={(e) => setPayAmount(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
                />
              </div>
              <input
                type="text"
                placeholder="ملاحظات (اختياري)"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
              />
              <button
                type="submit"
                className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold cursor-pointer"
              >
                تأكيد الدفعة
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
