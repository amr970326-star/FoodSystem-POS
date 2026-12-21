export type UserRole = 'super_admin' | 'store_owner' | 'cashier' | 'chef';
export type ClothingAttributesMode = 'both' | 'color_only' | 'size_only' | 'none';
export type ManualPanelPosition = 'bottom' | 'right' | 'left';
export type ManualPanelSize = 'compact' | 'medium' | 'large' | 'fullscreen';
export type RestaurantOrderStatus = 'new' | 'preparing' | 'ready' | 'delivered';
export type CashierTileSize = 'xs' | 'small' | 'medium' | 'large';
export type CashierTileBgMode = 'default' | 'product_image' | 'custom_image';

export interface CashierVisualConfig {
  tileSize: CashierTileSize;
  tileBgMode: CashierTileBgMode;
  tileBgImageUrl: string;
  tileBgOverlayOpacity: number;
  cashierBgImageUrl: string;
  cashierBgOpacity: number;
  moduleLogos: Record<string, string>;
}

export interface AllowedModuleInfo {
  code: string;
  nameAr: string;
  isActive: boolean;
}

export interface AuthUser {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  storeId: number | null;
  permissions: Record<string, boolean>;
  allowedModules?: string[];
  allowedModulesInfo?: AllowedModuleInfo[];
}

export interface LicenseInfo {
  storeId: number;
  storeName: string;
  systemType: string;
  status: 'active' | 'suspended';
  licenseExpiresAt: string;
  licenseStartedAt?: string;
  licenseDurationType?: 'months' | 'years' | 'permanent' | 'custom';
  licenseDurationValue?: number;
  isPermanent?: boolean;
  offlineGraceHours: number;
  daysRemaining: number;
  lastVerifiedAt?: string;
}

export interface LicenseHistoryItem {
  id: number;
  store_id: number;
  action: string;
  duration_type: string;
  duration_value: number;
  is_permanent: number;
  started_at: string;
  expires_at: string;
  notes: string;
  performed_by: number | null;
  created_at: string;
}

export interface SystemModule {
  code: string;
  name_ar: string;
  description_ar: string;
  version: string;
  is_active: number;
  release_notes: string;
}

export interface AppRelease {
  id: number;
  module_code: string;
  module_name_ar: string;
  version: string;
  release_notes: string;
  is_mandatory: number;
  created_at: string;
}

export interface CustomerStore {
  id: number;
  name: string;
  owner_name: string;
  email: string;
  phone: string;
  system_type: string;
  allowed_modules?: string[];
  module_name_ar: string;
  module_is_active: number;
  status: 'active' | 'suspended';
  license_expires_at: string;
  license_started_at?: string;
  license_duration_type?: string;
  license_duration_value?: number;
  is_permanent?: number;
  offline_grace_hours: number;
  permissions_json: string;
  last_seen_at: string | null;
  client_version: string;
  owner_user_status: string;
  last_login_at: string | null;
  created_at: string;
}

export interface Product {
  id: number;
  store_id: number;
  name: string;
  category: string;
  has_barcode: number;
  primary_barcode: string | null;
  barcodes: string[];
  purchase_price: number;
  sale_price: number;
  stock_qty: number;
  min_stock: number;
  expiry_date: string | null;
  supplier_id: number | null;
  supplier_name?: string | null;
  image_url: string;
  description?: string;
  sku?: string;
  color?: string;
  size?: string;
  prep_time_minutes?: number | null;
}

export interface CartBoxItem {
  product: Product;
  quantity: number;
  color?: string;
  size?: string;
  notes?: string;
}

export type CashierPaymentMethod = 'نقدي' | 'خدمات مصرفية';
export type ReturnItemCondition = 'valid' | 'damaged';

export interface Supplier {
  id: number;
  name: string;
  phone: string;
  address: string;
  notes: string;
  total_debt: number;
  purchases?: Purchase[];
  payments?: Array<{
    id: number;
    amount: number;
    payment_method: string;
    notes: string;
    created_at: string;
  }>;
}

