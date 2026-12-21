import type { ManualPanelPosition, ManualPanelSize, StoreSettings } from './types';

export type NormalizedCashierPanelSize = 'compact' | 'medium' | 'large';

export interface CashierLayoutPreference {
  position: ManualPanelPosition;
  size: NormalizedCashierPanelSize;
}

export type CashierLayoutMap = Record<string, CashierLayoutPreference>;

const STORAGE_PREFIX = 'fs_cashier_layout_v1';

export function normalizePanelPosition(
  pos: unknown,
  fallback: ManualPanelPosition = 'bottom'
): ManualPanelPosition {
  if (pos === 'left' || pos === 'right' || pos === 'bottom') return pos;
  return fallback;
}

export function normalizePanelSize(
  size: unknown,
  fallback: NormalizedCashierPanelSize = 'medium'
): NormalizedCashierPanelSize {
  if (size === 'compact' || size === 'medium' || size === 'large') return size;
  // Legacy 'fullscreen' used to hide the invoice; treat it as 50/50 'large' so the invoice always stays visible.
  if (size === 'fullscreen') return 'large';
  return fallback;
}

export function getLayoutStorageKey(systemType: string, themeId?: string): string {
  const sys = (systemType || 'food').trim().toLowerCase();
  const theme = (themeId || 'navy_blue').trim().toLowerCase();
  return `${sys}:${theme}`;
}

export function getDefaultLayoutForModule(systemType: string): CashierLayoutPreference {
  const sys = (systemType || 'food').trim().toLowerCase();
  if (sys === 'clothing') {
    return { position: 'left', size: 'compact' };
  }
  return { position: 'bottom', size: 'medium' };
}

export function parseCashierLayoutMap(raw: unknown): CashierLayoutMap {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: CashierLayoutMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const item = v as { position?: unknown; size?: unknown };
      out[k] = {
        position: normalizePanelPosition(item.position, 'bottom'),
        size: normalizePanelSize(item.size, 'medium'),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function readLocalLayoutCache(
  storeId: number | undefined,
  layoutKey: string
): CashierLayoutPreference | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}:${storeId ?? 0}:${layoutKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { position?: unknown; size?: unknown };
    return {
      position: normalizePanelPosition(parsed.position, 'bottom'),
      size: normalizePanelSize(parsed.size, 'medium'),
    };
  } catch {
    return null;
  }
}

