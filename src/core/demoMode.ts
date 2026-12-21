import type {
  AllowedModuleInfo,
  AuthUser,
  Expense,
  HeldInvoice,
  LicenseInfo,
  PharmacyDrug,
  Product,
  RestaurantOrder,
  Sale,
  StoreSettings,
  Supplier,
} from './types';

let demoModeActive = false;

export const DEMO_STORE_ID = 999999;

export const DEMO_MODULES: AllowedModuleInfo[] = [
  { code: 'restaurant', nameAr: 'منظومة المطاعم', isActive: true },
  { code: 'cafe', nameAr: 'منظومة المقاهي', isActive: true },
  { code: 'food', nameAr: 'منظومة المواد الغذائية', isActive: true },
  { code: 'clothing', nameAr: 'منظومة الملابس', isActive: true },
  { code: 'cleaning', nameAr: 'منظومة مواد التنظيف', isActive: true },
  { code: 'bookstore', nameAr: 'منظومة القرطاسية والمكتبات', isActive: true },
  { code: 'pharmacy', nameAr: 'منظومة الصيدليات', isActive: true },
];

export function isDemoModeActive(): boolean {
  return demoModeActive;
}

export function activateDemoMode(): { user: AuthUser; license: LicenseInfo } {
  demoModeActive = true;
  resetDemoState();
  return {
    user: getDemoUser(),
    license: getDemoLicense('restaurant'),
  };
}

export function deactivateDemoMode(): void {
  demoModeActive = false;
}

export function getDemoUser(): AuthUser {
  return {
    id: 0,
    name: 'زائر تجريبي (مشاهدة فقط)',
    email: 'demo@preview.local',
    role: 'cashier',
    storeId: DEMO_STORE_ID,
    permissions: {
      pos: true,
      products: true,
      purchases: false,
      inventory: true,
      suppliers: true,
      expenses: true,
      reports: true,
      returns: true,
      cancelSale: false,
      barcodes: true,
      notifications: true,
      settings: true,
    },
    allowedModules: DEMO_MODULES.map((m) => m.code),
    allowedModulesInfo: DEMO_MODULES,
  };
}

export function getDemoLicense(moduleCode = 'restaurant'): LicenseInfo {
  return {
    storeId: DEMO_STORE_ID,
    storeName: 'متجر تجريبي للعرض — بيانات افتراضية',
    systemType: moduleCode,
    status: 'active',
    licenseExpiresAt: '2030-12-31',
    isPermanent: true,
    offlineGraceHours: 72,
    daysRemaining: 999,
    lastVerifiedAt: new Date().toISOString(),
  };
}

interface DemoDb {
  settings: StoreSettings;
  products: Record<string, Product[]>;
  suppliers: Supplier[];
  sales: Sale[];
  heldInvoices: HeldInvoice[];
  expenses: Expense[];
  orders: RestaurantOrder[];
  drugs: PharmacyDrug[];
  nextId: number;
}