export interface PurchaseItem {
  id?: number;
  product_id: number;
  product_name: string;
  quantity: number;
  unit_cost: number;
  line_total: number;
}

export interface Purchase {
  id: number;
  supplier_id: number | null;
  supplier_name?: string | null;
  invoice_number: string;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  notes: string;
  created_at: string;
  items?: PurchaseItem[];
}

export interface SaleItem {
  id?: number;
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  unit_cost?: number;
  line_total: number;
}

export interface SaleReturn {
  id: number;
  store_id: number;
  return_number: string;
  sale_id: number;
  invoice_number: string;
  client_tx_id: string;
  item_id: number;
  item_name: string;
  quantity: number;
  unit_price: number;
  unit_cost: number;
  total_refund: number;
  original_payment_method: string;
  refund_method: string;
  item_condition: 'valid' | 'damaged';
  batch_number?: string;
  expiry_date?: string;
  restocked_qty: number;
  damaged_qty: number;
  notes: string;
  cashier_name: string;
  created_at: string;
}

export interface Sale {
  id: number;
  invoice_number: string;
  client_tx_id: string;
  total_amount: number;
  total_cost: number;
  gross_profit: number;
  items_count: number;
  payment_method: string;
  status: 'completed' | 'cancelled';
  cashier_name?: string;
  cancellation_reason?: string;
  cancelled_at?: string;
  created_at: string;
  items: SaleItem[];
  returns?: SaleReturn[];
  isOfflinePending?: boolean;
  daily_order_number?: number | null;
  order_number?: string;
  estimated_delivery_minutes?: number | null;
  is_eta_approximate?: boolean;
}

export interface HeldInvoice {
  id: number | string;
  label: string;
  items_json: string;
  total_amount: number;
  created_at: string;
  isOffline?: boolean;
}

export interface Expense {
  id: number;
  title: string;
  expense_type?: string;
  amount: number;
  expense_date: string;
  payment_method: string;
  notes: string;
  created_at: string;
}

export interface InventoryMovement {
  id: number;
  product_id: number;
  product_name: string;
  movement_type: 'sale' | 'purchase' | 'stocktake' | 'cancellation' | 'manual_adjustment' | 'return' | 'damaged_return';
  quantity_delta: number;
  before_qty: number;
  after_qty: number;
  reference_id: string;
  notes: string;
  user_name?: string;
  created_at: string;
}

export type UnifiedReportPeriod = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface UnifiedProductMovementRow {
  id: number;
  name: string;
  inQty: number;
  soldQty: number;
  remainingQty: number;
  minStock: number;
  expiredQty?: number;
}

export interface UnifiedStoreHealth {
  lowStockCount: number;
  outOfStockCount: number;
  unsoldCount: number;
  addedProductsCount: number;
  invoicesCount: number;
}

export interface UnifiedInventoryReportData {
  period: UnifiedReportPeriod;
  periodLabel: string;
  startDate: string;
  endDate: string;
  grossSales?: number;
  totalReturns?: number;
  returnsCount?: number;
  cashBalance?: number;
  totalSales: number;
  cogs: number;
  grossProfit: number;
  totalExpenses: number;
  netProfit: number;
  invoicesCount: number;
  productMovements: UnifiedProductMovementRow[];
  storeHealth: UnifiedStoreHealth;
  expenses: Expense[];
}

export interface ReportSummary extends UnifiedInventoryReportData {
  totalPurchases: number;
  inventoryCostValue: number;
  inventoryRetailValue: number;
  activeProducts: number;
  totalSupplierDebt: number;
  topProducts: Array<{
    product_id: number;
    product_name: string;
    total_qty: number;
    total_revenue: number;
    total_profit: number;
  }>;
  slowMovingProducts: Array<{
    id: number;
    name: string;
    stock_qty: number;
    sale_price: number;
    purchase_price: number;
    sold_30d: number;
  }>;
}

