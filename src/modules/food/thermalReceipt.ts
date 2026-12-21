import type { Sale, StoreSettings } from '../../core/types';

export type ReceiptPaperSize = '58mm' | '80mm' | 'A4';

export interface ReceiptSizeSpec {
  size: ReceiptPaperSize;
  cssWidth: string;
  previewClass: string;
  pageCss: string;
  isNarrow: boolean;
}

export function getReceiptSizeSpec(receiptSize?: string | null): ReceiptSizeSpec {
  if (receiptSize === '58mm') {
    return {
      size: '58mm',
      cssWidth: '54mm',
      previewClass: 'w-[58mm] max-w-full',
      pageCss: '@page { size: 58mm auto; margin: 0; }',
      isNarrow: true,
    };
  }
  if (receiptSize === 'A4') {
    return {
      size: 'A4',
      cssWidth: '180mm',
      previewClass: 'w-full max-w-xl',
      pageCss: '@page { size: A4; margin: 10mm; }',
      isNarrow: false,
    };
  }
  return {
    size: '80mm',
    cssWidth: '76mm',
    previewClass: 'w-[80mm] max-w-full',
    pageCss: '@page { size: 80mm auto; margin: 0; }',
    isNarrow: false,
  };
}

export function parseSaleCreatedAt(createdAt?: string | null): Date {
  if (!createdAt) return new Date();
  const trimmed = createdAt.trim();
  // SQLite datetime('now') produces 'YYYY-MM-DD HH:MM:SS' in UTC without Z
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    const utcDate = new Date(`${trimmed.replace(' ', 'T')}Z`);
    if (!Number.isNaN(utcDate.getTime())) return utcDate;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

export function formatReceiptDateParts(createdAt?: string | null): {
  dayAndDate: string;
  timeText: string;
} {
  const dt = parseSaleCreatedAt(createdAt);

  const weekday = new Intl.DateTimeFormat('ar-LY', { weekday: 'long' }).format(dt);
  const year = dt.getFullYear();
  const month = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');

  const hours24 = dt.getHours();
  const period = hours24 >= 12 ? 'م' : 'ص';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const minutes = String(dt.getMinutes()).padStart(2, '0');

  return {
    dayAndDate: `${weekday} ${year}/${month}/${day}`,
    timeText: `${String(hours12).padStart(2, '0')}:${minutes} ${period}`,
  };
}

export function formatReceiptQty(qty: number): string {
  const num = Number(qty) || 0;
  return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(3)));
}

export function formatReceiptAmount(amount: number): string {
  const num = Number(amount) || 0;
  const rounded = Math.round(num * 100) / 100;
  return Math.abs(rounded - Math.round(rounded)) < 0.005
    ? String(Math.round(rounded))
    : rounded.toFixed(2);
}

export function computeSaleFinalTotal(sale: Sale): number {
  if (Array.isArray(sale.items) && sale.items.length > 0) {
    const itemsSum = sale.items.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
    if (Number.isFinite(itemsSum)) {
      return Number(itemsSum.toFixed(2));
    }
  }
  return Number(sale.total_amount || 0);
}

