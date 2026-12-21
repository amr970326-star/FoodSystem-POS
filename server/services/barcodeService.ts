import crypto from 'node:crypto';
import { db, withTransaction } from '../db.ts';
import { logAudit } from './foodBusinessService.ts';

export interface BarcodeLabelTemplateRecord {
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

const VALID_LABEL_SIZES = new Set(['38x25mm', '40x30mm', '50x30mm', '58x40mm', '60x40mm']);

/**
 * Checks whether a barcode already exists anywhere in the store's permanent registry
 * or active product/drug barcode tables. Never reuses previously allocated codes.
 */
export function assertBarcodeAvailable(
  storeId: number,
  barcode: string,
  excludeEntityType?: 'product' | 'pharmacy_drug',
  excludeEntityId?: number
): void {
  const clean = barcode.trim();
  if (!clean) {
    throw new Error('الباركود لا يمكن أن يكون فارغاً.');
  }

  const reg = db
    .prepare(`SELECT entity_type, entity_id FROM barcode_registry WHERE store_id = ? AND barcode = ?`)
    .get(storeId, clean) as { entity_type: string; entity_id: number | null } | undefined;

  if (reg) {
    const isUnclaimedReserved = reg.entity_type === 'reserved' && reg.entity_id === null;
    const isSameEntity =
      excludeEntityType &&
      excludeEntityId &&
      reg.entity_type === excludeEntityType &&
      Number(reg.entity_id) === Number(excludeEntityId);
    if (!isUnclaimedReserved && !isSameEntity) {
      throw new Error(`الباركود (${clean}) مستخدم أو محجوز مسبقاً في السجل الدائم ولا يمكن تكراره.`);
    }
  }

  const foodConflict = db
    .prepare(
      `SELECT pb.product_id, p.name FROM product_barcodes pb
       JOIN products p ON p.id = pb.product_id
       WHERE pb.store_id = ? AND pb.barcode = ? AND p.is_active = 1`
    )
    .get(storeId, clean) as { product_id: number; name: string } | undefined;
  if (foodConflict && !(excludeEntityType === 'product' && foodConflict.product_id === excludeEntityId)) {
    throw new Error(`الباركود (${clean}) مسجل مسبقاً للمنتج: ${foodConflict.name}`);
  }

  const pharmaConflict = db
    .prepare(
      `SELECT pb.drug_id, d.name FROM pharmacy_drug_barcodes pb
       JOIN pharmacy_drugs d ON d.id = pb.drug_id
       WHERE pb.store_id = ? AND pb.barcode = ? AND d.is_active = 1`
    )
    .get(storeId, clean) as { drug_id: number; name: string } | undefined;
  if (pharmaConflict && !(excludeEntityType === 'pharmacy_drug' && pharmaConflict.drug_id === excludeEntityId)) {
    throw new Error(`الباركود (${clean}) مسجل مسبقاً للدواء: ${pharmaConflict.name}`);
  }
}

export function registerBarcodeInLedger(
  storeId: number,
  systemType: 'food' | 'pharmacy',
  barcode: string,
  entityType: 'product' | 'pharmacy_drug' | 'reserved',
  entityId: number | null
): void {
  const clean = barcode.trim();
  if (!clean) return;
  const existing = db
    .prepare(`SELECT id, entity_type, entity_id FROM barcode_registry WHERE store_id = ? AND barcode = ?`)
    .get(storeId, clean) as { id: number; entity_type: string; entity_id: number | null } | undefined;

  if (existing) {
    if (
      (existing.entity_type === 'reserved' && existing.entity_id === null) ||
      (existing.entity_type === entityType && (existing.entity_id === entityId || existing.entity_id === null))
    ) {
      db.prepare(`UPDATE barcode_registry SET entity_type = ?, entity_id = COALESCE(?, entity_id) WHERE id = ?`).run(
        entityType,
        entityId,
        existing.id
      );
      return;
    }
    throw new Error(`تعذر تسجيل الباركود (${clean}) لأنه مستخدم مسبقاً.`);
  }

  db.prepare(
    `INSERT INTO barcode_registry (store_id, system_type, barcode, entity_type, entity_id)
     VALUES (?, ?, ?, ?, ?)`
  ).run(storeId, systemType, clean, entityType, entityId);
}

/**
 * Generates a guaranteed-unique Code 128 barcode inside BEGIN IMMEDIATE transaction
 * and permanently reserves it in barcode_registry so concurrent calls never collide.
 */
export function generateUniqueCode128BarcodeUnsafeInTx(
  storeId: number,
  systemType: 'food' | 'pharmacy',
  prefixOverride?: string,
  entityType: 'product' | 'pharmacy_drug' | 'reserved' = 'reserved',
  entityId: number | null = null
): string {
  const settings = db
    .prepare(`SELECT barcode_prefix FROM store_settings WHERE store_id = ?`)
    .get(storeId) as { barcode_prefix?: string } | undefined;

  const rawPrefix = (prefixOverride !== undefined ? prefixOverride : settings?.barcode_prefix || '').trim();
  const cleanPrefix = rawPrefix.replace(/[^A-Za-z0-9]/g, '').slice(0, 6);
  const sysPrefix = systemType === 'pharmacy' ? 'PH' : 'FS';
  const storeCode = String(storeId).padStart(2, '0');

  const countRow = db
    .prepare(`SELECT COUNT(*) as c FROM barcode_registry WHERE store_id = ?`)
    .get(storeId) as { c: number };
  let seq = Number(countRow.c || 0) + 1;

  for (let attempt = 0; attempt < 250; attempt++) {
    const entropy = crypto.randomInt(100, 999);
    const candidate = `${cleanPrefix || sysPrefix}${storeCode}${String(seq + attempt).padStart(5, '0')}${entropy}`;

    const regConflict = db
      .prepare(`SELECT id FROM barcode_registry WHERE store_id = ? AND barcode = ?`)
      .get(storeId, candidate);
    const foodConflict = db
      .prepare(`SELECT id FROM product_barcodes WHERE store_id = ? AND barcode = ?`)
      .get(storeId, candidate);
    const pharmaConflict = db
      .prepare(`SELECT id FROM pharmacy_drug_barcodes WHERE store_id = ? AND barcode = ?`)
      .get(storeId, candidate);

    if (!regConflict && !foodConflict && !pharmaConflict) {
      db.prepare(
        `INSERT INTO barcode_registry (store_id, system_type, barcode, entity_type, entity_id)
         VALUES (?, ?, ?, ?, ?)`
      ).run(storeId, systemType, candidate, entityType, entityId);
      return candidate;
    }
    seq += 7;
  }

  throw new Error('تعذر توليد باركود فريد حالياً. يرجى المحاولة مرة أخرى.');
}

export function generateStandaloneUniqueBarcode(
  storeId: number,
  systemType: 'food' | 'pharmacy',
  prefixOverride?: string
): string {
  return withTransaction(() =>
    generateUniqueCode128BarcodeUnsafeInTx(storeId, systemType, prefixOverride, 'reserved', null)
  );
}

/**
 * Creates a product/drug directly from Settings «إنشاء باركود» and saves both item and barcode atomically.
 */
export function createItemWithBarcodeFromSettings(
  storeId: number,
  userId: number,
  systemType: 'food' | 'pharmacy',
  input: {
    name: string;
    sale_price: number;
    purchase_price?: number;
    description?: string;
    sku?: string;
    barcode?: string;
    stock_qty?: number;
    category?: string;
    batch_number?: string;
    expiry_date?: string;
  }
) {
  const cleanName = (input.name || '').trim();
  if (!cleanName) throw new Error('اسم المنتج مطلوب لإنشاء الباركود.');
  const salePrice = Number(input.sale_price);
  if (!Number.isFinite(salePrice) || salePrice < 0) {
    throw new Error('سعر البيع يجب أن يكون رقماً صحيحاً غير سالب.');
  }
  const purchasePrice = Math.max(0, Number(input.purchase_price || 0));
  const description = (input.description || '').trim();
  const sku = (input.sku || '').trim();
  const manualBarcode = (input.barcode || '').trim();

  return withTransaction(() => {
    const finalBarcode = manualBarcode
      ? (() => {
          assertBarcodeAvailable(storeId, manualBarcode);
          return manualBarcode;
        })()
      : generateUniqueCode128BarcodeUnsafeInTx(storeId, systemType, undefined, 'reserved', null);

    if (systemType === 'food') {
      const qty = Math.max(0, Number(input.stock_qty || 0));
      const info = db
        .prepare(
          `INSERT INTO products
           (store_id, name, category, has_barcode, primary_barcode, purchase_price, sale_price, stock_qty, min_stock, description, sku)
           VALUES (?, ?, ?, 1, ?, ?, ?, ?, 5, ?, ?)`
        )
        .run(
          storeId,
          cleanName,
          input.category?.trim() || 'مواد غذائية',
          finalBarcode,
          purchasePrice,
          salePrice,
          qty,
          description,
          sku
        );
      const productId = Number(info.lastInsertRowid);

      db.prepare(`INSERT INTO product_barcodes (store_id, product_id, barcode) VALUES (?, ?, ?)`).run(
        storeId,
        productId,
        finalBarcode
      );

      db.prepare(
        `INSERT INTO barcode_registry (store_id, system_type, barcode, entity_type, entity_id)
         VALUES (?, 'food', ?, 'product', ?)
         ON CONFLICT(store_id, barcode) DO UPDATE SET entity_type = 'product', entity_id = excluded.entity_id`
      ).run(storeId, finalBarcode, productId);

      logAudit(storeId, userId, 'SETTINGS_CREATE_BARCODE_PRODUCT', 'product', String(productId), {
        name: cleanName,
        barcode: finalBarcode,
      });

      const product = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId) as Record<string, unknown>;
      return {
        systemType: 'food',
        barcode: finalBarcode,
        item: { ...product, barcodes: [finalBarcode] },
      };
    }

    // Pharmacy Drug Creation from Settings (preserving batch/expiry isolation)
    const info = db
      .prepare(
        `INSERT INTO pharmacy_drugs
         (store_id, name, primary_barcode, purchase_price, sale_price, min_stock, description, sku)
         VALUES (?, ?, ?, ?, ?, 5, ?, ?)`
      )
      .run(storeId, cleanName, finalBarcode, purchasePrice, salePrice, description, sku);
    const drugId = Number(info.lastInsertRowid);

    db.prepare(`INSERT INTO pharmacy_drug_barcodes (store_id, drug_id, barcode) VALUES (?, ?, ?)`).run(
      storeId,
      drugId,
      finalBarcode
    );

    db.prepare(
      `INSERT INTO barcode_registry (store_id, system_type, barcode, entity_type, entity_id)
       VALUES (?, 'pharmacy', ?, 'pharmacy_drug', ?)
       ON CONFLICT(store_id, barcode) DO UPDATE SET entity_type = 'pharmacy_drug', entity_id = excluded.entity_id`
    ).run(storeId, finalBarcode, drugId);

    const qty = Math.max(0, Number(input.stock_qty || 0));
    if (input.batch_number?.trim() && input.expiry_date?.trim()) {
      const bInfo = db
        .prepare(
          `INSERT INTO pharmacy_batches
           (store_id, drug_id, batch_number, expiry_date, quantity, purchase_price, sale_price)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(storeId, drugId, input.batch_number.trim(), input.expiry_date.trim(), qty, purchasePrice, salePrice);
      if (qty > 0) {
        db.prepare(
          `INSERT INTO pharmacy_movements
           (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, ?, ?, ?, 'batch_adjustment', ?, 0, ?, ?, 'إضافة تشغيلة مع إنشاء باركود', ?)`
        ).run(
          storeId,
          drugId,
          Number(bInfo.lastInsertRowid),
          input.batch_number.trim(),
          input.expiry_date.trim(),
          qty,
          qty,
          `BC-${drugId}`,
          userId
        );
      }
    }

    logAudit(storeId, userId, 'SETTINGS_CREATE_BARCODE_DRUG', 'pharmacy_drug', String(drugId), {
      name: cleanName,
      barcode: finalBarcode,
    });

    const drug = db.prepare(`SELECT * FROM pharmacy_drugs WHERE id = ?`).get(drugId) as Record<string, unknown>;
    return {
      systemType: 'pharmacy',
      barcode: finalBarcode,
      item: { ...drug, barcodes: [finalBarcode] },
    };
  });
}

// ==================== BARCODE LABEL TEMPLATES ====================

export function listBarcodeTemplates(storeId: number): BarcodeLabelTemplateRecord[] {
  const rows = db
    .prepare(`SELECT * FROM barcode_label_templates WHERE store_id = ? ORDER BY is_default DESC, id ASC`)
    .all(storeId) as unknown as BarcodeLabelTemplateRecord[];

  if (rows.length > 0) return rows;

  const info = db
    .prepare(
      `INSERT INTO barcode_label_templates
       (store_id, name, label_size, show_shop_name, show_product_name, show_price, show_barcode_image, show_barcode_text, show_extra_info, extra_info_text, elements_order_json, is_default)
       VALUES (?, 'القالب الافتراضي 50x30', '50x30mm', 1, 1, 1, 1, 1, 0, '', ?, 1)`
    )
    .run(storeId, JSON.stringify(['shop_name', 'product_name', 'price', 'barcode', 'extra_info']));

  return [
    db
      .prepare(`SELECT * FROM barcode_label_templates WHERE id = ?`)
      .get(info.lastInsertRowid) as unknown as BarcodeLabelTemplateRecord,
  ];
}

export function upsertBarcodeTemplate(
  storeId: number,
  input: {
    id?: number;
    name: string;
    label_size: string;
    show_shop_name: boolean;
    show_product_name: boolean;
    show_price: boolean;
    show_barcode_image: boolean;
    show_barcode_text: boolean;
    show_extra_info: boolean;
    extra_info_text?: string;
    elements_order: string[];
    is_default?: boolean;
  }
): BarcodeLabelTemplateRecord {
  const cleanName = (input.name || '').trim();
  if (!cleanName) throw new Error('اسم قالب الملصق مطلوب.');
  const size = VALID_LABEL_SIZES.has(input.label_size) ? input.label_size : '50x30mm';
  const orderJson = JSON.stringify(
    Array.isArray(input.elements_order) && input.elements_order.length > 0
      ? input.elements_order
      : ['shop_name', 'product_name', 'price', 'barcode', 'extra_info']
  );

  return withTransaction(() => {
    if (input.is_default) {
      db.prepare(`UPDATE barcode_label_templates SET is_default = 0 WHERE store_id = ?`).run(storeId);
    }

    if (input.id) {
      const existing = db
        .prepare(`SELECT id FROM barcode_label_templates WHERE id = ? AND store_id = ?`)
        .get(input.id, storeId);
      if (!existing) throw new Error('القالب غير موجود.');

      db.prepare(
        `UPDATE barcode_label_templates
         SET name = ?, label_size = ?, show_shop_name = ?, show_product_name = ?,
             show_price = ?, show_barcode_image = ?, show_barcode_text = ?,
             show_extra_info = ?, extra_info_text = ?, elements_order_json = ?,
             is_default = ?, updated_at = datetime('now')
         WHERE id = ? AND store_id = ?`
      ).run(
        cleanName,
        size,
        input.show_shop_name ? 1 : 0,
        input.show_product_name ? 1 : 0,
        input.show_price ? 1 : 0,
        input.show_barcode_image ? 1 : 0,
        input.show_barcode_text ? 1 : 0,
        input.show_extra_info ? 1 : 0,
        (input.extra_info_text || '').trim(),
        orderJson,
        input.is_default ? 1 : 0,
        input.id,
        storeId
      );
      return db
        .prepare(`SELECT * FROM barcode_label_templates WHERE id = ?`)
        .get(input.id) as unknown as BarcodeLabelTemplateRecord;
    }

    const info = db
      .prepare(
        `INSERT INTO barcode_label_templates
         (store_id, name, label_size, show_shop_name, show_product_name, show_price, show_barcode_image, show_barcode_text, show_extra_info, extra_info_text, elements_order_json, is_default)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        storeId,
        cleanName,
        size,
        input.show_shop_name ? 1 : 0,
        input.show_product_name ? 1 : 0,
        input.show_price ? 1 : 0,
        input.show_barcode_image ? 1 : 0,
        input.show_barcode_text ? 1 : 0,
        input.show_extra_info ? 1 : 0,
        (input.extra_info_text || '').trim(),
        orderJson,
        input.is_default ? 1 : 0
      );

    return db
      .prepare(`SELECT * FROM barcode_label_templates WHERE id = ?`)
      .get(info.lastInsertRowid) as unknown as BarcodeLabelTemplateRecord;
  });
}

export function deleteBarcodeTemplate(storeId: number, templateId: number): void {
  const count = (
    db.prepare(`SELECT COUNT(*) as c FROM barcode_label_templates WHERE store_id = ?`).get(storeId) as { c: number }
  ).c;
  if (count <= 1) {
    throw new Error('يجب الإبقاء على قالب واحد على الأقل.');
  }
  db.prepare(`DELETE FROM barcode_label_templates WHERE id = ? AND store_id = ?`).run(templateId, storeId);
}