export interface DailyClosing {
  id: number;
  closing_date: string;
  sales_total: number;
  cogs_total: number;
  gross_profit: number;
  purchases_total: number;
  expenses_total: number;
  net_profit: number;
  cash_total: number;
  invoices_count: number;
  notes: string;
  closed_by_name?: string;
  created_at: string;
}

export interface StoreSettings {
  store_id: number;
  shop_name: string;
  logo_data_url: string;
  phone: string;
  address: string;
  currency: string;
  printer_name: string;
  receipt_size: string;
  auto_print_enabled: number;
  barcode_prefix: string;
  auto_barcode_enabled?: number;
  show_manual_products_in_pos?: number;
  auto_backup_enabled: number;
  backup_interval_hours: number;
  theme_id?: string;
  theme_primary_color?: string;
  theme_accent_color?: string;
  theme_bg_color?: string;
  theme_surface_color?: string;
  manual_panel_position?: ManualPanelPosition;
  manual_panel_size?: ManualPanelSize;
  cashier_layouts_json?: string;
  cashier_visual_config_json?: string;
  clothing_attributes_mode?: ClothingAttributesMode;
  restaurant_default_chef_id?: number | null;
}

export interface StoreDevice {
  id: number;
  device_id: string;
  device_name: string;
  user_id: number | null;
  user_name: string;
  last_seen_at: string;
  created_at: string;
}

export interface RestaurantOrderItem {
  id?: number;
  order_id?: number;
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  notes?: string;
}

export interface RestaurantOrder {
  id: number;
  store_id: number;
  order_number: string;
  order_date?: string;
  daily_order_number?: number | null;
  sale_id: number | null;
  invoice_number: string;
  client_tx_id: string;
  table_or_label: string;
  status: RestaurantOrderStatus;
  assigned_chef_id: number | null;
  assigned_chef_name: string;
  notes: string;
  cashier_user_id: number | null;
  cashier_name: string;
  total_amount: number;
  estimated_wait_minutes?: number;
  estimated_prep_minutes?: number;
  estimated_delivery_minutes?: number;
  estimated_ready_at?: string | null;
  is_eta_approximate?: number;
  remaining_minutes?: number;
  received_at: string | null;
  completed_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
  items: RestaurantOrderItem[];
}

export interface KitchenEtaEstimate {
  estimatedWaitMinutes: number;
  estimatedPrepMinutes: number;
  estimatedDeliveryMinutes: number;
  estimatedReadyAt: string;
  activeOrdersCount: number;
  isApproximate: boolean;
  missingPrepCount: number;
  kitchenCapacity: number;
}