export function escapeReceiptHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildThermalReceiptHtml(sale: Sale, settings: StoreSettings | null): string {
  const spec = getReceiptSizeSpec(settings?.receipt_size);
  const currency = escapeReceiptHtml(settings?.currency || 'د.ل');
  const shopName = escapeReceiptHtml(settings?.shop_name?.trim() || 'FoodSystem');
  const { dayAndDate, timeText } = formatReceiptDateParts(sale.created_at);
  const finalTotal = computeSaleFinalTotal(sale);

  const items = Array.isArray(sale.items) ? sale.items : [];
  const rowsHtml = items
    .map((item) => {
      const name = escapeReceiptHtml(item.product_name || '');
      const qty = escapeReceiptHtml(formatReceiptQty(item.quantity));
      const unitPrice = escapeReceiptHtml(formatReceiptAmount(item.unit_price));
      const lineTotal = escapeReceiptHtml(formatReceiptAmount(item.line_total));
      return `
      <tr>
        <td class="col-name">${name}</td>
        <td class="col-qty mono">${qty}</td>
        <td class="col-price mono">${unitPrice} ${currency}</td>
        <td class="col-total mono">${lineTotal} ${currency}</td>
      </tr>`;
    })
    .join('');

  const saleExtra = sale as Sale & { paid_amount?: number; remaining_amount?: number };
  const hasPaid = typeof saleExtra.paid_amount === 'number' && Number.isFinite(saleExtra.paid_amount);
  const hasRemaining =
    typeof saleExtra.remaining_amount === 'number' && Number.isFinite(saleExtra.remaining_amount);

  const paymentMetaParts: string[] = [];
  if (sale.payment_method) {
    paymentMetaParts.push(`طريقة الدفع: ${escapeReceiptHtml(sale.payment_method)}`);
  }
  if (hasPaid) {
    paymentMetaParts.push(
      `المدفوع: ${escapeReceiptHtml(formatReceiptAmount(saleExtra.paid_amount!))} ${currency}`
    );
  }
  if (hasRemaining) {
    paymentMetaParts.push(
      `المتبقي: ${escapeReceiptHtml(formatReceiptAmount(saleExtra.remaining_amount!))} ${currency}`
    );
  }

  const paymentInfoHtml =
    paymentMetaParts.length > 0
      ? `<div class="payment-meta">${paymentMetaParts.join(' &nbsp;|&nbsp; ')}</div>`
      : '';

  const cancelledHtml =
    sale.status === 'cancelled'
      ? `<div class="cancelled-badge">فاتورة ملغاة</div>`
      : '';

  const dailyOrderHtml =
    sale.daily_order_number !== undefined && sale.daily_order_number !== null
      ? `<div class="header-line invoice-no">رقم الطلب اليومي: <span class="mono">#${escapeReceiptHtml(String(sale.daily_order_number))}</span></div>`
      : '';

  const etaHtml =
    typeof sale.estimated_delivery_minutes === 'number' && sale.estimated_delivery_minutes > 0
      ? `<div class="header-line">وقت التسليم المتوقع: <span class="mono">${escapeReceiptHtml(String(sale.estimated_delivery_minutes))}</span> دقيقة${sale.is_eta_approximate ? ' (تقدير تقريبي)' : ''}</div>`
      : '';

  const is58 = spec.size === '58mm';
  const isA4 = spec.size === 'A4';

  const bodyPadding = is58 ? '2.5mm 2mm' : isA4 ? '8mm' : '3.5mm 3mm';
  const shopFontSize = is58 ? '14px' : isA4 ? '20px' : '17px';
  const metaFontSize = is58 ? '9.5px' : isA4 ? '13px' : '11px';
  const tableFontSize = is58 ? '8.5px' : isA4 ? '12.5px' : '10.5px';
  const cellPad = is58 ? '3px 2px' : isA4 ? '6px 6px' : '4px 3px';
  const totalFontSize = is58 ? '13px' : isA4 ? '17px' : '15px';
  const footerFontSize = is58 ? '10.5px' : isA4 ? '14px' : '12px';

  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="UTF-8" />
<style>
  ${spec.pageCss}
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #fff;
    color: #000;
    direction: rtl;
    height: auto;
    overflow: visible;
  }
  body {
    font-family: "IBM Plex Sans Arabic", Tahoma, Arial, sans-serif;
    width: 100%;
    max-width: ${spec.cssWidth};
    margin: 0 auto;
    padding: ${bodyPadding};
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .receipt-header {
    text-align: center;
    border-bottom: 1.5px solid #000;
    padding-bottom: ${is58 ? '5px' : '7px'};
    margin-bottom: ${is58 ? '6px' : '8px'};
  }
  .shop-name {
    font-size: ${shopFontSize};
    font-weight: 800;
    line-height: 1.3;
    margin-bottom: 4px;
    word-break: break-word;
  }
  .header-line {
    font-size: ${metaFontSize};
    line-height: 1.5;
    color: #111;
  }
  .invoice-no {
    font-weight: 700;
    margin-top: 1px;
  }
  .cancelled-badge {
    margin-top: 4px;
    font-size: ${metaFontSize};
    font-weight: 800;
    border: 1px solid #000;
    display: inline-block;
    padding: 1px 6px;
  }
  table.items-table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    font-size: ${tableFontSize};
    border: 1px solid #000;
  }
  table.items-table thead th {
    background: #f3f4f6;
    font-weight: 800;
    border-bottom: 1.5px solid #000;
    border-left: 1px solid #9ca3af;
    padding: ${cellPad};
    text-align: center;
    white-space: nowrap;
  }
  table.items-table thead th:first-child {
    text-align: right;
  }
  table.items-table thead th:last-child {
    border-left: none;
  }
  table.items-table tbody td {
    padding: ${cellPad};
    border-bottom: 1px solid #d1d5db;
    border-left: 1px solid #d1d5db;
    vertical-align: middle;
    line-height: 1.35;
  }
  table.items-table tbody td:last-child {
    border-left: none;
  }
  table.items-table tbody tr:last-child td {
    border-bottom: none;
  }
  .col-name {
    width: ${is58 ? '35%' : '40%'};
    text-align: right;
    font-weight: 600;
    white-space: normal;
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  .col-qty {
    width: ${is58 ? '13%' : '14%'};
    text-align: center;
    white-space: nowrap;
  }
  .col-price {
    width: ${is58 ? '25%' : '22%'};
    text-align: center;
    white-space: nowrap;
  }
  .col-total {
    width: ${is58 ? '27%' : '24%'};
    text-align: center;
    font-weight: 700;
    white-space: nowrap;
  }
  .mono {
    font-variant-numeric: tabular-nums;
  }
  .total-box {
    margin-top: ${is58 ? '6px' : '8px'};
    border: 2px solid #000;
    background: #f9fafb;
    padding: ${is58 ? '5px 6px' : '7px 8px'};
    text-align: center;
  }
  .total-main {
    font-size: ${totalFontSize};
    font-weight: 800;
    line-height: 1.4;
  }
  .payment-meta {
    margin-top: 3px;
    padding-top: 3px;
    border-top: 1px dashed #6b7280;
    font-size: ${is58 ? '8.5px' : '10px'};
    color: #111;
  }
  .receipt-footer {
    margin-top: ${is58 ? '8px' : '10px'};
    text-align: center;
    font-size: ${footerFontSize};
    font-weight: 700;
    line-height: 1.4;
  }
</style>
</head>
<body>
  <div class="receipt-header">
    <div class="shop-name">${shopName}</div>
    <div class="header-line">${escapeReceiptHtml(dayAndDate)}</div>
    <div class="header-line">الساعة: <span class="mono">${escapeReceiptHtml(timeText)}</span></div>
    <div class="header-line invoice-no">رقم الفاتورة: <span class="mono">${escapeReceiptHtml(sale.invoice_number)}</span></div>
    ${dailyOrderHtml}
    ${etaHtml}
    ${cancelledHtml}
  </div>

  <table class="items-table">
    <thead>
      <tr>
        <th class="col-name">المنتجات</th>
        <th class="col-qty">العدد</th>
        <th class="col-price">السعر</th>
        <th class="col-total">القيمة</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>

  <div class="total-box">
    <div class="total-main">الإجمالي النهائي: <span class="mono">${escapeReceiptHtml(formatReceiptAmount(finalTotal))} ${currency}</span></div>
    ${paymentInfoHtml}
  </div>

  <div class="receipt-footer">نورتونا بزيارتكم</div>
</body>
</html>`;
}
