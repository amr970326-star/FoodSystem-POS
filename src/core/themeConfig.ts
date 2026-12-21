export interface ThemePreset {
  id: string;
  nameAr: string;
  descriptionAr: string;
  bgColor: string;
  surfaceColor: string;
  sidebarColor: string;
  primaryColor: string;
  accentColor: string;
  borderColor: string;
  isLight?: boolean;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: 'navy_blue',
    nameAr: 'الأزرق الداكن الافتراضي',
    descriptionAr: 'الهوية الأصلية الهادئة للمنظومة مع الأزرق والأخضر الزمردي',
    bgColor: '#0b1120',
    surfaceColor: '#111827',
    sidebarColor: '#0f172a',
    primaryColor: '#2563eb',
    accentColor: '#10b981',
    borderColor: '#1e293b',
  },
  {
    id: 'black_gold',
    nameAr: 'الأسود والذهبي الفاخر',
    descriptionAr: 'خلفيات سوداء داكنة مع لمسات ذهبية واضحة للأزرار والعناوين',
    bgColor: '#09090b',
    surfaceColor: '#18181b',
    sidebarColor: '#111113',
    primaryColor: '#d97706',
    accentColor: '#f59e0b',
    borderColor: '#27272a',
  },
  {
    id: 'emerald_dark',
    nameAr: 'الزمردي الاحترافي',
    descriptionAr: 'أخضر داكن مريح للعين ومناسب لساعات العمل الطويلة',
    bgColor: '#061311',
    surfaceColor: '#0d221e',
    sidebarColor: '#091916',
    primaryColor: '#059669',
    accentColor: '#34d399',
    borderColor: '#1a3b34',
  },
  {
    id: 'royal_purple',
    nameAr: 'البنفسجي الملكي',
    descriptionAr: 'تدرجات ليلية بنفسجية عصرية مناسبة لمتاجر الملابس والكافيهات',
    bgColor: '#0c0918',
    surfaceColor: '#17122b',
    sidebarColor: '#110d21',
    primaryColor: '#7c3aed',
    accentColor: '#a78bfa',
    borderColor: '#2a214a',
  },
  {
    id: 'crimson_slate',
    nameAr: 'القرمزي الداكن',
    descriptionAr: 'طابع دافئ وجريء مناسب للمطاعم والمقاهي الحديثة',
    bgColor: '#120b0e',
    surfaceColor: '#1f1318',
    sidebarColor: '#170e12',
    primaryColor: '#e11d48',
    accentColor: '#fb7185',
    borderColor: '#382028',
  },
  {
    id: 'ocean_teal',
    nameAr: 'المحيطي الهادئ',
    descriptionAr: 'درجات السماوي والتركوازي على خلفية داكنة عالية الوضوح',
    bgColor: '#061219',
    surfaceColor: '#0e222e',
    sidebarColor: '#0a1a24',
    primaryColor: '#0284c7',
    accentColor: '#06b6d4',
    borderColor: '#16384a',
  },
];

export interface ActiveThemeConfig {
  themeId: string;
  bgColor: string;
  surfaceColor: string;
  sidebarColor: string;
  primaryColor: string;
  accentColor: string;
  borderColor: string;
}

export function resolveThemeFromSettings(settings: {
  theme_id?: string;
  theme_primary_color?: string;
  theme_accent_color?: string;
  theme_bg_color?: string;
  theme_surface_color?: string;
} | null): ActiveThemeConfig {
  const preset = THEME_PRESETS.find((t) => t.id === settings?.theme_id) || THEME_PRESETS[0];
  return {
    themeId: preset.id,
    bgColor: settings?.theme_bg_color || preset.bgColor,
    surfaceColor: settings?.theme_surface_color || preset.surfaceColor,
    sidebarColor: preset.sidebarColor,
    primaryColor: settings?.theme_primary_color || preset.primaryColor,
    accentColor: settings?.theme_accent_color || preset.accentColor,
    borderColor: preset.borderColor,
  };
}

export function applyThemeCssVars(theme: ActiveThemeConfig): void {
  const root = document.documentElement;
  root.style.setProperty('--app-bg', theme.bgColor);
  root.style.setProperty('--app-surface', theme.surfaceColor);
  root.style.setProperty('--app-sidebar', theme.sidebarColor);
  root.style.setProperty('--app-primary', theme.primaryColor);
  root.style.setProperty('--app-accent', theme.accentColor);
  root.style.setProperty('--app-border', theme.borderColor);
}
