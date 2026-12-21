// Pure ISO/IEC 15417 Code 128 SVG Encoder & Thermal Label Print Builder
// Zero external dependencies; renders crisp vector SVG bars scannable by hardware USB/laser scanners.

const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', // 0-9
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', // 10-19
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', // 20-29
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', // 30-39
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', // 40-49
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', // 50-59
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', // 60-69
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', // 70-79
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', // 80-89
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', // 90-99
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112', // 100-106 (103=StartA, 104=StartB, 105=StartC, 106=Stop)
];

function encodeCode128Values(rawInput: string): number[] {
  const safeText = (rawInput || '').replace(/[^\x20-\x7E]/g, '').trim() || '000000';
  const values: number[] = [];

  // Use Code 128C if purely digits with even length >= 4 for tighter compact bars
  if (/^\d{4,}$/.test(safeText) && safeText.length % 2 === 0) {
    values.push(105); // Start C
    for (let i = 0; i < safeText.length; i += 2) {
      values.push(Number(safeText.slice(i, i + 2)));
    }
  } else {
    values.push(104); // Start B
    for (let i = 0; i < safeText.length; i++) {
      const code = safeText.charCodeAt(i);
      values.push(Math.max(0, Math.min(94, code - 32)));
    }
  }

  let checksum = values[0];
  for (let i = 1; i < values.length; i++) {
    checksum += values[i] * i;
  }
  values.push(checksum % 103);
  values.push(106); // Stop
  return values;
}

export function buildCode128Bars(rawValue: string): {
  totalModules: number;
  bars: Array<{ x: number; w: number }>;
  normalizedValue: string;
} {
  const normalizedValue = (rawValue || '').replace(/[^\x20-\x7E]/g, '').trim() || '000000';
  const codes = encodeCode128Values(normalizedValue);
  const quietZone = 10;
  let cursor = quietZone;
  const bars: Array<{ x: number; w: number }> = [];

  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code] || CODE128_PATTERNS[0];
    for (let i = 0; i < pattern.length; i++) {
      const width = Number(pattern[i]);
      if (i % 2 === 0) {
        bars.push({ x: cursor, w: width });
      }
      cursor += width;
    }
  }

  return {
    totalModules: cursor + quietZone,
    bars,
    normalizedValue,
  };
}

export function renderCode128SvgMarkup(
  rawValue: string,
  options?: { height?: number; className?: string }
): string {
  const { totalModules, bars } = buildCode128Bars(rawValue);
  const height = options?.height ?? 48;
  const rects = bars
    .map((b) => `<rect x="${b.x}" y="0" width="${b.w}" height="${height}" fill="#000000" />`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalModules} ${height}" preserveAspectRatio="none" style="width:100%;height:100%;display:block;background:#ffffff;shape-rendering:crispEdges;">${rects}</svg>`;
}

export interface LabelDimensionsMm {
  widthMm: number;
  heightMm: number;
  label: string;
}

export const LABEL_SIZE_SPECS: Record<string, LabelDimensionsMm> = {
  '38x25mm': { widthMm: 38, heightMm: 25, label: '38 × 25 مم' },
  '40x30mm': { widthMm: 40, heightMm: 30, label: '40 × 30 مم' },
  '50x30mm': { widthMm: 50, heightMm: 30, label: '50 × 30 مم' },
  '58x40mm': { widthMm: 58, heightMm: 40, label: '58 × 40 مم' },
  '60x40mm': { widthMm: 60, heightMm: 40, label: '60 × 40 مم' },
};

export interface LabelRenderConfig {
  label_size: string;
  show_shop_name: boolean | number;
  show_product_name: boolean | number;
  show_price: boolean | number;
  show_barcode_image: boolean | number;
  show_barcode_text: boolean | number;
  show_extra_info: boolean | number;
  extra_info_text?: string;
  elements_order: string[];
}

export interface LabelItemData {
  shopName: string;
  productName: string;
  price: number;
  currency: string;
  barcode: string;
  extraInfo?: string;
}

function escHtml(v: string): string {
  return String(v || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildSingleBarcodeLabelHtml(cfg: LabelRenderConfig, item: LabelItemData): string {
  const spec = LABEL_SIZE_SPECS[cfg.label_size] || LABEL_SIZE_SPECS['50x30mm'];
  const compact = spec.widthMm <= 40;
  const order = cfg.elements_order?.length
    ? cfg.elements_order
    : ['shop_name', 'product_name', 'price', 'barcode', 'extra_info'];

  const blocks: string[] = [];
  for (const key of order) {
    if (key === 'shop_name' && cfg.show_shop_name) {
      blocks.push(
        `<div style="font-size:${compact ? '8px' : '9.5px'};font-weight:700;color:#111;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(item.shopName)}</div>`
      );
    } else if (key === 'product_name' && cfg.show_product_name) {
      blocks.push(
        `<div style="font-size:${compact ? '9.5px' : '11px'};font-weight:800;color:#000;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(item.productName)}</div>`
      );
    } else if (key === 'price' && cfg.show_price) {
      blocks.push(
        `<div style="font-size:${compact ? '10px' : '12px'};font-weight:900;color:#000;font-family:'IBM Plex Mono',monospace;direction:ltr;">${Number(item.price || 0).toFixed(2)} ${escHtml(item.currency)}</div>`
      );
    } else if (key === 'barcode' && (cfg.show_barcode_image || cfg.show_barcode_text)) {
      const svg = cfg.show_barcode_image
        ? `<div style="width:94%;height:${compact ? '24px' : '30px'};margin:0 auto;">${renderCode128SvgMarkup(item.barcode, { height: 38 })}</div>`
        : '';
      const txt = cfg.show_barcode_text
        ? `<div style="font-size:${compact ? '7.5px' : '9px'};font-weight:700;color:#000;font-family:'IBM Plex Mono',monospace;letter-spacing:0.5px;direction:ltr;margin-top:1px;">${escHtml(item.barcode)}</div>`
        : '';
      blocks.push(`<div style="width:100%;display:flex;flex-direction:column;align-items:center;">${svg}${txt}</div>`);
    } else if (key === 'extra_info' && cfg.show_extra_info) {
      const infoText = (item.extraInfo || cfg.extra_info_text || '').trim();
      if (infoText) {
        blocks.push(
          `<div style="font-size:${compact ? '7.5px' : '8.5px'};color:#222;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(infoText)}</div>`
        );
      }
    }
  }

  return `
    <div style="width:${spec.widthMm}mm;height:${spec.heightMm}mm;box-sizing:border-box;padding:${compact ? '1.5mm 2mm' : '2mm 2.5mm'};background:#fff;color:#000;display:flex;flex-direction:column;justify-content:space-between;align-items:center;text-align:center;page-break-after:always;overflow:hidden;font-family:'IBM Plex Sans Arabic',Arial,sans-serif;" dir="rtl">
      ${blocks.join('')}
    </div>
  `;
}

export function buildBarcodeLabelsDocumentHtml(
  cfg: LabelRenderConfig,
  item: LabelItemData,
  copies = 1
): string {
  const spec = LABEL_SIZE_SPECS[cfg.label_size] || LABEL_SIZE_SPECS['50x30mm'];
  const count = Math.max(1, Math.min(200, Math.floor(copies)));
  const single = buildSingleBarcodeLabelHtml(cfg, item);
  const pages = Array.from({ length: count }, () => single).join('\n');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<style>
  @page { size: ${spec.widthMm}mm ${spec.heightMm}mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { background: #ffffff; color: #000000; width: ${spec.widthMm}mm; }
</style>
</head>
<body>${pages}</body>
</html>`;
}
