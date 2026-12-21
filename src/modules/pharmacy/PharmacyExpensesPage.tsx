import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiRequest } from '../../core/api';
import type { Expense } from '../../core/types';

interface PharmacyExpensesPageProps {
  currency: string;
}

const PHARMACY_EXPENSE_TYPES = ['تشغيلي', 'إيجار', 'رواتب صيادلة', 'كهرباء ومياه', 'نقل وتوصيل', 'صيانة', 'أخرى'];

export const PharmacyExpensesPage: React.FC<PharmacyExpensesPageProps> = ({ currency }) => {
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [title, setTitle] = useState('');
  const [expenseType, setExpenseType] = useState('تشغيلي');
  const [amount, setAmount] = useState<number>(0);
  const [expenseDate, setExpenseDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = useState('نقدي');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const loadExpenses = async () => {
    try {
      const data = await apiRequest<Expense[]>('/api/pharmacy/expenses');
      setExpenses(data);
    } catch {
      setExpenses([]);
    }
  };

  useEffect(() => {
    loadExpenses();
  }, []);

  const totalExpenses = expenses.reduce((sum, e) => sum + e.amount, 0);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/pharmacy/expenses', {
        method: 'POST',
        body: JSON.stringify({ title, expenseType, amount, expenseDate, paymentMethod, notes }),
      });
      setTitle('');
      setAmount(0);
      setNotes('');
      await loadExpenses();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    await apiRequest(`/api/pharmacy/expenses/${id}`, { method: 'DELETE' });
    await loadExpenses();
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <section className="lg:col-span-4 bg-[#111827] border border-slate-800 rounded-2xl p-5 space-y-4">
        <h2 className="font-bold text-white text-base">إضافة مصروف صيدلية جديد</h2>
        <form onSubmit={handleAdd} className="space-y-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1">اسم المصروف</label>
            <input
              type="text"
              required
              placeholder="مثال: إيجار، رواتب صيادلة، كهرباء..."
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">المبلغ</label>
              <input
                type="number"
                step="0.01"
                min={0.01}
                required
                value={amount || ''}
                onChange={(e) => setAmount(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">التاريخ</label>
              <input
                type="date"
                required
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white font-mono-num outline-none"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">نوع المصروف</label>
            <select
              value={expenseType}
              onChange={(e) => setExpenseType(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            >
              {PHARMACY_EXPENSE_TYPES.map((typeOption) => (
                <option key={typeOption} value={typeOption}>
                  {typeOption}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">طريقة الدفع</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            >
              <option value="نقدي">نقدي</option>
              <option value="بطاقة / مصرفي">بطاقة / مصرفي</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">ملاحظات (اختياري)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 focus:border-blue-500 text-sm text-white outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={saving}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-semibold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{saving ? 'جاري الحفظ...' : 'تسجيل المصروف'}</span>
          </button>
        </form>
      </section>

      <section className="lg:col-span-8 bg-[#111827] border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-slate-800 flex items-center justify-between">
          <h2 className="font-bold text-white text-sm">سجل مصروفات الصيدلية</h2>
          <span className="text-sm font-bold text-red-400 font-mono-num">
            الإجمالي: {totalExpenses.toFixed(2)} {currency}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-right">
            <thead className="bg-[#0F172A] text-slate-400 text-xs border-b border-slate-800">
              <tr>
                <th className="py-3 px-4">المصروف</th>
                <th className="py-3 px-4">نوع المصروف</th>
                <th className="py-3 px-4">المبلغ</th>
                <th className="py-3 px-4">التاريخ</th>
                <th className="py-3 px-4">طريقة الدفع</th>
                <th className="py-3 px-4">ملاحظات</th>
                <th className="py-3 px-4">حذف</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {expenses.map((exp) => (
                <tr key={exp.id} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-medium text-white">{exp.title}</td>
                  <td className="py-3 px-4 text-xs text-slate-300">{exp.expense_type || 'تشغيلي'}</td>
                  <td className="py-3 px-4 font-mono-num font-bold text-red-400">
                    {exp.amount.toFixed(2)} {currency}
                  </td>
                  <td className="py-3 px-4 font-mono-num text-xs text-slate-300">{exp.expense_date}</td>
                  <td className="py-3 px-4 text-xs text-slate-300">{exp.payment_method}</td>
                  <td className="py-3 px-4 text-xs text-slate-400">{exp.notes || '—'}</td>
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => handleDelete(exp.id)}
                      className="p-1.5 rounded bg-red-950/60 hover:bg-red-900/60 text-red-300 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {expenses.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500 text-sm">
                    لا توجد مصروفات مسجلة بعد.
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