function buildInitialDemoDb(): DemoDb {
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);

  return {
    nextId: 5000,
    settings: {
      store_id: DEMO_STORE_ID,
      shop_name: 'متجر FoodSystem التجريبي',
      logo_data_url: '',
      phone: '000-000-0000',
      address: 'نسخة عرض تجريبية ببيانات افتراضية',
      currency: 'د.ل',
      printer_name: 'الطابعة الافتراضية',
      receipt_size: '80mm',
      auto_print_enabled: 0,
      barcode_prefix: 'DM',
      auto_barcode_enabled: 1,
      show_manual_products_in_pos: 1,
      auto_backup_enabled: 0,
      backup_interval_hours: 24,
      theme_id: 'navy_blue',
      theme_primary_color: '#2563eb',
      theme_accent_color: '#10b981',
      theme_bg_color: '#0b1120',
      theme_surface_color: '#111827',
      manual_panel_position: 'bottom',
      manual_panel_size: 'medium',
      cashier_layouts_json: '{}',
      cashier_visual_config_json: JSON.stringify({
        tileSize: 'medium',
        tileBgMode: 'default',
        tileBgImageUrl: '',
        tileBgOverlayOpacity: 58,
        cashierBgImageUrl: '',
        cashierBgOpacity: 25,
        moduleLogos: {},
      }),
      clothing_attributes_mode: 'both',
      restaurant_default_chef_id: null,
    },
    products: {
      restaurant: [
        { id: 101, store_id: DEMO_STORE_ID, name: 'برجر لحم كلاسيك', category: 'برجر وساندويتش', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 9, sale_price: 18, stock_qty: 40, min_stock: 5, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 12 },
        { id: 102, store_id: DEMO_STORE_ID, name: 'بيتزا مارغريتا وسط', category: 'بيتزا ومعجنات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 11, sale_price: 25, stock_qty: 28, min_stock: 4, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 15 },
        { id: 103, store_id: DEMO_STORE_ID, name: 'شاورما دجاج عربي', category: 'برجر وساندويتش', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 7, sale_price: 15, stock_qty: 50, min_stock: 8, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 10 },
        { id: 104, store_id: DEMO_STORE_ID, name: 'طبق مشويات مشكل', category: 'مشويات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 26, sale_price: 48, stock_qty: 16, min_stock: 3, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 20 },
        { id: 105, store_id: DEMO_STORE_ID, name: 'بطاطس مقلية مقرمشة', category: 'مقبلات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 3, sale_price: 8, stock_qty: 80, min_stock: 10, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 6 },
        { id: 106, store_id: DEMO_STORE_ID, name: 'سلطة فتوش طازجة', category: 'مقبلات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 4, sale_price: 10, stock_qty: 35, min_stock: 5, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 5 },
        { id: 107, store_id: DEMO_STORE_ID, name: 'عصير برتقال طبيعي', category: 'مشروبات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 3.5, sale_price: 9, stock_qty: 45, min_stock: 8, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 4 },
        { id: 108, store_id: DEMO_STORE_ID, name: 'مياه معدنية باردة', category: 'مشروبات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 0.75, sale_price: 2, stock_qty: 120, min_stock: 15, expiry_date: null, supplier_id: 1, image_url: '', prep_time_minutes: 1 },
      ],
      cafe: [
        { id: 201, store_id: DEMO_STORE_ID, name: 'إسبريسو مزدوج', category: 'قهوة ساخنة', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 2, sale_price: 6, stock_qty: 100, min_stock: 10, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 202, store_id: DEMO_STORE_ID, name: 'كابتشينو كريمي', category: 'قهوة ساخنة', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 3, sale_price: 8.5, stock_qty: 80, min_stock: 10, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 203, store_id: DEMO_STORE_ID, name: 'آيس لاتيه فانيليا', category: 'قهوة باردة', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 4, sale_price: 11, stock_qty: 60, min_stock: 8, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 204, store_id: DEMO_STORE_ID, name: 'موهيتو فراولة', category: 'مشروبات طبيعية', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 4.5, sale_price: 12, stock_qty: 40, min_stock: 5, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 205, store_id: DEMO_STORE_ID, name: 'تشيز كيك توت', category: 'حلويات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 6, sale_price: 14, stock_qty: 20, min_stock: 4, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 206, store_id: DEMO_STORE_ID, name: 'كرواسون زبدة طازج', category: 'معجنات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 2.5, sale_price: 6.5, stock_qty: 30, min_stock: 6, expiry_date: null, supplier_id: 1, image_url: '' },
      ],
      food: [
        { id: 301, store_id: DEMO_STORE_ID, name: 'زيت زيتون بكر 1 لتر', category: 'مواد غذائية', has_barcode: 1, primary_barcode: '628100000101', barcodes: ['628100000101'], purchase_price: 18, sale_price: 24, stock_qty: 36, min_stock: 6, expiry_date: '2027-08-01', supplier_id: 1, image_url: '' },
        { id: 302, store_id: DEMO_STORE_ID, name: 'أرز بسمتي 5 كجم', category: 'مواد غذائية', has_barcode: 1, primary_barcode: '628100000102', barcodes: ['628100000102'], purchase_price: 26, sale_price: 33, stock_qty: 24, min_stock: 5, expiry_date: '2028-01-01', supplier_id: 1, image_url: '' },
        { id: 303, store_id: DEMO_STORE_ID, name: 'خبز طازج (يدوي)', category: 'مخبوزات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 0.75, sale_price: 1.5, stock_qty: 90, min_stock: 15, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 304, store_id: DEMO_STORE_ID, name: 'حليب كامل الدسم 1 لتر', category: 'ألبان وأجبان', has_barcode: 1, primary_barcode: '628100000104', barcodes: ['628100000104'], purchase_price: 4.5, sale_price: 6, stock_qty: 42, min_stock: 10, expiry_date: '2027-02-15', supplier_id: 1, image_url: '' },
        { id: 305, store_id: DEMO_STORE_ID, name: 'تونة ممتازة (عبوة)', category: 'معلبات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 5, sale_price: 7.5, stock_qty: 60, min_stock: 12, expiry_date: '2028-06-01', supplier_id: 1, image_url: '' },
      ],
      clothing: [
        { id: 401, store_id: DEMO_STORE_ID, name: 'قميص قطني كاجوال', category: 'قمصان', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 35, sale_price: 65, stock_qty: 18, min_stock: 4, expiry_date: null, supplier_id: 2, image_url: '', color: 'أبيض', size: 'L' },
        { id: 402, store_id: DEMO_STORE_ID, name: 'بنطال جينز كلاسيك', category: 'بناطيل', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 45, sale_price: 85, stock_qty: 14, min_stock: 3, expiry_date: null, supplier_id: 2, image_url: '', color: 'أزرق', size: '32' },
        { id: 403, store_id: DEMO_STORE_ID, name: 'جاكيت شتوي مبطن', category: 'جاكيتات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 90, sale_price: 160, stock_qty: 9, min_stock: 2, expiry_date: null, supplier_id: 2, image_url: '', color: 'أسود', size: 'XL' },
        { id: 404, store_id: DEMO_STORE_ID, name: 'تيشيرت رياضي', category: 'تيشيرتات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 20, sale_price: 38, stock_qty: 25, min_stock: 5, expiry_date: null, supplier_id: 2, image_url: '', color: 'رمادي', size: 'M' },
      ],
      cleaning: [
        { id: 501, store_id: DEMO_STORE_ID, name: 'سائل غسيل أطباق 1 لتر', category: 'منظفات مطبخ', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 5.5, sale_price: 9, stock_qty: 40, min_stock: 8, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 502, store_id: DEMO_STORE_ID, name: 'معطر أرضيات برائحة اللافندر', category: 'معطرات', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 7, sale_price: 12, stock_qty: 30, min_stock: 6, expiry_date: null, supplier_id: 1, image_url: '' },
        { id: 503, store_id: DEMO_STORE_ID, name: 'مسحوق غسيل ملابس 3 كجم', category: 'منظفات غسيل', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 18, sale_price: 26, stock_qty: 22, min_stock: 5, expiry_date: null, supplier_id: 1, image_url: '' },
      ],
      bookstore: [
        { id: 601, store_id: DEMO_STORE_ID, name: 'دفتر ملاحظات A5 فاخر', category: 'دفاتر', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 4, sale_price: 8, stock_qty: 55, min_stock: 10, expiry_date: null, supplier_id: 2, image_url: '' },
        { id: 602, store_id: DEMO_STORE_ID, name: 'مجموعة أقلام حبر جاف (12)', category: 'أقلام', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 6, sale_price: 11, stock_qty: 48, min_stock: 8, expiry_date: null, supplier_id: 2, image_url: '' },
        { id: 603, store_id: DEMO_STORE_ID, name: 'حقيبة مدرسية متعددة الجيوب', category: 'حقائب', has_barcode: 0, primary_barcode: null, barcodes: [], purchase_price: 38, sale_price: 65, stock_qty: 12, min_stock: 3, expiry_date: null, supplier_id: 2, image_url: '' },
      ],
    },
    suppliers: [
      { id: 1, name: 'شركة التوريد النموذجية (افتراضي)', phone: '000-111-2222', address: 'بيانات عرض تجريبية', notes: '', total_debt: 1250 },
      { id: 2, name: 'مؤسسة التوزيع الحديثة (افتراضي)', phone: '000-333-4444', address: 'بيانات عرض تجريبية', notes: '', total_debt: 600 },
    ],
    sales: [
      {
        id: 1,
        invoice_number: 'DEMO-0001',
        client_tx_id: 'demo-tx-1',
        total_amount: 43,
        total_cost: 20,
        gross_profit: 23,
        items_count: 2,
        payment_method: 'نقدي',
        status: 'completed',
        cashier_name: 'زائر تجريبي',
        created_at: nowIso,
        items: [
          { product_id: 101, product_name: 'برجر لحم كلاسيك', quantity: 1, unit_price: 18, unit_cost: 9, line_total: 18 },
          { product_id: 102, product_name: 'بيتزا مارغريتا وسط', quantity: 1, unit_price: 25, unit_cost: 11, line_total: 25 },
        ],
      },
    ],
    heldInvoices: [],
    expenses: [
      { id: 1, title: 'مصروف تشغيلي تجريبي', expense_type: 'تشغيلي', amount: 120, expense_date: today, payment_method: 'نقدي', notes: 'بيانات عرض افتراضية', created_at: nowIso },
    ],
    orders: [
      {
        id: 1,
        store_id: DEMO_STORE_ID,
        order_number: '1',
        order_date: today,
        daily_order_number: 1,
        sale_id: 1,
        invoice_number: 'DEMO-0001',
        client_tx_id: 'demo-tx-1',
        table_or_label: 'طاولة 3 (تجريبي)',
        status: 'preparing',
        assigned_chef_id: null,
        assigned_chef_name: 'مطبخ العرض',
        notes: 'بدون بصل',
        cashier_user_id: 0,
        cashier_name: 'زائر تجريبي',
        total_amount: 43,
        estimated_wait_minutes: 15,
        estimated_prep_minutes: 15,
        estimated_delivery_minutes: 15,
        estimated_ready_at: nowIso,
        is_eta_approximate: 1,
        remaining_minutes: 10,
        received_at: nowIso,
        completed_at: null,
        delivered_at: null,
        created_at: nowIso,
        updated_at: nowIso,
        items: [
          { product_id: 101, product_name: 'برجر لحم كلاسيك', quantity: 1, unit_price: 18 },
          { product_id: 102, product_name: 'بيتزا مارغريتا وسط', quantity: 1, unit_price: 25 },
        ],
      },
    ],
    drugs: [
      {
        id: 901,
        store_id: DEMO_STORE_ID,
        name: 'باراسيتامول 500 ملغ (تجريبي)',
        primary_barcode: '629100009001',
        barcodes: ['629100009001'],
        manufacturer: 'شركة دواء افتراضية',
        active_ingredient: 'Paracetamol',
        concentration: '500mg',
        dosage_form: 'أقراص',
        shelf_location: 'A-01',
        purchase_price: 3,
        sale_price: 5.5,
        min_stock: 10,
        supplier_id: 1,
        supplier_name: 'شركة التوريد النموذجية (افتراضي)',
        valid_stock_qty: 65,
        expired_stock_qty: 0,
        total_stock_qty: 65,
        nearest_expiry_date: '2028-05-01',
        nearest_batch_number: 'DM-B01',
        batches: [
          {
            id: 9001,
            store_id: DEMO_STORE_ID,
            drug_id: 901,
            batch_number: 'DM-B01',
            expiry_date: '2028-05-01',
            quantity: 65,
            purchase_price: 3,
            sale_price: 5.5,
            purchase_id: null,
            created_at: nowIso,
            is_expired: false,
            days_to_expiry: 495,
          },
        ],
      },
      {
        id: 902,
        store_id: DEMO_STORE_ID,
        name: 'فيتامين سي 1000 ملغ (تجريبي)',
        primary_barcode: '629100009002',
        barcodes: ['629100009002'],
        manufacturer: 'شركة دواء افتراضية',
        active_ingredient: 'Vitamin C',
        concentration: '1000mg',
        dosage_form: 'أقراص فوارة',
        shelf_location: 'B-04',
        purchase_price: 8,
        sale_price: 13,
        min_stock: 8,
        supplier_id: 1,
        supplier_name: 'شركة التوريد النموذجية (افتراضي)',
        valid_stock_qty: 30,
        expired_stock_qty: 0,
        total_stock_qty: 30,
        nearest_expiry_date: '2027-02-10',
        nearest_batch_number: 'DM-B02',
        batches: [
          {
            id: 9002,
            store_id: DEMO_STORE_ID,
            drug_id: 902,
            batch_number: 'DM-B02',
            expiry_date: '2027-02-10',
            quantity: 30,
            purchase_price: 8,
            sale_price: 13,
            purchase_id: null,
            created_at: nowIso,
            is_expired: false,
            days_to_expiry: 51,
          },
        ],
      },
    ],
  };
}

let demoDb: DemoDb = buildInitialDemoDb();

export function resetDemoState(): void {
  demoDb = buildInitialDemoDb();
}

function getDemoProductsForModule(activeModule?: string | null): Product[] {
  const key = activeModule && demoDb.products[activeModule] ? activeModule : 'restaurant';
  return demoDb.products[key];
}

function buildDemoReport() {
  const totalSales = demoDb.sales.reduce((s, x) => s + Number(x.total_amount || 0), 0);
  const cogs = demoDb.sales.reduce((s, x) => s + Number(x.total_cost || 0), 0);
  const totalExpenses = demoDb.expenses.reduce((s, x) => s + Number(x.amount || 0), 0);
  const grossProfit = totalSales - cogs;
  const today = new Date().toISOString().slice(0, 10);
  return {
    period: 'daily',
    periodLabel: 'تقرير تجريبي (اليوم)',
    startDate: today,
    endDate: today,
    grossSales: totalSales,
    totalReturns: 0,
    returnsCount: 0,
    cashBalance: totalSales - totalExpenses,
    totalSales,
    cogs,
    grossProfit,
    totalExpenses,
    netProfit: grossProfit - totalExpenses,
    invoicesCount: demoDb.sales.length,
    totalPurchases: 0,
    inventoryCostValue: 1850,
    inventoryRetailValue: 3200,
    activeProducts: demoDb.products.restaurant.length,
    activeDrugsCount: demoDb.drugs.length,
    activeBatchesCount: 2,
    validInventoryCostValue: 435,
    validInventoryRetailValue: 747.5,
    expiredInventoryCostValue: 0,
    expiringSoonCount: 1,
    expiredCount: 0,
    totalSupplierDebt: demoDb.suppliers.reduce((s, x) => s + x.total_debt, 0),
    topProducts: [],
    topDrugs: [],
    slowMovingProducts: [],
    recentPurchases: [],
    expiringSoonBatches: [],
    expiredBatches: [],
    productMovements: [],
    storeHealth: {
      lowStockCount: 0,
      outOfStockCount: 0,
      unsoldCount: 0,
      addedProductsCount: demoDb.products.restaurant.length,
      invoicesCount: demoDb.sales.length,
    },
    expenses: demoDb.expenses,
  };
}

function parseJsonBody(body?: BodyInit | null): Record<string, unknown> {
  if (typeof body !== 'string') return {};
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function handleDemoApiRequest<T>(
  rawPath: string,
  options: RequestInit = {},
  activeModule?: string | null
): Promise<T> {
  const urlPath = rawPath.split('?')[0];
  const method = (options.method || 'GET').toUpperCase();
  const body = parseJsonBody(options.body);

  // Hard block ALL sensitive / admin / auth / real-write endpoints in demo mode
  if (
    urlPath.startsWith('/api/admin') ||
    urlPath.startsWith('/api/store/users') ||
    urlPath.startsWith('/api/pharmacy/users') ||
    urlPath.startsWith('/api/store/backup') ||
    urlPath.startsWith('/api/pharmacy/backup') ||
    urlPath.startsWith('/api/store/media') ||
    urlPath === '/api/auth/login' ||
    urlPath === '/api/auth/bootstrap-admin' ||
    urlPath === '/api/auth/set-password' ||
    urlPath.startsWith('/api/auth/activate') ||
    urlPath.startsWith('/api/auth/reset')
  ) {
    throw new Error('هذا الإجراء غير متاح في وضع المعاينة التجريبية الآمنة.');
  }

  // Module switching inside demo sandbox
  if (urlPath === '/api/auth/switch-module' && method === 'POST') {
    const requested = String(body.moduleCode || 'restaurant').trim().toLowerCase();
    const safeMod = DEMO_MODULES.some((m) => m.code === requested) ? requested : 'restaurant';
    return {
      success: true,
      activeModule: safeMod,
      allowedModules: DEMO_MODULES.map((m) => m.code),
      allowedModulesInfo: DEMO_MODULES,
      license: getDemoLicense(safeMod),
    } as T;
  }

  if (urlPath === '/api/auth/verify-license') {
    return { valid: true, license: getDemoLicense(activeModule || 'restaurant') } as T;
  }

  // Store / Food / Restaurant / Cafe / Clothing / Cleaning / Bookstore sandbox
  if (urlPath === '/api/store/products' && method === 'GET') {
    return [...getDemoProductsForModule(activeModule)] as T;
  }
  if (urlPath === '/api/store/products' && method === 'POST') {
    throw new Error('إضافة أو تعديل المنتجات الحقيقية معطّل في وضع المعاينة التجريبية.');
  }
  if (urlPath.startsWith('/api/store/products/') && (method === 'PUT' || method === 'DELETE')) {
    throw new Error('تعديل أو حذف المنتجات معطّل في وضع المعاينة التجريبية.');
  }

  if (urlPath === '/api/store/sales' && method === 'GET') {
    return [...demoDb.sales] as T;
  }
  if (urlPath === '/api/store/sales' && method === 'POST') {
    const items = Array.isArray(body.items)
      ? (body.items as Array<{ productId: number; quantity: number }>)
      : [];
    const pool = getDemoProductsForModule(activeModule);
    const saleItems = items.map((it) => {
      const prod = pool.find((p) => p.id === Number(it.productId));
      const qty = Math.max(1, Number(it.quantity) || 1);
      const price = prod ? prod.sale_price : 0;
      const cost = prod ? prod.purchase_price : 0;
      return {
        product_id: Number(it.productId),
        product_name: prod?.name || 'صنف تجريبي',
        quantity: qty,
        unit_price: price,
        unit_cost: cost,
        line_total: price * qty,
      };
    });
    const total = saleItems.reduce((s, x) => s + x.line_total, 0);
    const cost = saleItems.reduce((s, x) => s + (x.unit_cost || 0) * x.quantity, 0);
    const id = demoDb.nextId++;
    const sale: Sale = {
      id,
      invoice_number: `DEMO-${String(demoDb.sales.length + 1).padStart(4, '0')}`,
      client_tx_id: String(body.clientTxId || `demo-${id}`),
      total_amount: total,
      total_cost: cost,
      gross_profit: total - cost,
      items_count: saleItems.length,
      payment_method: String(body.paymentMethod || 'نقدي'),
      status: 'completed',
      cashier_name: 'زائر تجريبي (وهمي)',
      created_at: new Date().toISOString(),
      items: saleItems,
    };
    demoDb.sales.unshift(sale);
    return sale as T;
  }

  if (urlPath === '/api/store/held-invoices' && method === 'GET') {
    return [...demoDb.heldInvoices] as T;
  }
  if (urlPath === '/api/store/held-invoices' && method === 'POST') {
    const id = demoDb.nextId++;
    const held: HeldInvoice = {
      id,
      label: String(body.label || 'فاتورة تجريبية معلقة'),
      items_json: JSON.stringify(body.items || []),
      total_amount: Number(body.totalAmount || 0),
      created_at: new Date().toISOString(),
    };
    demoDb.heldInvoices.unshift(held);
    return held as T;
  }
  if (urlPath.startsWith('/api/store/held-invoices/') && method === 'DELETE') {
    const id = Number(urlPath.split('/').pop());
    demoDb.heldInvoices = demoDb.heldInvoices.filter((h) => Number(h.id) !== id);
    return { success: true } as T;
  }

  if (urlPath === '/api/store/orders' && method === 'GET') {
    return [...demoDb.orders] as T;
  }
  if (urlPath === '/api/store/orders/estimate' && method === 'POST') {
    return {
      estimatedWaitMinutes: 12,
      estimatedPrepMinutes: 12,
      estimatedDeliveryMinutes: 12,
      estimatedReadyAt: new Date(Date.now() + 12 * 60_000).toISOString(),
      activeOrdersCount: demoDb.orders.length,
      isApproximate: true,
      missingPrepCount: 0,
      kitchenCapacity: 4,
    } as T;
  }
  if (urlPath === '/api/store/orders' && method === 'POST') {
    const id = demoDb.nextId++;
    const orderNum = String(demoDb.orders.length + 1);
    const items = Array.isArray(body.items)
      ? (body.items as Array<{ productId: number; quantity: number; notes?: string }>)
      : [];
    const pool = getDemoProductsForModule('restaurant');
    const orderItems = items.map((it) => {
      const prod = pool.find((p) => p.id === Number(it.productId));
      return {
        product_id: Number(it.productId),
        product_name: prod?.name || 'وجبة تجريبية',
        quantity: Math.max(1, Number(it.quantity) || 1),
        unit_price: prod?.sale_price || 0,
        notes: it.notes || '',
      };
    });
    const total = orderItems.reduce((s, x) => s + x.unit_price * x.quantity, 0);
    const created: RestaurantOrder = {
      id,
      store_id: DEMO_STORE_ID,
      order_number: orderNum,
      order_date: new Date().toISOString().slice(0, 10),
      daily_order_number: Number(orderNum),
      sale_id: id,
      invoice_number: `DEMO-R${orderNum}`,
      client_tx_id: String(body.clientTxId || `demo-ord-${id}`),
      table_or_label: String(body.tableOrLabel || 'طلب تجريبي'),
      status: 'new',
      assigned_chef_id: null,
      assigned_chef_name: 'مطبخ العرض',
      notes: String(body.notes || ''),
      cashier_user_id: 0,
      cashier_name: 'زائر تجريبي',
      total_amount: total,
      estimated_wait_minutes: 12,
      estimated_prep_minutes: 12,
      estimated_delivery_minutes: 12,
      estimated_ready_at: new Date(Date.now() + 12 * 60_000).toISOString(),
      is_eta_approximate: 1,
      remaining_minutes: 12,
      received_at: null,
      completed_at: null,
      delivered_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      items: orderItems,
    };
    demoDb.orders.unshift(created);
    return { ...created, sale: { invoice_number: created.invoice_number, total_amount: total, items: orderItems, created_at: created.created_at, status: 'completed', payment_method: 'نقدي', client_tx_id: created.client_tx_id, id, total_cost: 0, gross_profit: 0, items_count: orderItems.length } } as T;
  }
  if (urlPath === '/api/store/chefs') {
    return [] as T;
  }

  if (urlPath === '/api/store/settings' && method === 'GET') {
    return { settings: { ...demoDb.settings }, users: [] } as T;
  }
  if (urlPath === '/api/store/settings' && method === 'PUT') {
    // Allow previewing visual settings strictly in-memory inside the visitor's browser
    if (typeof body.cashier_visual_config_json === 'string') {
      demoDb.settings.cashier_visual_config_json = body.cashier_visual_config_json;
    }
    if (typeof body.theme_id === 'string') demoDb.settings.theme_id = body.theme_id;
    if (typeof body.theme_primary_color === 'string') demoDb.settings.theme_primary_color = body.theme_primary_color;
    if (typeof body.theme_accent_color === 'string') demoDb.settings.theme_accent_color = body.theme_accent_color;
    if (typeof body.theme_bg_color === 'string') demoDb.settings.theme_bg_color = body.theme_bg_color;
    if (typeof body.theme_surface_color === 'string') demoDb.settings.theme_surface_color = body.theme_surface_color;
    return { ...demoDb.settings } as T;
  }

  if (urlPath === '/api/store/suppliers' || urlPath === '/api/pharmacy/suppliers') {
    if (method === 'GET') return [...demoDb.suppliers] as T;
    throw new Error('تعديل الموردين معطّل في وضع المعاينة التجريبية.');
  }
  if (urlPath === '/api/store/expenses' || urlPath === '/api/pharmacy/expenses') {
    if (method === 'GET') return [...demoDb.expenses] as T;
    throw new Error('تعديل المصروفات معطّل في وضع المعاينة التجريبية.');
  }
  if (urlPath === '/api/store/reports' || urlPath === '/api/pharmacy/reports') {
    return buildDemoReport() as T;
  }
  if (
    urlPath === '/api/store/purchases' ||
    urlPath === '/api/pharmacy/purchases' ||
    urlPath === '/api/store/inventory/movements' ||
    urlPath === '/api/pharmacy/inventory/movements' ||
    urlPath === '/api/store/inventory/stocktakes' ||
    urlPath === '/api/pharmacy/inventory/stocktakes' ||
    urlPath === '/api/store/daily-closings' ||
    urlPath === '/api/pharmacy/daily-closings' ||
    urlPath === '/api/store/returns' ||
    urlPath === '/api/pharmacy/returns' ||
    urlPath === '/api/store/barcode-templates' ||
    urlPath === '/api/pharmacy/barcode-templates'
  ) {
    if (method === 'GET') return [] as T;
    throw new Error('هذا التعديل معطّل في وضع المعاينة التجريبية.');
  }

  if (urlPath === '/api/store/notifications' || urlPath === '/api/pharmacy/notifications') {
    return { items: [], unreadCount: 0 } as T;
  }
  if (urlPath === '/api/store/devices' || urlPath === '/api/pharmacy/devices') {
    return { devices: [], connectedClients: 1 } as T;
  }
  if (urlPath === '/api/store/devices/heartbeat' || urlPath === '/api/pharmacy/devices/heartbeat') {
    return { ok: true, connectedClients: 1, serverTime: new Date().toISOString() } as T;
  }
  if (urlPath === '/api/store/cash-balance' || urlPath === '/api/pharmacy/cash-balance') {
    return { cashBalance: demoDb.sales.reduce((s, x) => s + x.total_amount, 0) } as T;
  }

  // Pharmacy sandbox
  if (urlPath === '/api/pharmacy/drugs' && method === 'GET') {
    return [...demoDb.drugs] as T;
  }
  if (urlPath === '/api/pharmacy/sales' && method === 'GET') {
    return [] as T;
  }
  if (urlPath === '/api/pharmacy/sales' && method === 'POST') {
    const id = demoDb.nextId++;
    return {
      id,
      invoice_number: `DEMO-PH-${id}`,
      client_tx_id: String(body.clientTxId || `demo-ph-${id}`),
      total_amount: 0,
      total_cost: 0,
      gross_profit: 0,
      items_count: 0,
      payment_method: String(body.paymentMethod || 'نقدي'),
      status: 'completed',
      cashier_name: 'زائر تجريبي (وهمي)',
      created_at: new Date().toISOString(),
      items: [],
    } as T;
  }
  if (urlPath === '/api/pharmacy/alerts' && method === 'GET') {
    return {
      daysThreshold: 60,
      expiringSoon: [],
      expired: [],
      lowStock: [],
      outOfStock: [],
    } as T;
  }
  if (urlPath === '/api/pharmacy/settings' && method === 'GET') {
    return { settings: { ...demoDb.settings, shop_name: 'صيدلية تجريبية للعرض' }, users: [] } as T;
  }
  if (urlPath === '/api/pharmacy/held-invoices' && method === 'GET') {
    return [] as T;
  }
  if (urlPath === '/api/pharmacy/audit-logs' && method === 'GET') {
    return [] as T;
  }

  if (method === 'GET') {
    return [] as T;
  }
  throw new Error('هذا الإجراء معطّل في وضع المعاينة التجريبية الآمنة.');
}