export interface BarcodeLabelTemplate {
  id: number;
  store_id: number;
  name: string;
  label_size: string;
  show_shop_name: number;
  show_product_name: number;
  show_price: number;
  show_barcode_image: number;
  show_barcode_text: number;
  show_extra_info: number;
  extra_info_text: string;
  elements_order_json: string;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface StoreNotification {
  id: number;
  store_id: number;
  system_type: 'food' | 'pharmacy';
  event_key: string;
  category: string;
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'danger';
  entity_type: string;
  entity_id: string;
  batch_number: string;
  expiry_date: string;
  target_tab: string;
  is_read: number;
  is_dismissed: number;
  created_at: string;
}

export interface NotificationSettings {
  store_id: number;
  enable_low_stock: number;
  enable_out_of_stock: number;
  enable_expiry_soon: number;
  enable_expired: number;
  enable_unsold: number;
  enable_sale_completed: number;
  enable_return_completed: number;
  enable_print_failed: number;
  enable_backup_failed: number;
  low_stock_threshold_override: number;
  expiry_warning_days: number;
  unsold_days_threshold: number;
}

export interface StoreSubUser {
  id: number;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  permissions_json: string;
  status: string;
  last_login_at: string | null;
}

// ==================== PHARMACY SYSTEM TYPES ====================

export interface PharmacyBatch {
  id: number;
  store_id: number;
  drug_id: number;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  purchase_price: number;
  sale_price: number;
  purchase_id: number | null;
  created_at: string;
  is_expired?: boolean;
  days_to_expiry?: number;
}

export interface PharmacyDrug {
  id: number;
  store_id: number;
  name: string;
  primary_barcode: string;
  barcodes: string[];
  manufacturer: string;
  active_ingredient: string;
  concentration: string;
  dosage_form: string;
  shelf_location: string;
  description?: string;
  sku?: string;
  purchase_price: number;
  sale_price: number;
  min_stock: number;
  supplier_id: number | null;
  supplier_name?: string | null;
  valid_stock_qty: number;
  expired_stock_qty: number;
  total_stock_qty: number;
  nearest_expiry_date: string | null;
  nearest_batch_number: string | null;
  batches: PharmacyBatch[];
}

export interface PharmacyPurchaseItem {
  id?: number;
  drug_id: number;
  drug_name: string;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  unit_cost: number;
  sale_price: number;
  line_total: number;
}

export interface PharmacyPurchase {
  id: number;
  supplier_id: number | null;
  supplier_name?: string | null;
  invoice_number: string;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  notes: string;
  created_at: string;
  items?: PharmacyPurchaseItem[];
}

export interface PharmacyAlertBatchItem {
  batch_id: number;
  drug_id: number;
  drug_name: string;
  primary_barcode: string;
  dosage_form: string;
  concentration: string;
  shelf_location: string;
  batch_number: string;
  expiry_date: string;
  quantity: number;
  purchase_price: number;
  sale_price: number;
  days_remaining: number;
}

export interface PharmacyAlertsSummary {
  daysThreshold: number;
  expiringSoon: PharmacyAlertBatchItem[];
  expired: PharmacyAlertBatchItem[];
  lowStock: PharmacyDrug[];
  outOfStock: PharmacyDrug[];
}

export interface PharmacyMovement {
  id: number;
  drug_id: number;
  drug_name: string;
  batch_id: number | null;
  batch_number: string;
  expiry_date: string;
  movement_type: 'sale' | 'purchase' | 'stocktake' | 'cancellation' | 'batch_adjustment' | 'return' | 'damaged_return';
  quantity_delta: number;
  before_qty: number;
  after_qty: number;
  reference_id: string;
  notes: string;
  user_name?: string;
  created_at: string;
}

export interface PharmacyReportSummary extends UnifiedInventoryReportData {
  totalPurchases: number;
  validInventoryCostValue: number;
  validInventoryRetailValue: number;
  expiredInventoryCostValue: number;
  activeDrugsCount: number;
  activeBatchesCount: number;
  totalSupplierDebt: number;
  expiringSoonCount: number;
  expiredCount: number;
  topDrugs: Array<{
    drug_id: number;
    drug_name: string;
    total_qty: number;
    total_revenue: number;
    total_profit: number;
  }>;
  recentPurchases: PharmacyPurchase[];
  expiringSoonBatches: PharmacyAlertBatchItem[];
  expiredBatches: PharmacyAlertBatchItem[];
}

export interface PharmacyAuditLog {
  id: number;
  user_id: number | null;
  user_name?: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  details_json: string;
  created_at: string;
}

export interface DesktopPrinterInfo {
  name: string;
  displayName?: string;
  isDefault?: boolean;
}

export interface DesktopRuntimeBridge {
  isElectron?: boolean;
  platform?: string;
  listPrinters?: () => Promise<DesktopPrinterInfo[]>;
  printSilentReceipt?: (options: {
    printerName?: string;
    receiptSize?: string;
    receiptHtml?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
}

declare global {
  interface Window {
    desktopRuntime?: DesktopRuntimeBridge;
  }
}
