import { apiRequest } from './api';
import type { CashierTileBgMode, CashierTileSize, CashierVisualConfig, StoreSettings } from './types';

export const DEFAULT_CASHIER_VISUAL_CONFIG: CashierVisualConfig = {
  tileSize: 'medium',
  tileBgMode: 'default',
  tileBgImageUrl: '',
  tileBgOverlayOpacity: 58,
  cashierBgImageUrl: '',
  cashierBgOpacity: 25,
  moduleLogos: {},
};

const VALID_SIZES = new Set<CashierTileSize>(['xs', 'small', 'medium', 'large']);
const VALID_BG_MODES = new Set<CashierTileBgMode>(['default', 'product_image', 'custom_image']);

export function parseCashierVisualConfig(rawJson?: string | null): CashierVisualConfig {
  if (!rawJson || typeof rawJson !== 'string') {
    return { ...DEFAULT_CASHIER_VISUAL_CONFIG, moduleLogos: {} };
  }
  try {
    const parsed = JSON.parse(rawJson) as Partial<CashierVisualConfig> | null;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_CASHIER_VISUAL_CONFIG, moduleLogos: {} };
    }
    const tileSize =
      typeof parsed.tileSize === 'string' && VALID_SIZES.has(parsed.tileSize as CashierTileSize)
        ? (parsed.tileSize as CashierTileSize)
        : 'medium';
    const tileBgMode =
      typeof parsed.tileBgMode === 'string' && VALID_BG_MODES.has(parsed.tileBgMode as CashierTileBgMode)
        ? (parsed.tileBgMode as CashierTileBgMode)
        : 'default';
    const rawOpacity = Number(parsed.cashierBgOpacity);
    const cashierBgOpacity = Number.isFinite(rawOpacity)
      ? Math.max(5, Math.min(85, Math.round(rawOpacity)))
      : 25;
    const rawTileOverlay = Number(parsed.tileBgOverlayOpacity);
    const tileBgOverlayOpacity = Number.isFinite(rawTileOverlay)
      ? Math.max(25, Math.min(90, Math.round(rawTileOverlay)))
      : 58;

    const moduleLogos: Record<string, string> = {};
    if (parsed.moduleLogos && typeof parsed.moduleLogos === 'object' && !Array.isArray(parsed.moduleLogos)) {
      for (const [k, v] of Object.entries(parsed.moduleLogos)) {
        if (typeof v === 'string' && v.trim()) {
          moduleLogos[k] = v.trim();
        }
      }
    }

    return {
      tileSize,
      tileBgMode,
      tileBgImageUrl: typeof parsed.tileBgImageUrl === 'string' ? parsed.tileBgImageUrl.trim() : '',
      tileBgOverlayOpacity,
      cashierBgImageUrl: typeof parsed.cashierBgImageUrl === 'string' ? parsed.cashierBgImageUrl.trim() : '',
      cashierBgOpacity,
      moduleLogos,
    };
  } catch {
    return { ...DEFAULT_CASHIER_VISUAL_CONFIG, moduleLogos: {} };
  }
}

export function getVisualConfigFromSettings(settings?: StoreSettings | null): CashierVisualConfig {
  return parseCashierVisualConfig(settings?.cashier_visual_config_json);
}

export function getModuleLogoUrl(
  settings: StoreSettings | null | undefined,
  moduleCode: string
): string {
  const cfg = parseCashierVisualConfig(settings?.cashier_visual_config_json);
  return cfg.moduleLogos[moduleCode] || '';
}

export const TILE_SIZE_OPTIONS: Array<{
  value: CashierTileSize;
  label: string;
  desc: string;
  gridClass: string;
  minHeightClass: string;
  thumbHeightClass: string;
  nameClass: string;
  priceClass: string;
}> = [
  {
    value: 'xs',
    label: 'صغير جداً',
    desc: 'أكبر عدد من المربعات',
    gridClass: 'grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-9',
    minHeightClass: 'min-h-[82px]',
    thumbHeightClass: 'h-9',
    nameClass: 'text-[10.5px]',
    priceClass: 'text-[11px]',
  },
  {
    value: 'small',
    label: 'صغير',
    desc: 'مربعات مضغوطة ومرتبة',
    gridClass: 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-7 xl:grid-cols-8',
    minHeightClass: 'min-h-[98px]',
    thumbHeightClass: 'h-12',
    nameClass: 'text-[11px]',
    priceClass: 'text-xs',
  },
  {
    value: 'medium',
    label: 'متوسط',
    desc: 'الحجم المتوازن (افتراضي)',
    gridClass: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6',
    minHeightClass: 'min-h-[126px]',
    thumbHeightClass: 'h-16',
    nameClass: 'text-xs',
    priceClass: 'text-xs',
  },
  {
    value: 'large',
    label: 'كبير',
    desc: 'عرض واضح بصور أكبر',
    gridClass: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5',
    minHeightClass: 'min-h-[158px]',
    thumbHeightClass: 'h-24',
    nameClass: 'text-sm',
    priceClass: 'text-sm',
  },
];

export function getTileSizeSpec(size?: CashierTileSize | null) {
  return TILE_SIZE_OPTIONS.find((o) => o.value === size) || TILE_SIZE_OPTIONS[2];
}

export const ALLOWED_UPLOAD_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';

export function readImageFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const allowed = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.type.toLowerCase())) {
      reject(new Error('يرجى اختيار صورة بصيغة PNG أو JPG أو WEBP أو GIF فقط.'));
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error('حجم الصورة كبير جداً. الحد الأقصى هو 5 ميجابايت.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('تعذر قراءة ملف الصورة.'));
      }
    };
    reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة من الجهاز.'));
    reader.readAsDataURL(file);
  });
}

export async function uploadStoreImage(
  dataUrl: string
): Promise<{ url: string; filename: string; mime: string; sizeBytes: number }> {
  return apiRequest<{ url: string; filename: string; mime: string; sizeBytes: number }>(
    '/api/store/media/upload',
    {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    }
  );
}

export async function deleteStoreImage(url: string): Promise<void> {
  if (!url || !url.startsWith('/api/media/')) return;
  try {
    await apiRequest('/api/store/media', {
      method: 'DELETE',
      body: JSON.stringify({ url }),
    });
  } catch {
    // Non-fatal cleanup error if file was already removed
  }
}
