import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = process.env.SQLITE_DB_PATH
  ? path.resolve(process.cwd(), process.env.SQLITE_DB_PATH)
  : path.join(DEFAULT_DB_DIR, 'foodsystem.sqlite');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA synchronous = FULL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA foreign_keys = ON;');

export function normalizeEmail(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u200B-\u200F\uFEFF\u00A0]/g, '')
    .trim()
    .toLowerCase();
}

export function checkpointDatabase(mode: 'PASSIVE' | 'FULL' | 'RESTART' | 'TRUNCATE' = 'PASSIVE'): void {
  try {
    db.exec(`PRAGMA wal_checkpoint(${mode});`);
  } catch {
    // ignore transient checkpoint busy state; next write/shutdown will retry
  }
}

export function isDatabaseConnectionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /SQLITE_(BUSY|LOCKED|IOERR|CORRUPT|NOTADB|READONLY|CANTOPEN|FULL|PERM)/i.test(msg) ||
    /database is locked|disk I\/O error|unable to open database|no such table|disk full/i.test(msg);
}

export function withTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function getDbPath(): string {
  return DB_PATH;
}

let dbClosed = false;
export function closeDatabaseGracefully(): void {
  if (dbClosed) return;
  dbClosed = true;
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore checkpoint errors if another process holds a read lock
  }
  try {
    db.close();
  } catch {
    // already closed
  }
}

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS system_modules (
      code TEXT PRIMARY KEY,
      name_ar TEXT NOT NULL,
      description_ar TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '1.0.0',
      is_active INTEGER NOT NULL DEFAULT 0,
      release_notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS app_releases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      module_code TEXT NOT NULL REFERENCES system_modules(code),
      version TEXT NOT NULL,
      release_notes TEXT NOT NULL,
      is_mandatory INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      owner_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      system_type TEXT NOT NULL DEFAULT 'food' REFERENCES system_modules(code),
      status TEXT NOT NULL DEFAULT 'active',
      license_expires_at TEXT NOT NULL,
      offline_grace_hours INTEGER NOT NULL DEFAULT 72,
      permissions_json TEXT NOT NULL DEFAULT '{}',
      last_seen_at TEXT,
      client_version TEXT DEFAULT '1.0.0',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT,
      role TEXT NOT NULL,
      permissions_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'active',
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS password_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS store_settings (
      store_id INTEGER PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
      shop_name TEXT NOT NULL,
      logo_data_url TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'د.ل',
      printer_name TEXT NOT NULL DEFAULT 'الطابعة الافتراضية',
      receipt_size TEXT NOT NULL DEFAULT '80mm',
      auto_print_enabled INTEGER NOT NULL DEFAULT 1,
      barcode_prefix TEXT NOT NULL DEFAULT '',
      auto_backup_enabled INTEGER NOT NULL DEFAULT 1,
      backup_interval_hours INTEGER NOT NULL DEFAULT 24,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      total_debt REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'عام',
      has_barcode INTEGER NOT NULL DEFAULT 1,
      primary_barcode TEXT,
      purchase_price REAL NOT NULL DEFAULT 0,
      sale_price REAL NOT NULL DEFAULT 0,
      stock_qty REAL NOT NULL DEFAULT 0,
      min_stock REAL NOT NULL DEFAULT 5,
      expiry_date TEXT,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      image_url TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS product_barcodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      barcode TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, barcode)
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      invoice_number TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      remaining_amount REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_cost REAL NOT NULL,
      line_total REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS supplier_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'نقدي',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      invoice_number TEXT NOT NULL,
      client_tx_id TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0,
      total_cost REAL NOT NULL DEFAULT 0,
      gross_profit REAL NOT NULL DEFAULT 0,
      items_count INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'نقدي',
      status TEXT NOT NULL DEFAULT 'completed',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, client_tx_id),
      UNIQUE(store_id, invoice_number)
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      product_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_price REAL NOT NULL,
      unit_cost REAL NOT NULL,
      line_total REAL NOT NULL,
      line_cost REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sale_cancellations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      cancelled_by INTEGER REFERENCES users(id),
      cancelled_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS held_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      items_json TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      expense_type TEXT NOT NULL DEFAULT 'تشغيلي',
      amount REAL NOT NULL,
      expense_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'نقدي',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inventory_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL,
      quantity_delta REAL NOT NULL,
      before_qty REAL NOT NULL,
      after_qty REAL NOT NULL,
      reference_id TEXT DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stocktakes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      notes TEXT NOT NULL DEFAULT '',
      total_items_checked INTEGER NOT NULL DEFAULT 0,
      total_variance_value REAL NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stocktake_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stocktake_id INTEGER NOT NULL REFERENCES stocktakes(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      product_name TEXT NOT NULL,
      system_qty REAL NOT NULL,
      actual_qty REAL NOT NULL,
      variance_qty REAL NOT NULL,
      unit_cost REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_closings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      closing_date TEXT NOT NULL,
      sales_total REAL NOT NULL DEFAULT 0,
      cogs_total REAL NOT NULL DEFAULT 0,
      gross_profit REAL NOT NULL DEFAULT 0,
      purchases_total REAL NOT NULL DEFAULT 0,
      expenses_total REAL NOT NULL DEFAULT 0,
      net_profit REAL NOT NULL DEFAULT 0,
      cash_total REAL NOT NULL DEFAULT 0,
      invoices_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      closed_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER,
      user_id INTEGER,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sync_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      client_tx_id TEXT NOT NULL,
      operation_type TEXT NOT NULL,
      status TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      synced_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, client_tx_id)
    );

    CREATE INDEX IF NOT EXISTS idx_products_store ON products(store_id, has_barcode, is_active);
    CREATE INDEX IF NOT EXISTS idx_barcodes_lookup ON product_barcodes(store_id, barcode);
    CREATE INDEX IF NOT EXISTS idx_sales_store_date ON sales(store_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_movements_store_prod ON inventory_movements(store_id, product_id, created_at);

    -- ==================== PHARMACY SYSTEM TABLES (INDEPENDENT) ====================

    CREATE TABLE IF NOT EXISTS pharmacy_drugs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      primary_barcode TEXT NOT NULL,
      manufacturer TEXT NOT NULL DEFAULT '',
      active_ingredient TEXT NOT NULL DEFAULT '',
      concentration TEXT NOT NULL DEFAULT '',
      dosage_form TEXT NOT NULL DEFAULT 'أقراص',
      shelf_location TEXT NOT NULL DEFAULT '',
      purchase_price REAL NOT NULL DEFAULT 0,
      sale_price REAL NOT NULL DEFAULT 0,
      min_stock REAL NOT NULL DEFAULT 5,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pharmacy_drug_barcodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      drug_id INTEGER NOT NULL REFERENCES pharmacy_drugs(id) ON DELETE CASCADE,
      barcode TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, barcode)
    );

    CREATE TABLE IF NOT EXISTS pharmacy_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      drug_id INTEGER NOT NULL REFERENCES pharmacy_drugs(id) ON DELETE CASCADE,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 0,
      purchase_price REAL NOT NULL DEFAULT 0,
      sale_price REAL NOT NULL DEFAULT 0,
      purchase_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, drug_id, batch_number, expiry_date)
    );

    CREATE TABLE IF NOT EXISTS pharmacy_purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
      invoice_number TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      remaining_amount REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pharmacy_purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL REFERENCES pharmacy_purchases(id) ON DELETE CASCADE,
      drug_id INTEGER NOT NULL REFERENCES pharmacy_drugs(id) ON DELETE CASCADE,
      drug_name TEXT NOT NULL,
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_cost REAL NOT NULL,
      sale_price REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pharmacy_sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      invoice_number TEXT NOT NULL,
      client_tx_id TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0,
      total_cost REAL NOT NULL DEFAULT 0,
      gross_profit REAL NOT NULL DEFAULT 0,
      items_count INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL DEFAULT 'نقدي',
      status TEXT NOT NULL DEFAULT 'completed',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, client_tx_id),
      UNIQUE(store_id, invoice_number)
    );

    CREATE TABLE IF NOT EXISTS pharmacy_sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES pharmacy_sales(id) ON DELETE CASCADE,
      drug_id INTEGER NOT NULL REFERENCES pharmacy_drugs(id),
      drug_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_price REAL NOT NULL,
      unit_cost REAL NOT NULL,
      line_total REAL NOT NULL,
      line_cost REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pharmacy_sale_item_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_item_id INTEGER NOT NULL REFERENCES pharmacy_sale_items(id) ON DELETE CASCADE,
      batch_id INTEGER NOT NULL REFERENCES pharmacy_batches(id),
      batch_number TEXT NOT NULL,
      expiry_date TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_cost REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pharmacy_sale_cancellations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      sale_id INTEGER NOT NULL REFERENCES pharmacy_sales(id) ON DELETE CASCADE,
      reason TEXT NOT NULL,
      cancelled_by INTEGER REFERENCES users(id),
      cancelled_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pharmacy_held_invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      items_json TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pharmacy_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      drug_id INTEGER NOT NULL REFERENCES pharmacy_drugs(id) ON DELETE CASCADE,
      batch_id INTEGER REFERENCES pharmacy_batches(id) ON DELETE SET NULL,
      batch_number TEXT NOT NULL DEFAULT '',
      expiry_date TEXT NOT NULL DEFAULT '',
      movement_type TEXT NOT NULL,
      quantity_delta REAL NOT NULL,
      before_qty REAL NOT NULL,
      after_qty REAL NOT NULL,
      reference_id TEXT DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pharmacy_stocktakes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      notes TEXT NOT NULL DEFAULT '',
      total_items_checked INTEGER NOT NULL DEFAULT 0,
      total_variance_value REAL NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS pharmacy_stocktake_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stocktake_id INTEGER NOT NULL REFERENCES pharmacy_stocktakes(id) ON DELETE CASCADE,
      drug_id INTEGER NOT NULL REFERENCES pharmacy_drugs(id) ON DELETE CASCADE,
      batch_id INTEGER REFERENCES pharmacy_batches(id) ON DELETE SET NULL,
      drug_name TEXT NOT NULL,
      batch_number TEXT NOT NULL DEFAULT '',
      system_qty REAL NOT NULL,
      actual_qty REAL NOT NULL,
      variance_qty REAL NOT NULL,
      unit_cost REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pharmacy_daily_closings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      closing_date TEXT NOT NULL,
      sales_total REAL NOT NULL DEFAULT 0,
      cogs_total REAL NOT NULL DEFAULT 0,
      gross_profit REAL NOT NULL DEFAULT 0,
      purchases_total REAL NOT NULL DEFAULT 0,
      expenses_total REAL NOT NULL DEFAULT 0,
      net_profit REAL NOT NULL DEFAULT 0,
      cash_total REAL NOT NULL DEFAULT 0,
      invoices_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      closed_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_pharma_drugs_store ON pharmacy_drugs(store_id, is_active);
    CREATE INDEX IF NOT EXISTS idx_pharma_barcodes_lookup ON pharmacy_drug_barcodes(store_id, barcode);
    CREATE INDEX IF NOT EXISTS idx_pharma_batches_fefo ON pharmacy_batches(store_id, drug_id, expiry_date, quantity);
    CREATE INDEX IF NOT EXISTS idx_pharma_sales_store_date ON pharmacy_sales(store_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_pharma_movements ON pharmacy_movements(store_id, drug_id, created_at);
  `);

  // Seed system module registry (architectural catalog only, no demo store data)
  const insertModule = db.prepare(`
    INSERT OR IGNORE INTO system_modules (code, name_ar, description_ar, version, is_active, release_notes)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertModule.run(
    'food',
    'منظومة المواد الغذائية (FoodSystem)',
    'نقاط البيع، الباركود والمنتجات اليدوية، المخزون والصلاحية، المشتريات والموردين، المصروفات والأرباح',
    '1.0.0',
    1,
    'النسخة الأولى المكتملة لإدارة محلات المواد الغذائية والسوبرماركت'
  );
  db.prepare(`
    INSERT INTO system_modules (code, name_ar, description_ar, version, is_active, release_notes)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name_ar = excluded.name_ar,
      description_ar = excluded.description_ar,
      is_active = 1
  `).run(
    'pharmacy',
    'منظومة إدارة الصيدليات (Pharmacy System)',
    'كاشير بالباركود، إدارة الأدوية والتشغيلات (Batches)، الصرف بنظام FEFO، تنبيهات الصلاحية، المشتريات والأرباح',
    '1.0.0',
    1,
    'نسخة الصيدليات المستقلة بنظام الباركود والتشغيلات والصرف حسب الأقرب انتهاءً (FEFO)'
  );
  const upsertModule = db.prepare(`
    INSERT INTO system_modules (code, name_ar, description_ar, version, is_active, release_notes)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name_ar = excluded.name_ar,
      description_ar = excluded.description_ar,
      is_active = excluded.is_active
  `);
  upsertModule.run(
    'clothing',
    'منظومة الملابس والأحذية',
    'كاشير سريع للملابس مع دعم الألوان والمقاسات والباركود ومربعات البيع السريع والمخزون والتقارير',
    '1.0.0',
    1,
    'منظومة الملابس المتكاملة مع إعدادات إظهار اللون والمقاس بشكل مستقل'
  );
  upsertModule.run(
    'cafe',
    'منظومة الكافيهات والمقاهي',
    'واجهة لمس بمربعات المنتجات وسلة فاتورة علوية دون الاعتماد على الباركود',
    '1.0.0',
    1,
    'منظومة الكافيهات والمقاهي السريعة باللمس والسلة التفاعلية'
  );
  upsertModule.run(
    'cleaning',
    'منظومة مواد التنظيف',
    'مطابقة لمنظومة المواد الغذائية بالباركود ومربعات المنتجات مع تصنيفات مواد التنظيف',
    '1.0.0',
    1,
    'منظومة محلات مواد التنظيف والمنظفات المنزلية والصناعية'
  );
  upsertModule.run(
    'restaurant',
    'منظومة المطاعم وتجهيز الطلبات',
    'كاشير بالمربعات والسلة مع نظام شيف مباشر وإشعارات تجهيز الطلبات لحظياً',
    '1.0.0',
    1,
    'منظومة المطاعم مع ربط فوري بين الكاشير وشاشة الشيف'
  );
  upsertModule.run(
    'bookstore',
    'منظومة المكتبات والقرطاسية',
    'مطابقة تماماً لمنظومة المواد الغذائية بالباركود ومربعات المنتجات مع تصنيفات الكتب والقرطاسية',
    '1.0.0',
    1,
    'منظومة المكتبات والقرطاسية (الكتب، الدفاتر، الأقلام، الأدوات المدرسية والمكتبية)'
  );
  insertModule.run(
    'building_materials',
    'منظومة مواد البناء (مؤجلة)',
    'قيد المناقشة التفصيلية لمواصفات السيراميك والمخازن المتعددة ووحدات القياس قبل التنفيذ',
    '0.1.0',
    0,
    'مؤجلة لحين اعتماد المواصفات النهائية'
  );
  insertModule.run(
    'perfume',
    'منظومة العطور ومستحضرات التجميل',
    'إدارة التركيبات والأوزان والعينات والماركات (مجدولة للمرحلة القادمة)',
    '0.1.0',
    0,
    'قيد التطوير — المرحلة القادمة'
  );
  insertModule.run(
    'electronics',
    'منظومة الإلكترونيات والهواتف',
    'إدارة الأرقام التسلسلية والضمان والصيانة (مجدولة للمرحلة القادمة)',
    '0.1.0',
    0,
    'قيد التطوير — المرحلة القادمة'
  );
  insertModule.run(
    'auto_parts',
    'منظومة قطع غيار السيارات',
    'إدارة أرقام القطع والموديلات والتوافقية (مجدولة للمرحلة القادمة)',
    '0.1.0',
    0,
    'قيد التطوير — المرحلة القادمة'
  );
  insertModule.run(
    'furniture',
    'منظومة الأثاث والأدوات المنزلية',
    'إدارة الطلبات والتوصيل والمخازن المتعددة (مجدولة للمرحلة القادمة)',
    '0.1.0',
    0,
    'قيد التطوير — المرحلة القادمة'
  );

  const releaseExists = db
    .prepare(`SELECT COUNT(*) as c FROM app_releases WHERE module_code = 'food'`)
    .get() as { c: number };
  if (releaseExists.c === 0) {
    db.prepare(
      `INSERT INTO app_releases (module_code, version, release_notes, is_mandatory) VALUES (?, ?, ?, ?)`
    ).run(
      'food',
      '1.0.0',
      'الإصدار الأساسي الأول لمنظومة المواد الغذائية مع دعم العمل بدون إنترنت والمزامنة التلقائية',
      0
    );
  }

  const pharmaReleaseExists = db
    .prepare(`SELECT COUNT(*) as c FROM app_releases WHERE module_code = 'pharmacy'`)
    .get() as { c: number };
  if (pharmaReleaseExists.c === 0) {
    db.prepare(
      `INSERT INTO app_releases (module_code, version, release_notes, is_mandatory) VALUES (?, ?, ?, ?)`
    ).run(
      'pharmacy',
      '1.0.0',
      'الإصدار الأول لمنظومة الصيدليات المستقلة بدعم التشغيلات المتعددة وصرف FEFO والعمل دون إنترنت',
      0
    );
  }

  // Safe incremental column migrations for existing databases
  const settingsCols = db.prepare(`PRAGMA table_info(store_settings)`).all() as Array<{ name: string }>;
  if (!settingsCols.some((c) => c.name === 'auto_print_enabled')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN auto_print_enabled INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!settingsCols.some((c) => c.name === 'auto_barcode_enabled')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN auto_barcode_enabled INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!settingsCols.some((c) => c.name === 'show_manual_products_in_pos')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN show_manual_products_in_pos INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!settingsCols.some((c) => c.name === 'theme_id')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN theme_id TEXT NOT NULL DEFAULT 'navy_blue';`);
  }
  if (!settingsCols.some((c) => c.name === 'theme_primary_color')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN theme_primary_color TEXT NOT NULL DEFAULT '#2563eb';`);
  }
  if (!settingsCols.some((c) => c.name === 'theme_accent_color')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN theme_accent_color TEXT NOT NULL DEFAULT '#10b981';`);
  }
  if (!settingsCols.some((c) => c.name === 'theme_bg_color')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN theme_bg_color TEXT NOT NULL DEFAULT '#0b1120';`);
  }
  if (!settingsCols.some((c) => c.name === 'theme_surface_color')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN theme_surface_color TEXT NOT NULL DEFAULT '#111827';`);
  }
  if (!settingsCols.some((c) => c.name === 'manual_panel_position')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN manual_panel_position TEXT NOT NULL DEFAULT 'bottom';`);
  }
  if (!settingsCols.some((c) => c.name === 'manual_panel_size')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN manual_panel_size TEXT NOT NULL DEFAULT 'medium';`);
  }
  if (!settingsCols.some((c) => c.name === 'clothing_attributes_mode')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN clothing_attributes_mode TEXT NOT NULL DEFAULT 'both';`);
  }
  if (!settingsCols.some((c) => c.name === 'restaurant_default_chef_id')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN restaurant_default_chef_id INTEGER;`);
  }
  if (!settingsCols.some((c) => c.name === 'cashier_layouts_json')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN cashier_layouts_json TEXT NOT NULL DEFAULT '{}';`);
  }
  if (!settingsCols.some((c) => c.name === 'cashier_visual_config_json')) {
    db.exec(`ALTER TABLE store_settings ADD COLUMN cashier_visual_config_json TEXT NOT NULL DEFAULT '{}';`);
  }

  const expenseCols = db.prepare(`PRAGMA table_info(expenses)`).all() as Array<{ name: string }>;
  if (!expenseCols.some((c) => c.name === 'expense_type')) {
    db.exec(`ALTER TABLE expenses ADD COLUMN expense_type TEXT NOT NULL DEFAULT 'تشغيلي';`);
  }

  const storeCols = db.prepare(`PRAGMA table_info(stores)`).all() as Array<{ name: string }>;
  if (!storeCols.some((c) => c.name === 'is_permanent')) {
    db.exec(`ALTER TABLE stores ADD COLUMN is_permanent INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!storeCols.some((c) => c.name === 'license_started_at')) {
    db.exec(`ALTER TABLE stores ADD COLUMN license_started_at TEXT;`);
    db.exec(`UPDATE stores SET license_started_at = created_at WHERE license_started_at IS NULL;`);
  }
  if (!storeCols.some((c) => c.name === 'license_duration_type')) {
    db.exec(`ALTER TABLE stores ADD COLUMN license_duration_type TEXT NOT NULL DEFAULT 'custom';`);
  }
  if (!storeCols.some((c) => c.name === 'license_duration_value')) {
    db.exec(`ALTER TABLE stores ADD COLUMN license_duration_value INTEGER NOT NULL DEFAULT 1;`);
  }

  const prodCols = db.prepare(`PRAGMA table_info(products)`).all() as Array<{ name: string }>;
  if (!prodCols.some((c) => c.name === 'description')) {
    db.exec(`ALTER TABLE products ADD COLUMN description TEXT NOT NULL DEFAULT '';`);
  }
  if (!prodCols.some((c) => c.name === 'sku')) {
    db.exec(`ALTER TABLE products ADD COLUMN sku TEXT NOT NULL DEFAULT '';`);
  }
  if (!prodCols.some((c) => c.name === 'color')) {
    db.exec(`ALTER TABLE products ADD COLUMN color TEXT NOT NULL DEFAULT '';`);
  }
  if (!prodCols.some((c) => c.name === 'size')) {
    db.exec(`ALTER TABLE products ADD COLUMN size TEXT NOT NULL DEFAULT '';`);
  }
  if (!prodCols.some((c) => c.name === 'prep_time_minutes')) {
    db.exec(`ALTER TABLE products ADD COLUMN prep_time_minutes INTEGER;`);
  }

  const salesCols = db.prepare(`PRAGMA table_info(sales)`).all() as Array<{ name: string }>;
  if (!salesCols.some((c) => c.name === 'subtotal_amount')) {
    db.exec(`ALTER TABLE sales ADD COLUMN subtotal_amount REAL NOT NULL DEFAULT 0;`);
  }
  if (!salesCols.some((c) => c.name === 'discount_amount')) {
    db.exec(`ALTER TABLE sales ADD COLUMN discount_amount REAL NOT NULL DEFAULT 0;`);
  }
  if (!salesCols.some((c) => c.name === 'tax_amount')) {
    db.exec(`ALTER TABLE sales ADD COLUMN tax_amount REAL NOT NULL DEFAULT 0;`);
  }
  if (!salesCols.some((c) => c.name === 'cashier_name')) {
    db.exec(`ALTER TABLE sales ADD COLUMN cashier_name TEXT NOT NULL DEFAULT '';`);
  }
  if (!salesCols.some((c) => c.name === 'device_id')) {
    db.exec(`ALTER TABLE sales ADD COLUMN device_id TEXT NOT NULL DEFAULT '';`);
  }

  const saleItemsCols = db.prepare(`PRAGMA table_info(sale_items)`).all() as Array<{ name: string }>;
  if (!saleItemsCols.some((c) => c.name === 'color')) {
    db.exec(`ALTER TABLE sale_items ADD COLUMN color TEXT NOT NULL DEFAULT '';`);
  }
  if (!saleItemsCols.some((c) => c.name === 'size')) {
    db.exec(`ALTER TABLE sale_items ADD COLUMN size TEXT NOT NULL DEFAULT '';`);
  }
  if (!saleItemsCols.some((c) => c.name === 'notes')) {
    db.exec(`ALTER TABLE sale_items ADD COLUMN notes TEXT NOT NULL DEFAULT '';`);
  }

  const drugCols = db.prepare(`PRAGMA table_info(pharmacy_drugs)`).all() as Array<{ name: string }>;
  if (!drugCols.some((c) => c.name === 'description')) {
    db.exec(`ALTER TABLE pharmacy_drugs ADD COLUMN description TEXT NOT NULL DEFAULT '';`);
  }
  if (!drugCols.some((c) => c.name === 'sku')) {
    db.exec(`ALTER TABLE pharmacy_drugs ADD COLUMN sku TEXT NOT NULL DEFAULT '';`);
  }

  // New tables for License History, Barcode Registry & Label Templates, Returns, Cash Ledger, and Smart Notifications
  db.exec(`
    CREATE TABLE IF NOT EXISTS license_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      admin_user_id INTEGER,
      admin_name TEXT NOT NULL DEFAULT 'المدير الرئيسي',
      action TEXT NOT NULL,
      previous_type TEXT NOT NULL DEFAULT '',
      previous_expires_at TEXT NOT NULL DEFAULT '',
      new_type TEXT NOT NULL DEFAULT '',
      new_expires_at TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS barcode_registry (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      system_type TEXT NOT NULL,
      barcode TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, barcode)
    );

    CREATE TABLE IF NOT EXISTS barcode_label_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      label_size TEXT NOT NULL DEFAULT '50x30mm',
      show_shop_name INTEGER NOT NULL DEFAULT 1,
      show_product_name INTEGER NOT NULL DEFAULT 1,
      show_price INTEGER NOT NULL DEFAULT 1,
      show_barcode_image INTEGER NOT NULL DEFAULT 1,
      show_barcode_text INTEGER NOT NULL DEFAULT 1,
      show_extra_info INTEGER NOT NULL DEFAULT 0,
      extra_info_text TEXT NOT NULL DEFAULT '',
      elements_order_json TEXT NOT NULL DEFAULT '["shop_name","product_name","price","barcode","extra_info"]',
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sales_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      return_number TEXT NOT NULL,
      sale_id INTEGER NOT NULL REFERENCES sales(id),
      invoice_number TEXT NOT NULL,
      client_tx_id TEXT NOT NULL,
      item_id INTEGER NOT NULL REFERENCES products(id),
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_price REAL NOT NULL,
      unit_cost REAL NOT NULL,
      total_refund REAL NOT NULL,
      original_payment_method TEXT NOT NULL DEFAULT 'نقدي',
      refund_method TEXT NOT NULL DEFAULT 'نقدي',
      item_condition TEXT NOT NULL DEFAULT 'valid',
      restocked_qty REAL NOT NULL DEFAULT 0,
      damaged_qty REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      cashier_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, return_number)
    );

    CREATE TABLE IF NOT EXISTS pharmacy_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      return_number TEXT NOT NULL,
      sale_id INTEGER NOT NULL REFERENCES pharmacy_sales(id),
      invoice_number TEXT NOT NULL,
      client_tx_id TEXT NOT NULL,
      item_id INTEGER NOT NULL REFERENCES pharmacy_drugs(id),
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_price REAL NOT NULL,
      unit_cost REAL NOT NULL,
      total_refund REAL NOT NULL,
      original_payment_method TEXT NOT NULL DEFAULT 'نقدي',
      refund_method TEXT NOT NULL DEFAULT 'نقدي',
      item_condition TEXT NOT NULL DEFAULT 'valid',
      batch_number TEXT NOT NULL DEFAULT '',
      expiry_date TEXT NOT NULL DEFAULT '',
      restocked_qty REAL NOT NULL DEFAULT 0,
      damaged_qty REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      cashier_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, return_number)
    );

    CREATE TABLE IF NOT EXISTS cash_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      system_type TEXT NOT NULL,
      movement_type TEXT NOT NULL,
      amount REAL NOT NULL,
      direction TEXT NOT NULL,
      reference_id TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notification_settings (
      store_id INTEGER PRIMARY KEY REFERENCES stores(id) ON DELETE CASCADE,
      enable_low_stock INTEGER NOT NULL DEFAULT 1,
      enable_out_of_stock INTEGER NOT NULL DEFAULT 1,
      enable_expiry_soon INTEGER NOT NULL DEFAULT 1,
      enable_expired INTEGER NOT NULL DEFAULT 1,
      enable_unsold INTEGER NOT NULL DEFAULT 1,
      enable_sale_completed INTEGER NOT NULL DEFAULT 0,
      enable_return_completed INTEGER NOT NULL DEFAULT 1,
      enable_print_failed INTEGER NOT NULL DEFAULT 1,
      enable_backup_failed INTEGER NOT NULL DEFAULT 1,
      low_stock_threshold_override INTEGER NOT NULL DEFAULT 0,
      expiry_warning_days INTEGER NOT NULL DEFAULT 60,
      unsold_days_threshold INTEGER NOT NULL DEFAULT 30,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      system_type TEXT NOT NULL,
      event_key TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'warning',
      entity_type TEXT NOT NULL DEFAULT '',
      entity_id TEXT NOT NULL DEFAULT '',
      batch_number TEXT NOT NULL DEFAULT '',
      expiry_date TEXT NOT NULL DEFAULT '',
      target_tab TEXT NOT NULL DEFAULT 'pos',
      is_read INTEGER NOT NULL DEFAULT 0,
      is_dismissed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, event_key)
    );

    CREATE INDEX IF NOT EXISTS idx_barcode_registry_lookup ON barcode_registry(store_id, barcode);
    CREATE INDEX IF NOT EXISTS idx_sales_returns_store ON sales_returns(store_id, sale_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_pharmacy_returns_store ON pharmacy_returns(store_id, sale_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_store ON notifications(store_id, is_dismissed, is_read, created_at);

    CREATE TABLE IF NOT EXISTS store_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      device_name TEXT NOT NULL DEFAULT 'جهاز كاشير',
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_name TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, device_id)
    );

    CREATE TABLE IF NOT EXISTS restaurant_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      order_number TEXT NOT NULL,
      sale_id INTEGER REFERENCES sales(id) ON DELETE SET NULL,
      invoice_number TEXT NOT NULL DEFAULT '',
      client_tx_id TEXT NOT NULL,
      table_or_label TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      assigned_chef_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      assigned_chef_name TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      cashier_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      cashier_name TEXT NOT NULL DEFAULT '',
      total_amount REAL NOT NULL DEFAULT 0,
      received_at TEXT,
      completed_at TEXT,
      delivered_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(store_id, client_tx_id)
    );

    CREATE TABLE IF NOT EXISTS restaurant_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES restaurant_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL,
      product_name TEXT NOT NULL,
      quantity REAL NOT NULL,
      unit_price REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS restaurant_daily_counters (
      store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
      order_date TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (store_id, order_date)
    );

    CREATE INDEX IF NOT EXISTS idx_restaurant_orders_store ON restaurant_orders(store_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_store_devices_store ON store_devices(store_id, last_seen_at);

    CREATE TABLE IF NOT EXISTS email_otp_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'owner_activation',
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      expires_at TEXT NOT NULL,
      resend_available_at TEXT NOT NULL,
      used_at TEXT,
      invalidated_at TEXT,
      delivery_status TEXT NOT NULL DEFAULT 'pending',
      delivery_provider TEXT NOT NULL DEFAULT '',
      delivery_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_email_otp_email ON email_otp_codes(email, purpose, created_at);
    CREATE INDEX IF NOT EXISTS idx_email_otp_user ON email_otp_codes(user_id, purpose, created_at);

    CREATE TABLE IF NOT EXISTS user_module_permissions (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      module_code TEXT NOT NULL REFERENCES system_modules(code) ON DELETE CASCADE,
      granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, module_code)
    );

    CREATE INDEX IF NOT EXISTS idx_user_module_perms_user ON user_module_permissions(user_id);
  `);

  // Safe incremental columns for OTP email verification
  const userCols = db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'email_verified_at')) {
    db.exec(`ALTER TABLE users ADD COLUMN email_verified_at TEXT;`);
  }
  const tokenCols = db.prepare(`PRAGMA table_info(password_tokens)`).all() as Array<{ name: string }>;
  if (!tokenCols.some((c) => c.name === 'purpose')) {
    db.exec(`ALTER TABLE password_tokens ADD COLUMN purpose TEXT NOT NULL DEFAULT 'legacy';`);
  }

  // Safe incremental columns for restaurant daily sequential numbering & kitchen ETA snapshots
  const orderCols = db.prepare(`PRAGMA table_info(restaurant_orders)`).all() as Array<{ name: string }>;
  if (!orderCols.some((c) => c.name === 'order_date')) {
    db.exec(`ALTER TABLE restaurant_orders ADD COLUMN order_date TEXT NOT NULL DEFAULT '';`);
  }
  if (!orderCols.some((c) => c.name === 'daily_order_number')) {
    db.exec(`ALTER TABLE restaurant_orders ADD COLUMN daily_order_number INTEGER;`);
  }
  if (!orderCols.some((c) => c.name === 'estimated_wait_minutes')) {
    db.exec(`ALTER TABLE restaurant_orders ADD COLUMN estimated_wait_minutes INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!orderCols.some((c) => c.name === 'estimated_prep_minutes')) {
    db.exec(`ALTER TABLE restaurant_orders ADD COLUMN estimated_prep_minutes INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!orderCols.some((c) => c.name === 'estimated_delivery_minutes')) {
    db.exec(`ALTER TABLE restaurant_orders ADD COLUMN estimated_delivery_minutes INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!orderCols.some((c) => c.name === 'estimated_ready_at')) {
    db.exec(`ALTER TABLE restaurant_orders ADD COLUMN estimated_ready_at TEXT;`);
  }
  if (!orderCols.some((c) => c.name === 'is_eta_approximate')) {
    db.exec(`ALTER TABLE restaurant_orders ADD COLUMN is_eta_approximate INTEGER NOT NULL DEFAULT 1;`);
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_restaurant_orders_daily ON restaurant_orders(store_id, order_date, daily_order_number);`
  );

  // Repair any restaurant products mistakenly categorized as clothing without deleting product records
  db.exec(`
    UPDATE products
    SET category = 'وجبات رئيسية'
    WHERE category = 'ملابس رجالية'
      AND store_id IN (SELECT id FROM stores WHERE system_type = 'restaurant');
  `);

  // Backfill user_module_permissions for existing store users so no current account loses access
  db.exec(`
    INSERT OR IGNORE INTO user_module_permissions (user_id, module_code)
    SELECT u.id, s.system_type
    FROM users u
    JOIN stores s ON s.id = u.store_id
    WHERE u.role != 'super_admin'
      AND u.store_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM user_module_permissions ump WHERE ump.user_id = u.id
      );
  `);

  // Backfill existing product & pharmacy barcodes into permanent barcode_registry ledger
  db.exec(`
    INSERT OR IGNORE INTO barcode_registry (store_id, system_type, barcode, entity_type, entity_id)
    SELECT store_id, 'food', barcode, 'product', product_id FROM product_barcodes;

    INSERT OR IGNORE INTO barcode_registry (store_id, system_type, barcode, entity_type, entity_id)
    SELECT store_id, 'pharmacy', barcode, 'pharmacy_drug', drug_id FROM pharmacy_drug_barcodes;
  `);
  checkpointDatabase('PASSIVE');
}

initSchema();
