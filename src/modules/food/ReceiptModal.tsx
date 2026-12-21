import React from 'react';
import { Printer, X } from 'lucide-react';
import type { Sale, StoreSettings } from '../../core/types';
import {
  buildThermalReceiptHtml,
  computeSaleFinalTotal,
  formatReceiptAmount,
  formatReceiptDateParts,
  formatReceiptQty,
  getReceiptSizeSpec,
} from './thermalReceipt';

interface ReceiptModalProps {
  sale: Sale;
  settings: StoreSettings | null;
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({ sale, settings, onClose }) => {
  const currency = settings?.currency || 'د.ل';
  const spec = getReceiptSizeSpec(settings?.receipt_size);
  const { dayAndDate, timeText } = formatReceiptDateParts(sale.created_at);
  const finalTotal = computeSaleFinalTotal(sale);
  const is58 = spec.size === '58mm';

  const saleExtra = sale as Sale & { paid_amount?: number; remaining_amount?: number };
  const hasPaid = typeof saleExtra.paid_amount === 'number' && Number.isFinite(saleExtra.paid_amount);
  const hasRemaining =
    typeof saleExtra.remaining_amount === 'number' && Number.isFinite(saleExtra.remaining_amount);

  const handlePrint = async () => {
    if (window.desktopRuntime?.printSilentReceipt) {
      const receiptHtml = buildThermalReceiptHtml(sale, settings);
      await window.desktopRuntime.printSilentReceipt({
        printerName: settings?.printer_name,
        receiptSize: settings?.receipt_size,
        receiptHtml,
      });
      return;
    }
    window.print();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="bg-[#111827] border border-slate-800 rounded-2xl p-5 max-h-[92vh] overflow-y-auto scroll-clean flex flex-col items-center gap-4">
        <div className="w-full flex items-center justify-between gap-6">
          <h3 className="text-sm font-bold text-white">معاينة الفاتورة ({spec.size})</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Printable thermal/A4 receipt */}
        <div
          id="printable-receipt"
          dir="rtl"
          className={`${spec.previewClass} bg-white text-black rounded-lg shadow ${
            is58 ? 'p-2 text-[9px]' : 'p-3.5 text-[11px]'
          }`}
        >
          {/* Header: Shop Name -> Day & Date -> Time -> Invoice Number */}
          <div className="text-center border-b-2 border-black pb-2 mb-2 space-y-0.5">
            <div className={`font-extrabold leading-snug break-words ${is58 ? 'text-sm' : 'text-lg'}`}>
              {settings?.shop_name?.trim() || 'FoodSystem'}
            </div>
            <div className={is58 ? 'text-[9.5px]' : 'text-[11px]'}>{dayAndDate}</div>
            <div className={is58 ? 'text-[9.5px]' : 'text-[11px]'}>
              الساعة: <span className="font-mono-num">{timeText}</span>
            </div>
            <div className={`font-bold ${is58 ? 'text-[9.5px]' : 'text-[11px]'}`}>
              رقم الفاتورة: <span className="font-mono-num">{sale.invoice_number}</span>
            </div>
            {sale.daily_order_number !== undefined && sale.daily_order_number !== null && (
              <div className={`font-bold ${is58 ? 'text-[9.5px]' : 'text-[11px]'}`}>
                رقم الطلب اليومي: <span className="font-mono-num">#{sale.daily_order_number}</span>
              </div>
            )}
            {typeof sale.estimated_delivery_minutes === 'number' && sale.estimated_delivery_minutes > 0 && (
              <div className={is58 ? 'text-[9px]' : 'text-[10.5px]'}>
                وقت التسليم المتوقع: <span className="font-mono-num font-bold">{sale.estimated_delivery_minutes}</span> دقيقة
                {sale.is_eta_approximate ? ' (تقدير تقريبي)' : ''}
              </div>
            )}
            {sale.status === 'cancelled' && (
              <div className="inline-block mt-1 px-2 py-0.5 border border-black font-bold text-red-700">
                فاتورة ملغاة
              </div>
            )}
          </div>

          {/* Structured 4-Column Items Table */}
          <table
            className={`w-full border-collapse table-fixed border border-black ${
              is58 ? 'text-[8.5px]' : 'text-[10.5px]'
            }`}
          >
            <thead>
              <tr className="bg-slate-100 border-b-2 border-black font-extrabold">
                <th className={`${is58 ? 'w-[35%]' : 'w-[40%]'} py-1 px-1 text-right border-l border-slate-400`}>المنتجات</th>
                <th className={`${is58 ? 'w-[13%]' : 'w-[14%]'} py-1 px-0.5 text-center border-l border-slate-400 whitespace-nowrap`}>العدد</th>
                <th className={`${is58 ? 'w-[25%]' : 'w-[22%]'} py-1 px-0.5 text-center border-l border-slate-400 whitespace-nowrap`}>السعر</th>
                <th className={`${is58 ? 'w-[27%]' : 'w-[24%]'} py-1 px-0.5 text-center whitespace-nowrap`}>القيمة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-300">
              {(sale.items || []).map((item, idx) => (
                <tr key={`${item.product_id}-${idx}`}>
                  <td className="py-1 px-1 text-right font-semibold border-l border-slate-300 break-words">
                    {item.product_name}
                  </td>
                  <td className="py-1 px-0.5 text-center font-mono-num border-l border-slate-300 whitespace-nowrap">
                    {formatReceiptQty(item.quantity)}
                  </td>
                  <td className="py-1 px-0.5 text-center font-mono-num border-l border-slate-300 whitespace-nowrap">
                    {formatReceiptAmount(item.unit_price)} {currency}
                  </td>
                  <td className="py-1 px-0.5 text-center font-mono-num font-bold whitespace-nowrap">
                    {formatReceiptAmount(item.line_total)} {currency}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Highlighted Final Total Box */}
          <div className="mt-2 border-2 border-black bg-slate-50 px-2 py-1.5 text-center">
            <div className={`font-extrabold ${is58 ? 'text-[13px]' : 'text-[15px]'}`}>
              الإجمالي النهائي:{' '}
              <span className="font-mono-num">
                {formatReceiptAmount(finalTotal)} {currency}
              </span>
            </div>
            {(sale.payment_method || hasPaid || hasRemaining) && (
              <div
                className={`mt-1 pt-1 border-t border-dashed border-slate-400 flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 ${
                  is58 ? 'text-[8.5px]' : 'text-[10px]'
                }`}
              >
                {sale.payment_method && <span>طريقة الدفع: {sale.payment_method}</span>}
                {hasPaid && (
                  <span>
                    المدفوع: {formatReceiptAmount(saleExtra.paid_amount!)} {currency}
                  </span>
                )}
                {hasRemaining && (
                  <span>
                    المتبقي: {formatReceiptAmount(saleExtra.remaining_amount!)} {currency}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Standalone Centered Footer */}
          <div className={`mt-2.5 text-center font-bold ${is58 ? 'text-[10.5px]' : 'text-xs'}`}>
            نورتونا بزيارتكم
          </div>
        </div>

        <div className="w-full flex items-center gap-3">
          <button
            type="button"
            onClick={handlePrint}
            className="flex-1 flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة الإيصال</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-4 rounded-xl border border-slate-700 text-slate-300 text-sm cursor-pointer"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