export function writeLocalLayoutCache(
  storeId: number | undefined,
  systemType: string,
  themeId: string | undefined,
  pref: CashierLayoutPreference
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const layoutKey = getLayoutStorageKey(systemType, themeId);
    window.localStorage.setItem(
      `${STORAGE_PREFIX}:${storeId ?? 0}:${layoutKey}`,
      JSON.stringify({
        position: normalizePanelPosition(pref.position),
        size: normalizePanelSize(pref.size),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function resolveCashierLayout(
  settings: StoreSettings | null | undefined,
  systemType: string,
  themeId?: string
): CashierLayoutPreference {
  const effectiveTheme = themeId || settings?.theme_id || 'navy_blue';
  const layoutKey = getLayoutStorageKey(systemType, effectiveTheme);
  const sysKey = (systemType || 'food').trim().toLowerCase();
  const map = parseCashierLayoutMap(settings?.cashier_layouts_json);

  if (map[layoutKey]) {
    return map[layoutKey];
  }
  if (map[sysKey]) {
    return map[sysKey];
  }

  const cached = readLocalLayoutCache(settings?.store_id, layoutKey);
  if (cached) {
    return cached;
  }

  const moduleDefault = getDefaultLayoutForModule(systemType);
  if (settings?.manual_panel_position || settings?.manual_panel_size) {
    // For clothing, keep its natural left/compact default if the store only has the untouched food default.
    const isUntouchedFoodDefault =
      sysKey === 'clothing' &&
      settings?.manual_panel_position === 'bottom' &&
      (!settings?.manual_panel_size || settings?.manual_panel_size === 'medium') &&
      Object.keys(map).length === 0;
    if (isUntouchedFoodDefault) {
      return moduleDefault;
    }
    return {
      position: normalizePanelPosition(settings?.manual_panel_position, moduleDefault.position),
      size: normalizePanelSize(settings?.manual_panel_size, moduleDefault.size),
    };
  }

  return moduleDefault;
}

export function buildCashierLayoutPatch(
  settings: StoreSettings | null | undefined,
  systemType: string,
  themeId: string | undefined,
  next: CashierLayoutPreference
): {
  manual_panel_position: ManualPanelPosition;
  manual_panel_size: ManualPanelSize;
  cashier_layouts_json: string;
} {
  const effectiveTheme = themeId || settings?.theme_id || 'navy_blue';
  const layoutKey = getLayoutStorageKey(systemType, effectiveTheme);
  const currentMap = parseCashierLayoutMap(settings?.cashier_layouts_json);
  const normalized: CashierLayoutPreference = {
    position: normalizePanelPosition(next.position),
    size: normalizePanelSize(next.size),
  };
  currentMap[layoutKey] = normalized;
  return {
    manual_panel_position: normalized.position,
    manual_panel_size: normalized.size,
    cashier_layouts_json: JSON.stringify(currentMap),
  };
}

export interface CashierLayoutClasses {
  isSideLayout: boolean;
  /** Container uses explicit LTR flex ordering so 'left' is always physically LEFT and 'right' is always physically RIGHT. */
  containerDir: 'ltr' | 'rtl';
  containerClass: string;
  invoiceSectionClass: string;
  productsSectionClass: string;
  productsGridClass: string;
}

export function getCashierLayoutClasses(
  position: ManualPanelPosition,
  rawSize: ManualPanelSize | NormalizedCashierPanelSize
): CashierLayoutClasses {
  const size = normalizePanelSize(rawSize, 'medium');
  const isSideLayout = position === 'left' || position === 'right';

  if (isSideLayout) {
    // Explicit LTR container ensures physical screen placement matches the Arabic labels:
    // - position === 'left'  => Products panel physically LEFT (order-1), Invoice panel physically RIGHT (order-2).
    // - position === 'right' => Invoice panel physically LEFT (order-1), Products panel physically RIGHT (order-2).
    const productsOrder = position === 'left' ? 'lg:order-1 order-2' : 'lg:order-2 order-2';
    const invoiceOrder = position === 'left' ? 'lg:order-2 order-1' : 'lg:order-1 order-1';

    let productsWidthClass = 'w-full lg:w-[40%] lg:shrink-0 min-w-0';
    let invoiceWidthClass = 'w-full lg:flex-1 min-w-0';
    let productsGridClass = 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3';

    if (size === 'compact') {
      productsWidthClass = 'w-full lg:w-[30%] lg:min-w-[260px] lg:max-w-[360px] lg:shrink-0 min-w-0';
      invoiceWidthClass = 'w-full lg:flex-1 min-w-0';
      productsGridClass = 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-2';
    } else if (size === 'large') {
      // Exact 50% / 50% split on desktop; stacked cleanly on narrow viewports with invoice always visible.
      productsWidthClass = 'w-full lg:w-1/2 lg:flex-1 lg:basis-0 min-w-0';
      invoiceWidthClass = 'w-full lg:w-1/2 lg:flex-1 lg:basis-0 min-w-0';
      productsGridClass = 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4';
    }

    return {
      isSideLayout: true,
      containerDir: 'ltr',
      containerClass: 'flex flex-col lg:flex-row gap-3',
      invoiceSectionClass: `${invoiceOrder} ${invoiceWidthClass} min-h-[260px] lg:min-h-0`,
      productsSectionClass: `${productsOrder} ${productsWidthClass} min-h-[240px] lg:min-h-0`,
      productsGridClass,
    };
  }

  // Vertical layout: Invoice always on TOP and always visible; Products on BOTTOM.
  let invoiceFlexClass = 'flex-[1.51] min-h-[220px]';
  let productsFlexClass = 'flex-[1] min-h-[160px]';
  let productsGridClass = 'grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7';

  if (size === 'compact') {
    invoiceFlexClass = 'flex-[2.2] min-h-[240px]';
    productsFlexClass = 'flex-[0.65] min-h-[120px]';
    productsGridClass = 'grid-cols-3 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-9';
  } else if (size === 'large') {
    invoiceFlexClass = 'flex-1 basis-0 min-h-[220px]';
    productsFlexClass = 'flex-1 basis-0 min-h-[220px]';
    productsGridClass = 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6';
  }

  return {
    isSideLayout: false,
    containerDir: 'rtl',
    containerClass: 'flex flex-col gap-3',
    invoiceSectionClass: `w-full ${invoiceFlexClass}`,
    productsSectionClass: `w-full ${productsFlexClass}`,
    productsGridClass,
  };
}
