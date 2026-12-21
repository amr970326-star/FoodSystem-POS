import crypto from 'node:crypto';
import { db, withTransaction } from '../db.ts';
import {
  assertBarcodeAvailable,
  generateUniqueCode128BarcodeUnsafeInTx,
  registerBarcodeInLedger,
} from './barcodeService.ts';
import { logAudit, resolveUnifiedPeriodBounds, type UnifiedReportPeriod } from './foodBusinessService.ts';
import { emitStoreNotification } from './notificationService.ts';
import { getStoreCashBalance } from './returnsService.ts';

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function diffDaysFromToday(dateStr: string, todayIso: string): number {
  const targetMs = Date.parse(`${dateStr.slice(0, 10)}T00:00:00Z`);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  if (Number.isNaN(targetMs) || Number.isNaN(todayMs)) return 0;
  return Math.floor((targetMs - todayMs) / 86_400_000);
}

// ==================== DRUGS & MULTI-BATCH INVENTORY ====================

export function listPharmacyDrugs(storeId: number) {
  const todayIso = getTodayIso();
  const drugs = db
    .prepare(
      `SELECT d.*, s.name as supplier_name
       FROM pharmacy_drugs d
       LEFT JOIN suppliers s ON s.id = d.supplier_id
       WHERE d.store_id = ? AND d.is_active = 1
       ORDER BY d.id DESC`
    )
    .all(storeId) as Array<Record<string, unknown>>;

  const barcodes = db
    .prepare(`SELECT drug_id, barcode FROM pharmacy_drug_barcodes WHERE store_id = ?`)
    .all(storeId) as Array<{ drug_id: number; barcode: string }>;

  const batches = db
    .prepare(
      `SELECT * FROM pharmacy_batches
       WHERE store_id = ?
       ORDER BY date(expiry_date) ASC, id ASC`
    )
    .all(storeId) as Array<Record<string, unknown>>;

  const barcodeMap = new Map<number, string[]>();
  for (const b of barcodes) {
    const arr = barcodeMap.get(b.drug_id) ?? [];
    arr.push(b.barcode);
    barcodeMap.set(b.drug_id, arr);
  }

  const batchMap = new Map<number, Array<Record<string, unknown>>>();
  for (const batch of batches) {
    const dId = Number(batch.drug_id);
    const exp = String(batch.expiry_date || '');
    const days = diffDaysFromToday(exp, todayIso);
    const enriched = {
      ...batch,
      is_expired: days < 0,
      days_to_expiry: days,
    };
    const arr = batchMap.get(dId) ?? [];
    arr.push(enriched);
    batchMap.set(dId, arr);
  }

  return drugs.map((d) => {
    const dId = Number(d.id);
    const dBatches = batchMap.get(dId) ?? [];
    let validStock = 0;
    let expiredStock = 0;
    let nearestExpiry: string | null = null;
    let nearestBatchNumber: string | null = null;

    for (const b of dBatches) {
      const qty = Number(b.quantity || 0);
      if (b.is_expired) {
        expiredStock += qty;
      } else {
        validStock += qty;
        if (qty > 0 && !nearestExpiry) {
          nearestExpiry = String(b.expiry_date);
          nearestBatchNumber = String(b.batch_number);
        }
      }
    }

    return {
      ...d,
      barcodes: barcodeMap.get(dId) ?? [],
      batches: dBatches,
      valid_stock_qty: Number(validStock.toFixed(3)),
      expired_stock_qty: Number(expiredStock.toFixed(3)),
      total_stock_qty: Number((validStock + expiredStock).toFixed(3)),
      nearest_expiry_date: nearestExpiry,
      nearest_batch_number: nearestBatchNumber,
    };
  });
}

export function upsertPharmacyDrug(
  storeId: number,
  userId: number,
  input: {
    id?: number;
    name: string;
    barcodes?: string[];
    auto_generate_barcode?: boolean;
    manufacturer?: string;
    active_ingredient?: string;
    concentration?: string;
    dosage_form?: string;
    shelf_location?: string;
    description?: string;
    sku?: string;
    purchase_price: number;
    sale_price: number;
    min_stock: number;
    supplier_id?: number | null;
    initial_batch?: {
      batch_number: string;
      expiry_date: string;
      quantity: number;
    };
  }
) {
  const cleanName = (input.name || '').trim();
  if (!cleanName) throw new Error('اسم الدواء مطلوب.');

  const purchasePrice = Number(input.purchase_price);
  const salePrice = Number(input.sale_price);
  const minStock = Number(input.min_stock);
  if (!Number.isFinite(purchasePrice) || purchasePrice < 0 || !Number.isFinite(salePrice) || salePrice < 0) {
    throw new Error('الأسعار غير صالحة.');
  }

  return withTransaction(() => {
    const settingsRow = db
      .prepare(`SELECT auto_barcode_enabled FROM store_settings WHERE store_id = ?`)
      .get(storeId) as { auto_barcode_enabled?: number } | undefined;
    const autoBarcodeEnabled = Number(settingsRow?.auto_barcode_enabled ?? 1) === 1;

    let cleanBarcodes = Array.from(new Set((input.barcodes ?? []).map((b) => b.trim()).filter(Boolean)));
    if (cleanBarcodes.length === 0) {
      if (autoBarcodeEnabled || input.auto_generate_barcode) {
        const generated = generateUniqueCode128BarcodeUnsafeInTx(
          storeId,
          'pharmacy',
          undefined,
          'reserved',
          null
        );
        cleanBarcodes = [generated];
      } else {
        throw new Error('جميع الأدوية في الصيدلية تتطلب تسجيل باركود واحد على الأقل.');
      }
    }

    for (const bc of cleanBarcodes) {
      assertBarcodeAvailable(storeId, bc, 'pharmacy_drug', input.id);
    }

    const primaryBarcode = cleanBarcodes[0];
    let drugId = input.id;

    if (drugId) {
      const existing = db
        .prepare(`SELECT id FROM pharmacy_drugs WHERE id = ? AND store_id = ? AND is_active = 1`)
        .get(drugId, storeId);
      if (!existing) throw new Error('الدواء غير موجود.');

      db.prepare(
        `UPDATE pharmacy_drugs
         SET name = ?, primary_barcode = ?, manufacturer = ?, active_ingredient = ?,
             concentration = ?, dosage_form = ?, shelf_location = ?, description = ?, sku = ?,
             purchase_price = ?, sale_price = ?, min_stock = ?, supplier_id = ?,
             updated_at = datetime('now')
         WHERE id = ? AND store_id = ?`
      ).run(
        cleanName,
        primaryBarcode,
        input.manufacturer?.trim() || '',
        input.active_ingredient?.trim() || '',
        input.concentration?.trim() || '',
        input.dosage_form?.trim() || 'أقراص',
        input.shelf_location?.trim() || '',
        input.description?.trim() || '',
        input.sku?.trim() || '',
        purchasePrice,
        salePrice,
        Number.isFinite(minStock) ? Math.max(0, minStock) : 5,
        input.supplier_id || null,
        drugId,
        storeId
      );
    } else {
      const info = db
        .prepare(
          `INSERT INTO pharmacy_drugs
           (store_id, name, primary_barcode, manufacturer, active_ingredient, concentration,
            dosage_form, shelf_location, description, sku, purchase_price, sale_price, min_stock, supplier_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          storeId,
          cleanName,
          primaryBarcode,
          input.manufacturer?.trim() || '',
          input.active_ingredient?.trim() || '',
          input.concentration?.trim() || '',
          input.dosage_form?.trim() || 'أقراص',
          input.shelf_location?.trim() || '',
          input.description?.trim() || '',
          input.sku?.trim() || '',
          purchasePrice,
          salePrice,
          Number.isFinite(minStock) ? Math.max(0, minStock) : 5,
          input.supplier_id || null
        );
      drugId = Number(info.lastInsertRowid);

      if (input.initial_batch) {
        const batchNo = input.initial_batch.batch_number?.trim();
        const expiryDate = input.initial_batch.expiry_date?.trim();
        const qty = Number(input.initial_batch.quantity || 0);
        if (!batchNo || !expiryDate) {
          throw new Error('رقم التشغيلة وتاريخ الصلاحية مطلوبان للتشغيلة الأولى.');
        }
        if (qty < 0) throw new Error('الكمية لا يمكن أن تكون سالبة.');

        const bInfo = db
          .prepare(
            `INSERT INTO pharmacy_batches
             (store_id, drug_id, batch_number, expiry_date, quantity, purchase_price, sale_price)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(storeId, drugId, batchNo, expiryDate, qty, purchasePrice, salePrice);

        if (qty > 0) {
          db.prepare(
            `INSERT INTO pharmacy_movements
             (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
             VALUES (?, ?, ?, ?, ?, 'batch_adjustment', ?, 0, ?, ?, ?, ?)`
          ).run(
            storeId,
            drugId,
            Number(bInfo.lastInsertRowid),
            batchNo,
            expiryDate,
            qty,
            qty,
            `INIT-${drugId}`,
            `رصيد افتتاحي للتشغيلة ${batchNo}`,
            userId
          );
        }
      }
    }

    db.prepare(`DELETE FROM pharmacy_drug_barcodes WHERE store_id = ? AND drug_id = ?`).run(storeId, drugId);
    const insBc = db.prepare(`INSERT INTO pharmacy_drug_barcodes (store_id, drug_id, barcode) VALUES (?, ?, ?)`);
    for (const bc of cleanBarcodes) {
      insBc.run(storeId, drugId, bc);
      registerBarcodeInLedger(storeId, 'pharmacy', bc, 'pharmacy_drug', drugId);
    }

    logAudit(storeId, userId, input.id ? 'PHARMA_UPDATE_DRUG' : 'PHARMA_CREATE_DRUG', 'pharmacy_drug', String(drugId), {
      name: cleanName,
      barcodes: cleanBarcodes,
    });

    const list = listPharmacyDrugs(storeId);
    return list.find((d) => Number((d as Record<string, unknown>).id) === drugId);
  });
}

export function addOrUpdatePharmacyBatch(
  storeId: number,
  userId: number,
  drugId: number,
  input: {
    batchId?: number;
    batch_number: string;
    expiry_date: string;
    quantity: number;
    purchase_price?: number;
    sale_price?: number;
  }
) {
  const batchNumber = (input.batch_number || '').trim();
  const expiryDate = (input.expiry_date || '').trim();
  const qty = Number(input.quantity);
  if (!batchNumber || !expiryDate) throw new Error('رقم التشغيلة وتاريخ الصلاحية مطلوبان.');
  if (!Number.isFinite(qty) || qty < 0) throw new Error('كمية التشغيلة غير صالحة.');

  return withTransaction(() => {
    const drug = db
      .prepare(`SELECT id, name, purchase_price, sale_price FROM pharmacy_drugs WHERE id = ? AND store_id = ? AND is_active = 1`)
      .get(drugId, storeId) as { id: number; name: string; purchase_price: number; sale_price: number } | undefined;
    if (!drug) throw new Error('الدواء غير موجود.');

    const pPrice =
      input.purchase_price !== undefined && Number.isFinite(Number(input.purchase_price))
        ? Number(input.purchase_price)
        : drug.purchase_price;
    const sPrice =
      input.sale_price !== undefined && Number.isFinite(Number(input.sale_price))
        ? Number(input.sale_price)
        : drug.sale_price;

    if (input.batchId) {
      const existing = db
        .prepare(`SELECT * FROM pharmacy_batches WHERE id = ? AND store_id = ? AND drug_id = ?`)
        .get(input.batchId, storeId, drugId) as { id: number; quantity: number } | undefined;
      if (!existing) throw new Error('التشغيلة غير موجودة.');

      const delta = Number((qty - existing.quantity).toFixed(3));
      db.prepare(
        `UPDATE pharmacy_batches
         SET batch_number = ?, expiry_date = ?, quantity = ?, purchase_price = ?, sale_price = ?, updated_at = datetime('now')
         WHERE id = ? AND store_id = ?`
      ).run(batchNumber, expiryDate, qty, pPrice, sPrice, existing.id, storeId);

      if (delta !== 0) {
        db.prepare(
          `INSERT INTO pharmacy_movements
           (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, ?, ?, ?, 'batch_adjustment', ?, ?, ?, ?, ?, ?)`
        ).run(
          storeId,
          drugId,
          existing.id,
          batchNumber,
          expiryDate,
          delta,
          existing.quantity,
          qty,
          `BATCH-${existing.id}`,
          `تعديل كمية التشغيلة ${batchNumber}`,
          userId
        );
      }
      logAudit(storeId, userId, 'PHARMA_UPDATE_BATCH', 'pharmacy_batch', String(existing.id), {
        drugId,
        batchNumber,
        expiryDate,
        qty,
      });
      return db.prepare(`SELECT * FROM pharmacy_batches WHERE id = ?`).get(existing.id);
    }

    const sameKey = db
      .prepare(
        `SELECT * FROM pharmacy_batches WHERE store_id = ? AND drug_id = ? AND batch_number = ? AND expiry_date = ?`
      )
      .get(storeId, drugId, batchNumber, expiryDate) as { id: number; quantity: number } | undefined;

    if (sameKey) {
      const afterQty = Number((sameKey.quantity + qty).toFixed(3));
      db.prepare(
        `UPDATE pharmacy_batches
         SET quantity = ?, purchase_price = ?, sale_price = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(afterQty, pPrice, sPrice, sameKey.id);

      if (qty > 0) {
        db.prepare(
          `INSERT INTO pharmacy_movements
           (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, ?, ?, ?, 'batch_adjustment', ?, ?, ?, ?, ?, ?)`
        ).run(
          storeId,
          drugId,
          sameKey.id,
          batchNumber,
          expiryDate,
          qty,
          sameKey.quantity,
          afterQty,
          `BATCH-${sameKey.id}`,
          `إضافة كمية للتشغيلة ${batchNumber}`,
          userId
        );
      }
      return db.prepare(`SELECT * FROM pharmacy_batches WHERE id = ?`).get(sameKey.id);
    }

    const info = db
      .prepare(
        `INSERT INTO pharmacy_batches
         (store_id, drug_id, batch_number, expiry_date, quantity, purchase_price, sale_price)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(storeId, drugId, batchNumber, expiryDate, qty, pPrice, sPrice);
    const batchId = Number(info.lastInsertRowid);

    if (qty > 0) {
      db.prepare(
        `INSERT INTO pharmacy_movements
         (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
         VALUES (?, ?, ?, ?, ?, 'batch_adjustment', ?, 0, ?, ?, ?, ?)`
      ).run(
        storeId,
        drugId,
        batchId,
        batchNumber,
        expiryDate,
        qty,
        qty,
        `BATCH-${batchId}`,
        `إضافة تشغيلة جديدة ${batchNumber}`,
        userId
      );
    }

    logAudit(storeId, userId, 'PHARMA_CREATE_BATCH', 'pharmacy_batch', String(batchId), {
      drugId,
      batchNumber,
      expiryDate,
      qty,
    });
    return db.prepare(`SELECT * FROM pharmacy_batches WHERE id = ?`).get(batchId);
  });
}

export function deletePharmacyDrug(storeId: number, userId: number, drugId: number) {
  withTransaction(() => {
    db.prepare(`UPDATE pharmacy_drugs SET is_active = 0, updated_at = datetime('now') WHERE id = ? AND store_id = ?`).run(
      drugId,
      storeId
    );
    db.prepare(`DELETE FROM pharmacy_drug_barcodes WHERE store_id = ? AND drug_id = ?`).run(storeId, drugId);
    logAudit(storeId, userId, 'PHARMA_DELETE_DRUG', 'pharmacy_drug', String(drugId), {});
  });
}

// ==================== ALERTS (EXPIRY, LOW STOCK, OUT OF STOCK) ====================

export function getPharmacyAlerts(storeId: number, daysThreshold = 60) {
  const todayIso = getTodayIso();
  const drugs = listPharmacyDrugs(storeId) as Array<Record<string, unknown>>;

  const batchRows = db
    .prepare(
      `SELECT b.id as batch_id, b.drug_id, b.batch_number, b.expiry_date, b.quantity, b.purchase_price, b.sale_price,
              d.name as drug_name, d.primary_barcode, d.dosage_form, d.concentration, d.shelf_location
       FROM pharmacy_batches b
       JOIN pharmacy_drugs d ON d.id = b.drug_id
       WHERE b.store_id = ? AND d.is_active = 1 AND b.quantity > 0
       ORDER BY date(b.expiry_date) ASC, b.id ASC`
    )
    .all(storeId) as Array<Record<string, unknown>>;

  const expiringSoon: Array<Record<string, unknown>> = [];
  const expired: Array<Record<string, unknown>> = [];

  for (const r of batchRows) {
    const daysRemaining = diffDaysFromToday(String(r.expiry_date), todayIso);
    const enriched = { ...r, days_remaining: daysRemaining };
    if (daysRemaining < 0) {
      expired.push(enriched);
    } else if (daysRemaining <= daysThreshold) {
      expiringSoon.push(enriched);
    }
  }

  const lowStock = drugs.filter(
    (d) => Number(d.valid_stock_qty) > 0 && Number(d.valid_stock_qty) <= Number(d.min_stock)
  );
  const outOfStock = drugs.filter((d) => Number(d.valid_stock_qty) <= 0);

  return {
    daysThreshold,
    expiringSoon,
    expired,
    lowStock,
    outOfStock,
  };
}

// ==================== FEFO SALES ENGINE & CANCELLATIONS ====================

export function createPharmacySale(
  storeId: number,
  userId: number,
  input: {
    clientTxId?: string;
    items: Array<{ drugId: number; quantity: number }>;
    paymentMethod?: string;
    createdAt?: string;
  }
) {
  if (!input.items || input.items.length === 0) {
    throw new Error('لا يمكن إتمام فاتورة فارغة.');
  }
  const clientTxId = input.clientTxId?.trim() || crypto.randomUUID();
  const todayIso = getTodayIso();

  return withTransaction(() => {
    const existing = db
      .prepare(`SELECT * FROM pharmacy_sales WHERE store_id = ? AND client_tx_id = ?`)
      .get(storeId, clientTxId) as Record<string, unknown> | undefined;

    if (existing) {
      const existingId = Number(existing.id);
      const existingItemsRaw = db
        .prepare(`SELECT * FROM pharmacy_sale_items WHERE sale_id = ?`)
        .all(existingId) as Array<Record<string, unknown>>;
      const existingItems = existingItemsRaw.map((it) => ({
        ...it,
        product_id: Number(it.drug_id),
        product_name: String(it.drug_name),
      }));
      return {
        ...(existing as { id: number; invoice_number: string }),
        id: existingId,
        items: existingItems,
        duplicate: true,
      };
    }

    const invoiceSeq =
      (db.prepare(`SELECT COUNT(*) as c FROM pharmacy_sales WHERE store_id = ?`).get(storeId) as { c: number }).c + 1;
    const invoiceNumber = `PH-${String(storeId).padStart(2, '0')}-${String(invoiceSeq).padStart(6, '0')}`;

    let totalAmount = 0;
    let totalCost = 0;
    let itemsCount = 0;

    // Combine duplicate drugIds in same request if any
    const aggregatedMap = new Map<number, number>();
    for (const line of input.items) {
      const qty = Number(line.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('الكمية يجب أن تكون أكبر من صفر.');
      }
      const dId = Number(line.drugId);
      aggregatedMap.set(dId, Number(((aggregatedMap.get(dId) ?? 0) + qty).toFixed(3)));
    }

    const preparedItems: Array<{
      drugId: number;
      name: string;
      quantity: number;
      unitPrice: number;
      unitCost: number;
      lineTotal: number;
      lineCost: number;
      allocations: Array<{
        batchId: number;
        batchNumber: string;
        expiryDate: string;
        quantity: number;
        beforeQty: number;
        afterQty: number;
        unitCost: number;
      }>;
    }> = [];

    for (const [drugId, qty] of aggregatedMap.entries()) {
      const drug = db
        .prepare(`SELECT * FROM pharmacy_drugs WHERE id = ? AND store_id = ? AND is_active = 1`)
        .get(drugId, storeId) as
        | { id: number; name: string; sale_price: number; purchase_price: number }
        | undefined;
      if (!drug) {
        throw new Error(`الدواء رقم ${drugId} غير مسجل أو غير متاح.`);
      }

      // FEFO: First Expired, First Out — ONLY non-expired batches allowed!
      const validBatches = db
        .prepare(
          `SELECT * FROM pharmacy_batches
           WHERE store_id = ? AND drug_id = ? AND quantity > 0 AND date(expiry_date) >= date(?)
           ORDER BY date(expiry_date) ASC, id ASC`
        )
        .all(storeId, drugId, todayIso) as Array<{
        id: number;
        batch_number: string;
        expiry_date: string;
        quantity: number;
        purchase_price: number;
      }>;

      const availableValid = Number(
        validBatches.reduce((sum, b) => sum + Number(b.quantity), 0).toFixed(3)
      );

      if (availableValid < qty) {
        const expiredCount = (
          db
            .prepare(
              `SELECT COUNT(*) as c FROM pharmacy_batches
               WHERE store_id = ? AND drug_id = ? AND quantity > 0 AND date(expiry_date) < date(?)`
            )
            .get(storeId, drugId, todayIso) as { c: number }
        ).c;

        if (availableValid <= 0 && expiredCount > 0) {
          throw new Error(`يُمنع بيع الدواء (${drug.name}) لأن التشغيلات المتوفرة منتهية الصلاحية!`);
        }
        throw new Error(
          `الكمية الصالحة المتوفرة من الدواء (${drug.name}) هي (${availableValid}) فقط ولا تكفي لإتمام البيع.`
        );
      }

      let remaining = qty;
      let lineCost = 0;
      const allocations: Array<{
        batchId: number;
        batchNumber: string;
        expiryDate: string;
        quantity: number;
        beforeQty: number;
        afterQty: number;
        unitCost: number;
      }> = [];

      for (const batch of validBatches) {
        if (remaining <= 0) break;
        const take = Number(Math.min(batch.quantity, remaining).toFixed(3));
        const afterQty = Number((batch.quantity - take).toFixed(3));
        const batchCost = batch.purchase_price > 0 ? batch.purchase_price : drug.purchase_price;
        lineCost += batchCost * take;
        remaining = Number((remaining - take).toFixed(3));

        allocations.push({
          batchId: batch.id,
          batchNumber: batch.batch_number,
          expiryDate: batch.expiry_date,
          quantity: take,
          beforeQty: batch.quantity,
          afterQty,
          unitCost: batchCost,
        });
      }

      lineCost = Number(lineCost.toFixed(2));
      const lineTotal = Number((drug.sale_price * qty).toFixed(2));
      const avgUnitCost = qty > 0 ? Number((lineCost / qty).toFixed(2)) : drug.purchase_price;

      totalAmount += lineTotal;
      totalCost += lineCost;
      itemsCount += qty;

      preparedItems.push({
        drugId: drug.id,
        name: drug.name,
        quantity: qty,
        unitPrice: drug.sale_price,
        unitCost: avgUnitCost,
        lineTotal,
        lineCost,
        allocations,
      });
    }

    totalAmount = Number(totalAmount.toFixed(2));
    totalCost = Number(totalCost.toFixed(2));
    const grossProfit = Number((totalAmount - totalCost).toFixed(2));

    const saleInfo = db
      .prepare(
        `INSERT INTO pharmacy_sales
         (store_id, invoice_number, client_tx_id, total_amount, total_cost, gross_profit, items_count, payment_method, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, COALESCE(?, datetime('now')))`
      )
      .run(
        storeId,
        invoiceNumber,
        clientTxId,
        totalAmount,
        totalCost,
        grossProfit,
        Math.round(itemsCount),
        input.paymentMethod || 'نقدي',
        userId,
        input.createdAt || null
      );

    const saleId = Number(saleInfo.lastInsertRowid);
    const insSaleItem = db.prepare(
      `INSERT INTO pharmacy_sale_items
       (sale_id, drug_id, drug_name, quantity, unit_price, unit_cost, line_total, line_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insItemBatch = db.prepare(
      `INSERT INTO pharmacy_sale_item_batches
       (sale_item_id, batch_id, batch_number, expiry_date, quantity, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const updBatchQty = db.prepare(
      `UPDATE pharmacy_batches SET quantity = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`
    );
    const insMove = db.prepare(
      `INSERT INTO pharmacy_movements
       (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
       VALUES (?, ?, ?, ?, ?, 'sale', ?, ?, ?, ?, ?, ?)`
    );

    for (const item of preparedItems) {
      const siInfo = insSaleItem.run(
        saleId,
        item.drugId,
        item.name,
        item.quantity,
        item.unitPrice,
        item.unitCost,
        item.lineTotal,
        item.lineCost
      );
      const saleItemId = Number(siInfo.lastInsertRowid);

      for (const alloc of item.allocations) {
        insItemBatch.run(
          saleItemId,
          alloc.batchId,
          alloc.batchNumber,
          alloc.expiryDate,
          alloc.quantity,
          alloc.unitCost
        );
        updBatchQty.run(alloc.afterQty, alloc.batchId, storeId);
        insMove.run(
          storeId,
          item.drugId,
          alloc.batchId,
          alloc.batchNumber,
          alloc.expiryDate,
          -alloc.quantity,
          alloc.beforeQty,
          alloc.afterQty,
          invoiceNumber,
          `صرف فاتورة صيدلية ${invoiceNumber} (FEFO - تشغيلة ${alloc.batchNumber})`,
          userId
        );
      }
    }

    logAudit(storeId, userId, 'PHARMA_COMPLETE_SALE', 'pharmacy_sale', invoiceNumber, {
      saleId,
      totalAmount,
      grossProfit,
    });

    emitStoreNotification(storeId, 'pharmacy', {
      eventKey: `pharma:sale:${invoiceNumber}`,
      category: 'sale_completed',
      title: `فاتورة صيدلية (${invoiceNumber})`,
      message: `تم إتمام صرف فاتورة بقيمة ${totalAmount.toFixed(2)} (${input.paymentMethod || 'نقدي'}).`,
      severity: 'info',
      entityType: 'pharmacy_sale',
      entityId: String(saleId),
      targetTab: 'invoices',
    });

    const created = db.prepare(`SELECT * FROM pharmacy_sales WHERE id = ?`).get(saleId) as Record<string, unknown>;
    const rawItems = db
      .prepare(`SELECT * FROM pharmacy_sale_items WHERE sale_id = ?`)
      .all(saleId) as Array<Record<string, unknown>>;
    const items = rawItems.map((it) => ({
      ...it,
      product_id: Number(it.drug_id),
      product_name: String(it.drug_name),
    }));

    return {
      ...created,
      id: saleId,
      invoice_number: invoiceNumber,
      items,
      duplicate: false,
    };
  });
}

export function listPharmacySales(storeId: number, search = '', dateFilter = '') {
  const conditions = [`s.store_id = ?`];
  const params: Array<string | number> = [storeId];

  if (search.trim()) {
    conditions.push(`s.invoice_number LIKE ?`);
    params.push(`%${search.trim()}%`);
  }
  if (dateFilter.trim()) {
    conditions.push(`date(s.created_at) = date(?)`);
    params.push(dateFilter.trim());
  }

  const sales = db
    .prepare(
      `SELECT s.*, u.name as cashier_name,
              sc.reason as cancellation_reason, sc.cancelled_at
       FROM pharmacy_sales s
       LEFT JOIN users u ON u.id = s.created_by
       LEFT JOIN pharmacy_sale_cancellations sc ON sc.sale_id = s.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY s.id DESC
       LIMIT 200`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const getItems = db.prepare(`SELECT * FROM pharmacy_sale_items WHERE sale_id = ?`);
  const getReturns = db.prepare(
    `SELECT * FROM pharmacy_returns WHERE store_id = ? AND sale_id = ? ORDER BY id DESC`
  );
  return sales.map((s) => {
    const rawItems = getItems.all(Number(s.id)) as Array<Record<string, unknown>>;
    return {
      ...s,
      items: rawItems.map((it) => ({
        ...it,
        product_id: Number(it.drug_id),
        product_name: String(it.drug_name),
      })),
      returns: getReturns.all(storeId, Number(s.id)),
    };
  });
}

export function cancelPharmacySale(storeId: number, userId: number, saleId: number, reason: string) {
  if (!reason.trim()) throw new Error('يجب إدخال سبب إلغاء الفاتورة.');

  return withTransaction(() => {
    const sale = db
      .prepare(`SELECT * FROM pharmacy_sales WHERE id = ? AND store_id = ?`)
      .get(saleId, storeId) as { id: number; invoice_number: string; status: string } | undefined;

    if (!sale) throw new Error('الفاتورة غير موجودة.');
    if (sale.status === 'cancelled') throw new Error('هذه الفاتورة ملغاة مسبقاً.');

    db.prepare(`UPDATE pharmacy_sales SET status = 'cancelled' WHERE id = ? AND store_id = ?`).run(saleId, storeId);
    db.prepare(
      `INSERT INTO pharmacy_sale_cancellations (store_id, sale_id, reason, cancelled_by) VALUES (?, ?, ?, ?)`
    ).run(storeId, saleId, reason.trim(), userId);

    const saleItems = db
      .prepare(`SELECT id, drug_id, quantity FROM pharmacy_sale_items WHERE sale_id = ?`)
      .all(saleId) as Array<{ id: number; drug_id: number; quantity: number }>;

    const getBatchAllocs = db.prepare(`SELECT * FROM pharmacy_sale_item_batches WHERE sale_item_id = ?`);
    const getBatch = db.prepare(`SELECT id, quantity FROM pharmacy_batches WHERE id = ? AND store_id = ?`);
    const updBatch = db.prepare(`UPDATE pharmacy_batches SET quantity = ?, updated_at = datetime('now') WHERE id = ?`);
    const insMove = db.prepare(
      `INSERT INTO pharmacy_movements
       (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
       VALUES (?, ?, ?, ?, ?, 'cancellation', ?, ?, ?, ?, ?, ?)`
    );

    for (const si of saleItems) {
      const allocs = getBatchAllocs.all(si.id) as Array<{
        batch_id: number;
        batch_number: string;
        expiry_date: string;
        quantity: number;
      }>;
      for (const a of allocs) {
        const batch = getBatch.get(a.batch_id, storeId) as { id: number; quantity: number } | undefined;
        if (batch) {
          const afterQty = Number((batch.quantity + a.quantity).toFixed(3));
          updBatch.run(afterQty, batch.id);
          insMove.run(
            storeId,
            si.drug_id,
            batch.id,
            a.batch_number,
            a.expiry_date,
            a.quantity,
            batch.quantity,
            afterQty,
            sale.invoice_number,
            `إرجاع مخزون لإلغاء فاتورة ${sale.invoice_number}: ${reason.trim()}`,
            userId
          );
        }
      }
    }

    logAudit(storeId, userId, 'PHARMA_CANCEL_SALE', 'pharmacy_sale', sale.invoice_number, {
      saleId,
      reason: reason.trim(),
    });
    return { success: true };
  });
}

// ==================== HELD INVOICES ====================

export function listPharmacyHeldInvoices(storeId: number) {
  return db
    .prepare(`SELECT * FROM pharmacy_held_invoices WHERE store_id = ? ORDER BY id DESC`)
    .all(storeId);
}

export function createPharmacyHeldInvoice(
  storeId: number,
  userId: number,
  label: string,
  items: unknown[],
  totalAmount: number
) {
  const info = db
    .prepare(
      `INSERT INTO pharmacy_held_invoices (store_id, label, items_json, total_amount, created_by) VALUES (?, ?, ?, ?, ?)`
    )
    .run(storeId, label.trim() || 'فاتورة معلقة', JSON.stringify(items), totalAmount, userId);
  return db.prepare(`SELECT * FROM pharmacy_held_invoices WHERE id = ?`).get(info.lastInsertRowid);
}

export function deletePharmacyHeldInvoice(storeId: number, heldId: number) {
  db.prepare(`DELETE FROM pharmacy_held_invoices WHERE id = ? AND store_id = ?`).run(heldId, storeId);
}

// ==================== PURCHASES (WITH BATCH & EXPIRY) ====================

export function createPharmacyPurchase(
  storeId: number,
  userId: number,
  input: {
    supplierId: number | null;
    invoiceNumber?: string;
    paidAmount: number;
    notes?: string;
    items: Array<{
      drugId: number;
      batchNumber: string;
      expiryDate: string;
      quantity: number;
      unitCost: number;
      salePrice?: number;
    }>;
  }
) {
  if (!input.items || input.items.length === 0) {
    throw new Error('يجب إضافة دواء واحد على الأقل لفاتورة الشراء.');
  }

  return withTransaction(() => {
    let totalAmount = 0;
    const prepared: Array<{
      drugId: number;
      drugName: string;
      batchNumber: string;
      expiryDate: string;
      quantity: number;
      unitCost: number;
      salePrice: number;
      lineTotal: number;
    }> = [];

    for (const item of input.items) {
      const qty = Number(item.quantity);
      const cost = Number(item.unitCost);
      const batchNo = (item.batchNumber || '').trim();
      const expiryDate = (item.expiryDate || '').trim();
      if (qty <= 0 || cost < 0) throw new Error('الكمية والتكلفة غير صحيحة.');
      if (!batchNo || !expiryDate) throw new Error('رقم التشغيلة وتاريخ الصلاحية مطلوبان لكل دواء في فاتورة الشراء.');

      const drug = db
        .prepare(`SELECT id, name, sale_price FROM pharmacy_drugs WHERE id = ? AND store_id = ? AND is_active = 1`)
        .get(item.drugId, storeId) as { id: number; name: string; sale_price: number } | undefined;
      if (!drug) throw new Error('أحد الأدوية غير موجود.');

      const sPrice =
        item.salePrice !== undefined && Number(item.salePrice) > 0 ? Number(item.salePrice) : drug.sale_price;
      const lineTotal = Number((qty * cost).toFixed(2));
      totalAmount += lineTotal;

      prepared.push({
        drugId: drug.id,
        drugName: drug.name,
        batchNumber: batchNo,
        expiryDate,
        quantity: qty,
        unitCost: cost,
        salePrice: sPrice,
        lineTotal,
      });
    }

    totalAmount = Number(totalAmount.toFixed(2));
    const paidAmount = Math.max(0, Number(input.paidAmount));
    const remainingAmount = Math.max(0, Number((totalAmount - paidAmount).toFixed(2)));
    const seq =
      (db.prepare(`SELECT COUNT(*) as c FROM pharmacy_purchases WHERE store_id = ?`).get(storeId) as { c: number }).c +
      1;
    const invoiceNumber = input.invoiceNumber?.trim() || `PHP-${String(seq).padStart(5, '0')}`;

    const info = db
      .prepare(
        `INSERT INTO pharmacy_purchases
         (store_id, supplier_id, invoice_number, total_amount, paid_amount, remaining_amount, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        storeId,
        input.supplierId || null,
        invoiceNumber,
        totalAmount,
        paidAmount,
        remainingAmount,
        input.notes?.trim() || '',
        userId
      );

    const purchaseId = Number(info.lastInsertRowid);
    const insItem = db.prepare(
      `INSERT INTO pharmacy_purchase_items
       (purchase_id, drug_id, drug_name, batch_number, expiry_date, quantity, unit_cost, sale_price, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updDrugPrices = db.prepare(
      `UPDATE pharmacy_drugs SET purchase_price = ?, sale_price = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`
    );
    const getBatch = db.prepare(
      `SELECT id, quantity FROM pharmacy_batches WHERE store_id = ? AND drug_id = ? AND batch_number = ? AND expiry_date = ?`
    );
    const updBatch = db.prepare(
      `UPDATE pharmacy_batches
       SET quantity = ?, purchase_price = ?, sale_price = ?, purchase_id = ?, updated_at = datetime('now')
       WHERE id = ?`
    );
    const insBatch = db.prepare(
      `INSERT INTO pharmacy_batches
       (store_id, drug_id, batch_number, expiry_date, quantity, purchase_price, sale_price, purchase_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insMove = db.prepare(
      `INSERT INTO pharmacy_movements
       (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
       VALUES (?, ?, ?, ?, ?, 'purchase', ?, ?, ?, ?, ?, ?)`
    );

    for (const p of prepared) {
      insItem.run(
        purchaseId,
        p.drugId,
        p.drugName,
        p.batchNumber,
        p.expiryDate,
        p.quantity,
        p.unitCost,
        p.salePrice,
        p.lineTotal
      );
      updDrugPrices.run(p.unitCost, p.salePrice, p.drugId, storeId);

      const existingBatch = getBatch.get(storeId, p.drugId, p.batchNumber, p.expiryDate) as
        | { id: number; quantity: number }
        | undefined;
      let batchId: number;
      let beforeQty = 0;
      let afterQty = p.quantity;

      if (existingBatch) {
        batchId = existingBatch.id;
        beforeQty = existingBatch.quantity;
        afterQty = Number((existingBatch.quantity + p.quantity).toFixed(3));
        updBatch.run(afterQty, p.unitCost, p.salePrice, purchaseId, batchId);
      } else {
        const bInfo = insBatch.run(
          storeId,
          p.drugId,
          p.batchNumber,
          p.expiryDate,
          p.quantity,
          p.unitCost,
          p.salePrice,
          purchaseId
        );
        batchId = Number(bInfo.lastInsertRowid);
      }

      insMove.run(
        storeId,
        p.drugId,
        batchId,
        p.batchNumber,
        p.expiryDate,
        p.quantity,
        beforeQty,
        afterQty,
        invoiceNumber,
        `توريد فاتورة شراء ${invoiceNumber} (تشغيلة ${p.batchNumber})`,
        userId
      );
    }

    if (input.supplierId && remainingAmount > 0) {
      db.prepare(`UPDATE suppliers SET total_debt = total_debt + ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`).run(
        remainingAmount,
        input.supplierId,
        storeId
      );
    }

    logAudit(storeId, userId, 'PHARMA_CREATE_PURCHASE', 'pharmacy_purchase', invoiceNumber, {
      totalAmount,
      remainingAmount,
    });
    return db.prepare(`SELECT * FROM pharmacy_purchases WHERE id = ?`).get(purchaseId);
  });
}

export function listPharmacyPurchases(storeId: number) {
  const purchases = db
    .prepare(
      `SELECT pu.*, s.name as supplier_name
       FROM pharmacy_purchases pu
       LEFT JOIN suppliers s ON s.id = pu.supplier_id
       WHERE pu.store_id = ?
       ORDER BY pu.id DESC
       LIMIT 150`
    )
    .all(storeId) as Array<Record<string, unknown>>;
  const getItems = db.prepare(`SELECT * FROM pharmacy_purchase_items WHERE purchase_id = ?`);
  return purchases.map((p) => ({ ...p, items: getItems.all(Number(p.id)) }));
}

export function listPharmacySuppliers(storeId: number) {
  const suppliers = db
    .prepare(`SELECT * FROM suppliers WHERE store_id = ? ORDER BY id DESC`)
    .all(storeId) as Array<Record<string, unknown>>;

  const getPurchases = db.prepare(
    `SELECT * FROM pharmacy_purchases WHERE supplier_id = ? AND store_id = ? ORDER BY id DESC`
  );
  const getPayments = db.prepare(
    `SELECT * FROM supplier_payments WHERE supplier_id = ? AND store_id = ? ORDER BY id DESC`
  );

  return suppliers.map((sup) => ({
    ...sup,
    purchases: getPurchases.all(Number(sup.id), storeId),
    payments: getPayments.all(Number(sup.id), storeId),
  }));
}

// ==================== MOVEMENTS & STOCKTAKES ====================

export function listPharmacyMovements(storeId: number, drugId?: number) {
  if (drugId && Number.isFinite(drugId)) {
    return db
      .prepare(
        `SELECT m.*, d.name as drug_name, u.name as user_name
         FROM pharmacy_movements m
         JOIN pharmacy_drugs d ON d.id = m.drug_id
         LEFT JOIN users u ON u.id = m.created_by
         WHERE m.store_id = ? AND m.drug_id = ?
         ORDER BY m.id DESC
         LIMIT 300`
      )
      .all(storeId, drugId);
  }
  return db
    .prepare(
      `SELECT m.*, d.name as drug_name, u.name as user_name
       FROM pharmacy_movements m
       JOIN pharmacy_drugs d ON d.id = m.drug_id
       LEFT JOIN users u ON u.id = m.created_by
       WHERE m.store_id = ?
       ORDER BY m.id DESC
       LIMIT 300`
    )
    .all(storeId);
}

export function performPharmacyStocktake(
  storeId: number,
  userId: number,
  input: {
    notes?: string;
    items: Array<{ batchId: number; actualQty: number }>;
  }
) {
  if (!input.items || input.items.length === 0) throw new Error('يجب اختيار تشغيلة واحدة على الأقل للجرد.');

  return withTransaction(() => {
    const info = db
      .prepare(`INSERT INTO pharmacy_stocktakes (store_id, notes, created_by) VALUES (?, ?, ?)`)
      .run(storeId, input.notes?.trim() || '', userId);
    const stocktakeId = Number(info.lastInsertRowid);

    let totalVarianceValue = 0;
    const insItem = db.prepare(
      `INSERT INTO pharmacy_stocktake_items
       (stocktake_id, drug_id, batch_id, drug_name, batch_number, system_qty, actual_qty, variance_qty, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updBatch = db.prepare(
      `UPDATE pharmacy_batches SET quantity = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`
    );
    const insMove = db.prepare(
      `INSERT INTO pharmacy_movements
       (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
       VALUES (?, ?, ?, ?, ?, 'stocktake', ?, ?, ?, ?, ?, ?)`
    );

    for (const line of input.items) {
      const actual = Number(line.actualQty);
      if (!Number.isFinite(actual) || actual < 0) throw new Error('الكمية الفعلية غير صالحة.');
      const batch = db
        .prepare(
          `SELECT b.*, d.name as drug_name
           FROM pharmacy_batches b
           JOIN pharmacy_drugs d ON d.id = b.drug_id
           WHERE b.id = ? AND b.store_id = ?`
        )
        .get(line.batchId, storeId) as
        | {
            id: number;
            drug_id: number;
            drug_name: string;
            batch_number: string;
            expiry_date: string;
            quantity: number;
            purchase_price: number;
          }
        | undefined;
      if (!batch) continue;

      const variance = Number((actual - batch.quantity).toFixed(3));
      totalVarianceValue += variance * batch.purchase_price;
      insItem.run(
        stocktakeId,
        batch.drug_id,
        batch.id,
        batch.drug_name,
        batch.batch_number,
        batch.quantity,
        actual,
        variance,
        batch.purchase_price
      );

      if (variance !== 0) {
        updBatch.run(actual, batch.id, storeId);
        insMove.run(
          storeId,
          batch.drug_id,
          batch.id,
          batch.batch_number,
          batch.expiry_date,
          variance,
          batch.quantity,
          actual,
          `PHST-${stocktakeId}`,
          `تسوية جرد صيدلية رقم #${stocktakeId}`,
          userId
        );
      }
    }

    db.prepare(
      `UPDATE pharmacy_stocktakes SET total_items_checked = ?, total_variance_value = ? WHERE id = ?`
    ).run(input.items.length, Number(totalVarianceValue.toFixed(2)), stocktakeId);

    logAudit(storeId, userId, 'PHARMA_STOCKTAKE', 'pharmacy_stocktake', String(stocktakeId), {
      itemsCount: input.items.length,
      totalVarianceValue,
    });
    return db.prepare(`SELECT * FROM pharmacy_stocktakes WHERE id = ?`).get(stocktakeId);
  });
}

// ==================== REPORTS & DAILY CLOSING ====================

export function getPharmacyReportsSummary(
  storeId: number,
  periodInput: UnifiedReportPeriod | string = 'daily',
  daysThreshold = 60
) {
  const { period, periodLabel, startDate, endDate } = resolveUnifiedPeriodBounds(periodInput);

  const salesAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_amount), 0) as totalSales,
              COALESCE(SUM(total_cost), 0) as cogs,
              COALESCE(SUM(gross_profit), 0) as grossProfit,
              COUNT(*) as invoicesCount
       FROM pharmacy_sales
       WHERE store_id = ? AND status = 'completed' AND date(created_at) BETWEEN ? AND ?`
    )
    .get(storeId, startDate, endDate) as { totalSales: number; cogs: number; grossProfit: number; invoicesCount: number };

  const expensesRows = db
    .prepare(
      `SELECT *
       FROM expenses
       WHERE store_id = ? AND date(expense_date) BETWEEN ? AND ?
       ORDER BY expense_date DESC, id DESC`
    )
    .all(storeId, startDate, endDate) as Array<Record<string, unknown>>;

  const totalExpensesRaw = expensesRows.reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const purAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_amount), 0) as totalPurchases
       FROM pharmacy_purchases
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?`
    )
    .get(storeId, startDate, endDate) as { totalPurchases: number };

  const todayIso = getTodayIso();
  const invAgg = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN date(b.expiry_date) >= date(?) THEN b.quantity * b.purchase_price ELSE 0 END), 0) as validCost,
              COALESCE(SUM(CASE WHEN date(b.expiry_date) >= date(?) THEN b.quantity * CASE WHEN b.sale_price > 0 THEN b.sale_price ELSE d.sale_price END ELSE 0 END), 0) as validRetail,
              COALESCE(SUM(CASE WHEN date(b.expiry_date) < date(?) THEN b.quantity * b.purchase_price ELSE 0 END), 0) as expiredCost,
              COUNT(CASE WHEN b.quantity > 0 THEN 1 END) as activeBatchesCount
       FROM pharmacy_batches b
       JOIN pharmacy_drugs d ON d.id = b.drug_id
       WHERE b.store_id = ? AND d.is_active = 1`
    )
    .get(todayIso, todayIso, todayIso, storeId) as {
    validCost: number;
    validRetail: number;
    expiredCost: number;
    activeBatchesCount: number;
  };

  const activeDrugsCount = (
    db.prepare(`SELECT COUNT(*) as c FROM pharmacy_drugs WHERE store_id = ? AND is_active = 1`).get(storeId) as {
      c: number;
    }
  ).c;

  const debtAgg = db
    .prepare(`SELECT COALESCE(SUM(total_debt), 0) as totalDebt FROM suppliers WHERE store_id = ?`)
    .get(storeId) as { totalDebt: number };

  const topDrugs = db
    .prepare(
      `SELECT si.drug_id, si.drug_name,
              SUM(si.quantity) as total_qty,
              SUM(si.line_total) as total_revenue,
              SUM(si.line_total - si.line_cost) as total_profit
       FROM pharmacy_sale_items si
       JOIN pharmacy_sales s ON s.id = si.sale_id
       WHERE s.store_id = ? AND s.status = 'completed' AND date(s.created_at) BETWEEN ? AND ?
       GROUP BY si.drug_id, si.drug_name
       ORDER BY total_qty DESC
       LIMIT 10`
    )
    .all(storeId, startDate, endDate);

  // Full active drug movement table & pharmacy health metrics
  const activeDrugRows = db
    .prepare(
      `SELECT d.id, d.name, d.min_stock,
              COALESCE(SUM(CASE WHEN date(b.expiry_date) >= date(?) THEN b.quantity ELSE 0 END), 0) as valid_qty,
              COALESCE(SUM(CASE WHEN date(b.expiry_date) < date(?) THEN b.quantity ELSE 0 END), 0) as expired_qty
       FROM pharmacy_drugs d
       LEFT JOIN pharmacy_batches b ON b.drug_id = d.id AND b.store_id = d.store_id
       WHERE d.store_id = ? AND d.is_active = 1
       GROUP BY d.id
       ORDER BY d.name COLLATE NOCASE ASC, d.id ASC`
    )
    .all(todayIso, todayIso, storeId) as Array<{
    id: number;
    name: string;
    min_stock: number;
    valid_qty: number;
    expired_qty: number;
  }>;

  const inMovementRows = db
    .prepare(
      `SELECT drug_id,
              COALESCE(SUM(CASE WHEN movement_type != 'cancellation' AND quantity_delta > 0 THEN quantity_delta ELSE 0 END), 0) as in_qty
       FROM pharmacy_movements
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?
       GROUP BY drug_id`
    )
    .all(storeId, startDate, endDate) as Array<{ drug_id: number; in_qty: number }>;

  const soldDrugRows = db
    .prepare(
      `SELECT si.drug_id,
              COALESCE(SUM(si.quantity), 0) as sold_qty
       FROM pharmacy_sale_items si
       JOIN pharmacy_sales s ON s.id = si.sale_id
       WHERE s.store_id = ? AND s.status = 'completed' AND date(s.created_at) BETWEEN ? AND ?
       GROUP BY si.drug_id`
    )
    .all(storeId, startDate, endDate) as Array<{ drug_id: number; sold_qty: number }>;

  const returnedDrugRows = db
    .prepare(
      `SELECT item_id as drug_id,
              COALESCE(SUM(quantity), 0) as returned_qty
       FROM pharmacy_returns
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?
       GROUP BY item_id`
    )
    .all(storeId, startDate, endDate) as Array<{ drug_id: number; returned_qty: number }>;

  const returnsAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_refund), 0) as total_returns,
              COALESCE(SUM(unit_cost * restocked_qty), 0) as restocked_cost,
              COUNT(*) as returns_count
       FROM pharmacy_returns
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?`
    )
    .get(storeId, startDate, endDate) as {
    total_returns: number;
    restocked_cost: number;
    returns_count: number;
  };

  const inMap = new Map<number, number>();
  for (const r of inMovementRows) {
    inMap.set(Number(r.drug_id), Number(r.in_qty || 0));
  }

  const returnedMap = new Map<number, number>();
  for (const r of returnedDrugRows) {
    returnedMap.set(Number(r.drug_id), Number(r.returned_qty || 0));
  }

  const soldMap = new Map<number, number>();
  for (const r of soldDrugRows) {
    const netSold = Math.max(0, Number(r.sold_qty || 0) - (returnedMap.get(Number(r.drug_id)) ?? 0));
    soldMap.set(Number(r.drug_id), netSold);
  }

  let lowStockCount = 0;
  let outOfStockCount = 0;
  let unsoldCount = 0;
  let addedProductsCount = 0;

  const productMovements = activeDrugRows.map((d) => {
    const inQty = Number((inMap.get(d.id) ?? 0).toFixed(3));
    const soldQty = Number((soldMap.get(d.id) ?? 0).toFixed(3));
    const remainingQty = Number(Number(d.valid_qty || 0).toFixed(3));
    const expiredQty = Number(Number(d.expired_qty || 0).toFixed(3));
    const minStock = Number(d.min_stock || 0);

    if (remainingQty <= 0) {
      outOfStockCount += 1;
    } else if (remainingQty <= minStock) {
      lowStockCount += 1;
    }

    if (soldQty === 0) {
      unsoldCount += 1;
    }

    if (inQty > 0) {
      addedProductsCount += 1;
    }

    return {
      id: d.id,
      name: d.name,
      inQty,
      soldQty,
      remainingQty,
      minStock,
      expiredQty,
    };
  });

  const recentPurchases = listPharmacyPurchases(storeId).slice(0, 30);
  const alerts = getPharmacyAlerts(storeId, daysThreshold);

  const grossSales = Number(salesAgg.totalSales.toFixed(2));
  const totalReturns = Number(returnsAgg.total_returns.toFixed(2));
  const totalSales = Number(Math.max(0, grossSales - totalReturns).toFixed(2));
  const cogs = Number(Math.max(0, salesAgg.cogs - returnsAgg.restocked_cost).toFixed(2));
  const grossProfit = Number((totalSales - cogs).toFixed(2));
  const totalExpenses = Number(totalExpensesRaw.toFixed(2));
  const netProfit = Number((grossProfit - totalExpenses).toFixed(2));

  return {
    period,
    periodLabel,
    startDate,
    endDate,
    grossSales,
    totalReturns,
    returnsCount: returnsAgg.returns_count,
    cashBalance: getStoreCashBalance(storeId, 'pharmacy'),
    totalSales,
    cogs,
    grossProfit,
    totalExpenses,
    netProfit,
    totalPurchases: Number(purAgg.totalPurchases.toFixed(2)),
    invoicesCount: salesAgg.invoicesCount,
    validInventoryCostValue: Number(invAgg.validCost.toFixed(2)),
    validInventoryRetailValue: Number(invAgg.validRetail.toFixed(2)),
    expiredInventoryCostValue: Number(invAgg.expiredCost.toFixed(2)),
    activeDrugsCount,
    activeBatchesCount: invAgg.activeBatchesCount,
    totalSupplierDebt: Number(debtAgg.totalDebt.toFixed(2)),
    expiringSoonCount: alerts.expiringSoon.length,
    expiredCount: alerts.expired.length,
    topDrugs,
    recentPurchases,
    expiringSoonBatches: alerts.expiringSoon,
    expiredBatches: alerts.expired,
    productMovements,
    storeHealth: {
      lowStockCount,
      outOfStockCount,
      unsoldCount,
      addedProductsCount,
      invoicesCount: salesAgg.invoicesCount,
    },
    expenses: expensesRows,
  };
}

export function listPharmacyDailyClosings(storeId: number) {
  return db
    .prepare(
      `SELECT dc.*, u.name as closed_by_name
       FROM pharmacy_daily_closings dc
       LEFT JOIN users u ON u.id = dc.closed_by
       WHERE dc.store_id = ?
       ORDER BY dc.id DESC
       LIMIT 60`
    )
    .all(storeId);
}

export function closePharmacyDay(storeId: number, userId: number, notes = '') {
  const summary = getPharmacyReportsSummary(storeId, 'daily');
  const cashAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_amount), 0) as cashTotal
       FROM pharmacy_sales
       WHERE store_id = ? AND status = 'completed' AND payment_method = 'نقدي' AND date(created_at) = date('now')`
    )
    .get(storeId) as { cashTotal: number };

  const cashReturnsAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_refund), 0) as cashReturns
       FROM pharmacy_returns
       WHERE store_id = ? AND refund_method = 'نقدي' AND date(created_at) = date('now')`
    )
    .get(storeId) as { cashReturns: number };

  const netCashTotal = Number((cashAgg.cashTotal - cashReturnsAgg.cashReturns).toFixed(2));

  const closingDate = getTodayIso();
  const info = db
    .prepare(
      `INSERT INTO pharmacy_daily_closings
       (store_id, closing_date, sales_total, cogs_total, gross_profit, purchases_total, expenses_total, net_profit, cash_total, invoices_count, notes, closed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      storeId,
      closingDate,
      summary.totalSales,
      summary.cogs,
      summary.grossProfit,
      summary.totalPurchases,
      summary.totalExpenses,
      summary.netProfit,
      netCashTotal,
      summary.invoicesCount,
      notes.trim(),
      userId
    );

  logAudit(storeId, userId, 'PHARMA_DAILY_CLOSE', 'pharmacy_daily_closing', closingDate, {
    salesTotal: summary.totalSales,
    netProfit: summary.netProfit,
  });

  return db.prepare(`SELECT * FROM pharmacy_daily_closings WHERE id = ?`).get(info.lastInsertRowid);
}

export function listPharmacyAuditLogs(storeId: number) {
  return db
    .prepare(
      `SELECT a.*, u.name as user_name
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.store_id = ?
       ORDER BY a.id DESC
       LIMIT 150`
    )
    .all(storeId);
}

// ==================== OFFLINE SYNC & BACKUP ====================

export function processPharmacySyncBatch(
  storeId: number,
  userId: number,
  operations: Array<{
    clientTxId: string;
    type: 'sale';
    payload: {
      items: Array<{ drugId: number; quantity: number }>;
      paymentMethod: string;
      createdAt?: string;
    };
  }>
) {
  const results: Array<{ clientTxId: string; status: 'synced' | 'duplicate' | 'error'; error?: string }> = [];

  for (const op of operations) {
    if (!op.clientTxId) continue;
    const seen = db
      .prepare(`SELECT id FROM sync_logs WHERE store_id = ? AND client_tx_id = ?`)
      .get(storeId, op.clientTxId);
    if (seen) {
      results.push({ clientTxId: op.clientTxId, status: 'duplicate' });
      continue;
    }

    try {
      const sale = createPharmacySale(storeId, userId, {
        clientTxId: op.clientTxId,
        items: op.payload.items,
        paymentMethod: op.payload.paymentMethod,
        createdAt: op.payload.createdAt,
      });
      db.prepare(
        `INSERT OR IGNORE INTO sync_logs (store_id, client_tx_id, operation_type, status, payload_json)
         VALUES (?, ?, ?, 'synced', ?)`
      ).run(storeId, op.clientTxId, op.type, JSON.stringify({ invoiceNumber: sale.invoice_number }));

      results.push({ clientTxId: op.clientTxId, status: sale.duplicate ? 'duplicate' : 'synced' });
    } catch (err) {
      results.push({
        clientTxId: op.clientTxId,
        status: 'error',
        error: err instanceof Error ? err.message : 'تعذر المزامنة.',
      });
    }
  }

  return results;
}

export function exportPharmacyBackup(storeId: number) {
  const settings = db.prepare(`SELECT * FROM store_settings WHERE store_id = ?`).get(storeId);
  const drugs = db.prepare(`SELECT * FROM pharmacy_drugs WHERE store_id = ?`).all(storeId);
  const barcodes = db.prepare(`SELECT * FROM pharmacy_drug_barcodes WHERE store_id = ?`).all(storeId);
  const batches = db.prepare(`SELECT * FROM pharmacy_batches WHERE store_id = ?`).all(storeId);
  const suppliers = db.prepare(`SELECT * FROM suppliers WHERE store_id = ?`).all(storeId);
  const purchases = db.prepare(`SELECT * FROM pharmacy_purchases WHERE store_id = ?`).all(storeId);
  const purchaseItems = db
    .prepare(
      `SELECT pi.* FROM pharmacy_purchase_items pi
       JOIN pharmacy_purchases pu ON pu.id = pi.purchase_id
       WHERE pu.store_id = ?`
    )
    .all(storeId);
  const sales = db.prepare(`SELECT * FROM pharmacy_sales WHERE store_id = ?`).all(storeId);
  const saleItems = db
    .prepare(
      `SELECT si.* FROM pharmacy_sale_items si
       JOIN pharmacy_sales s ON s.id = si.sale_id
       WHERE s.store_id = ?`
    )
    .all(storeId);
  const saleItemBatches = db
    .prepare(
      `SELECT sib.* FROM pharmacy_sale_item_batches sib
       JOIN pharmacy_sale_items si ON si.id = sib.sale_item_id
       JOIN pharmacy_sales s ON s.id = si.sale_id
       WHERE s.store_id = ?`
    )
    .all(storeId);
  const expenses = db.prepare(`SELECT * FROM expenses WHERE store_id = ?`).all(storeId);
  const movements = db.prepare(`SELECT * FROM pharmacy_movements WHERE store_id = ?`).all(storeId);
  const closings = db.prepare(`SELECT * FROM pharmacy_daily_closings WHERE store_id = ?`).all(storeId);

  return {
    backupVersion: 'pharmacy-1.0.0',
    exportedAt: new Date().toISOString(),
    storeId,
    data: {
      settings,
      drugs,
      barcodes,
      batches,
      suppliers,
      purchases,
      purchaseItems,
      sales,
      saleItems,
      saleItemBatches,
      expenses,
      movements,
      closings,
    },
  };
}

export function restorePharmacyBackup(
  storeId: number,
  userId: number,
  backup: {
    backupVersion?: string;
    data?: Record<string, unknown>;
  }
) {
  if (!backup?.data || typeof backup.data !== 'object') {
    throw new Error('ملف النسخة الاحتياطية غير صالح.');
  }
  const d = backup.data as Record<string, Array<Record<string, unknown>> | Record<string, unknown> | undefined>;

  return withTransaction(() => {
    db.prepare(`DELETE FROM pharmacy_sale_cancellations WHERE store_id = ?`).run(storeId);
    db.prepare(
      `DELETE FROM pharmacy_sale_item_batches WHERE sale_item_id IN (
        SELECT si.id FROM pharmacy_sale_items si
        JOIN pharmacy_sales s ON s.id = si.sale_id
        WHERE s.store_id = ?
      )`
    ).run(storeId);
    db.prepare(`DELETE FROM pharmacy_sale_items WHERE sale_id IN (SELECT id FROM pharmacy_sales WHERE store_id = ?)`).run(
      storeId
    );
    db.prepare(`DELETE FROM pharmacy_sales WHERE store_id = ?`).run(storeId);
    db.prepare(
      `DELETE FROM pharmacy_purchase_items WHERE purchase_id IN (SELECT id FROM pharmacy_purchases WHERE store_id = ?)`
    ).run(storeId);
    db.prepare(`DELETE FROM pharmacy_purchases WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM pharmacy_movements WHERE store_id = ?`).run(storeId);
    db.prepare(
      `DELETE FROM pharmacy_stocktake_items WHERE stocktake_id IN (SELECT id FROM pharmacy_stocktakes WHERE store_id = ?)`
    ).run(storeId);
    db.prepare(`DELETE FROM pharmacy_stocktakes WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM pharmacy_batches WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM pharmacy_drug_barcodes WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM pharmacy_drugs WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM supplier_payments WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM suppliers WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM expenses WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM pharmacy_daily_closings WHERE store_id = ?`).run(storeId);

    const supplierIdMap = new Map<number, number>();
    const drugIdMap = new Map<number, number>();
    const batchIdMap = new Map<number, number>();
    const purchaseIdMap = new Map<number, number>();
    const saleIdMap = new Map<number, number>();
    const saleItemIdMap = new Map<number, number>();

    const settings = d.settings as Record<string, unknown> | undefined;
    if (settings && typeof settings === 'object') {
      db.prepare(
        `UPDATE store_settings
         SET shop_name = COALESCE(?, shop_name),
             phone = COALESCE(?, phone),
             address = COALESCE(?, address),
             currency = COALESCE(?, currency),
             printer_name = COALESCE(?, printer_name),
             receipt_size = COALESCE(?, receipt_size),
             barcode_prefix = COALESCE(?, barcode_prefix),
             auto_print_enabled = COALESCE(?, auto_print_enabled),
             updated_at = datetime('now')
         WHERE store_id = ?`
      ).run(
        settings.shop_name ? String(settings.shop_name) : null,
        settings.phone !== undefined ? String(settings.phone) : null,
        settings.address !== undefined ? String(settings.address) : null,
        settings.currency ? String(settings.currency) : null,
        settings.printer_name ? String(settings.printer_name) : null,
        settings.receipt_size ? String(settings.receipt_size) : null,
        settings.barcode_prefix !== undefined ? String(settings.barcode_prefix) : null,
        settings.auto_print_enabled !== undefined ? (Number(settings.auto_print_enabled) ? 1 : 0) : null,
        storeId
      );
    }

    const suppliers = Array.isArray(d.suppliers) ? d.suppliers : [];
    const insSup = db.prepare(
      `INSERT INTO suppliers (store_id, name, phone, address, notes, total_debt) VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const s of suppliers) {
      const info = insSup.run(
        storeId,
        String(s.name || 'مورد'),
        String(s.phone || ''),
        String(s.address || ''),
        String(s.notes || ''),
        Number(s.total_debt || 0)
      );
      supplierIdMap.set(Number(s.id), Number(info.lastInsertRowid));
    }

    const drugs = Array.isArray(d.drugs) ? d.drugs : [];
    const insDrug = db.prepare(
      `INSERT INTO pharmacy_drugs
       (store_id, name, primary_barcode, manufacturer, active_ingredient, concentration, dosage_form, shelf_location, purchase_price, sale_price, min_stock, supplier_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const dr of drugs) {
      const mappedSup = dr.supplier_id ? (supplierIdMap.get(Number(dr.supplier_id)) ?? null) : null;
      const info = insDrug.run(
        storeId,
        String(dr.name || 'دواء'),
        String(dr.primary_barcode || `BC-${dr.id}`),
        String(dr.manufacturer || ''),
        String(dr.active_ingredient || ''),
        String(dr.concentration || ''),
        String(dr.dosage_form || 'أقراص'),
        String(dr.shelf_location || ''),
        Number(dr.purchase_price || 0),
        Number(dr.sale_price || 0),
        Number(dr.min_stock || 5),
        mappedSup,
        Number(dr.is_active ?? 1)
      );
      drugIdMap.set(Number(dr.id), Number(info.lastInsertRowid));
    }

    const barcodes = Array.isArray(d.barcodes) ? d.barcodes : [];
    const insBc = db.prepare(
      `INSERT OR IGNORE INTO pharmacy_drug_barcodes (store_id, drug_id, barcode) VALUES (?, ?, ?)`
    );
    for (const bc of barcodes) {
      const newDrugId = drugIdMap.get(Number(bc.drug_id));
      if (newDrugId && bc.barcode) {
        insBc.run(storeId, newDrugId, String(bc.barcode));
      }
    }

    const purchases = Array.isArray(d.purchases) ? d.purchases : [];
    const insPur = db.prepare(
      `INSERT INTO pharmacy_purchases
       (store_id, supplier_id, invoice_number, total_amount, paid_amount, remaining_amount, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`
    );
    for (const pu of purchases) {
      const mappedSup = pu.supplier_id ? (supplierIdMap.get(Number(pu.supplier_id)) ?? null) : null;
      const info = insPur.run(
        storeId,
        mappedSup,
        String(pu.invoice_number || `PHP-${pu.id}`),
        Number(pu.total_amount || 0),
        Number(pu.paid_amount || 0),
        Number(pu.remaining_amount || 0),
        String(pu.notes || ''),
        userId,
        pu.created_at ? String(pu.created_at) : null
      );
      purchaseIdMap.set(Number(pu.id), Number(info.lastInsertRowid));
    }

    const batches = Array.isArray(d.batches) ? d.batches : [];
    const insBatch = db.prepare(
      `INSERT OR IGNORE INTO pharmacy_batches
       (store_id, drug_id, batch_number, expiry_date, quantity, purchase_price, sale_price, purchase_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const b of batches) {
      const newDrugId = drugIdMap.get(Number(b.drug_id));
      if (!newDrugId) continue;
      const mappedPur = b.purchase_id ? (purchaseIdMap.get(Number(b.purchase_id)) ?? null) : null;
      const info = insBatch.run(
        storeId,
        newDrugId,
        String(b.batch_number || 'B1'),
        String(b.expiry_date || '2028-01-01'),
        Number(b.quantity || 0),
        Number(b.purchase_price || 0),
        Number(b.sale_price || 0),
        mappedPur
      );
      batchIdMap.set(Number(b.id), Number(info.lastInsertRowid));
    }

    const purchaseItems = Array.isArray(d.purchaseItems) ? d.purchaseItems : [];
    const insPurItem = db.prepare(
      `INSERT INTO pharmacy_purchase_items
       (purchase_id, drug_id, drug_name, batch_number, expiry_date, quantity, unit_cost, sale_price, line_total)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const pi of purchaseItems) {
      const newPurId = purchaseIdMap.get(Number(pi.purchase_id));
      const newDrugId = drugIdMap.get(Number(pi.drug_id));
      if (newPurId && newDrugId) {
        insPurItem.run(
          newPurId,
          newDrugId,
          String(pi.drug_name || ''),
          String(pi.batch_number || ''),
          String(pi.expiry_date || ''),
          Number(pi.quantity || 0),
          Number(pi.unit_cost || 0),
          Number(pi.sale_price || 0),
          Number(pi.line_total || 0)
        );
      }
    }

    const sales = Array.isArray(d.sales) ? d.sales : [];
    const insSale = db.prepare(
      `INSERT INTO pharmacy_sales
       (store_id, invoice_number, client_tx_id, total_amount, total_cost, gross_profit, items_count, payment_method, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`
    );
    for (const sa of sales) {
      const info = insSale.run(
        storeId,
        String(sa.invoice_number || `PH-${sa.id}`),
        String(sa.client_tx_id || crypto.randomUUID()),
        Number(sa.total_amount || 0),
        Number(sa.total_cost || 0),
        Number(sa.gross_profit || 0),
        Number(sa.items_count || 0),
        String(sa.payment_method || 'نقدي'),
        String(sa.status || 'completed'),
        userId,
        sa.created_at ? String(sa.created_at) : null
      );
      saleIdMap.set(Number(sa.id), Number(info.lastInsertRowid));
    }

    const saleItems = Array.isArray(d.saleItems) ? d.saleItems : [];
    const insSaleItem = db.prepare(
      `INSERT INTO pharmacy_sale_items
       (sale_id, drug_id, drug_name, quantity, unit_price, unit_cost, line_total, line_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const si of saleItems) {
      const newSaleId = saleIdMap.get(Number(si.sale_id));
      const newDrugId = drugIdMap.get(Number(si.drug_id));
      if (newSaleId && newDrugId) {
        const info = insSaleItem.run(
          newSaleId,
          newDrugId,
          String(si.drug_name || ''),
          Number(si.quantity || 0),
          Number(si.unit_price || 0),
          Number(si.unit_cost || 0),
          Number(si.line_total || 0),
          Number(si.line_cost || 0)
        );
        saleItemIdMap.set(Number(si.id), Number(info.lastInsertRowid));
      }
    }

    const saleItemBatches = Array.isArray(d.saleItemBatches) ? d.saleItemBatches : [];
    const insSib = db.prepare(
      `INSERT INTO pharmacy_sale_item_batches (sale_item_id, batch_id, batch_number, expiry_date, quantity, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const sib of saleItemBatches) {
      const newSi = saleItemIdMap.get(Number(sib.sale_item_id));
      const newB = batchIdMap.get(Number(sib.batch_id));
      if (newSi && newB) {
        insSib.run(
          newSi,
          newB,
          String(sib.batch_number || ''),
          String(sib.expiry_date || ''),
          Number(sib.quantity || 0),
          Number(sib.unit_cost || 0)
        );
      }
    }

    const expenses = Array.isArray(d.expenses) ? d.expenses : [];
    const insExp = db.prepare(
      `INSERT INTO expenses (store_id, title, expense_type, amount, expense_date, payment_method, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ex of expenses) {
      insExp.run(
        storeId,
        String(ex.title || 'مصروف'),
        String(ex.expense_type || 'تشغيلي'),
        Number(ex.amount || 0),
        String(ex.expense_date || getTodayIso()),
        String(ex.payment_method || 'نقدي'),
        String(ex.notes || ''),
        userId
      );
    }

    const movements = Array.isArray(d.movements) ? d.movements : [];
    const insMove = db.prepare(
      `INSERT INTO pharmacy_movements
       (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`
    );
    for (const m of movements) {
      const newDrugId = drugIdMap.get(Number(m.drug_id));
      if (!newDrugId) continue;
      const newBatchId = m.batch_id ? (batchIdMap.get(Number(m.batch_id)) ?? null) : null;
      insMove.run(
        storeId,
        newDrugId,
        newBatchId,
        String(m.batch_number || ''),
        String(m.expiry_date || ''),
        String(m.movement_type || 'batch_adjustment'),
        Number(m.quantity_delta || 0),
        Number(m.before_qty || 0),
        Number(m.after_qty || 0),
        String(m.reference_id || ''),
        String(m.notes || ''),
        userId,
        m.created_at ? String(m.created_at) : null
      );
    }

    const closings = Array.isArray(d.closings) ? d.closings : [];
    const insClose = db.prepare(
      `INSERT INTO pharmacy_daily_closings
       (store_id, closing_date, sales_total, cogs_total, gross_profit, purchases_total, expenses_total, net_profit, cash_total, invoices_count, notes, closed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`
    );
    for (const cl of closings) {
      insClose.run(
        storeId,
        String(cl.closing_date || getTodayIso()),
        Number(cl.sales_total || 0),
        Number(cl.cogs_total || 0),
        Number(cl.gross_profit || 0),
        Number(cl.purchases_total || 0),
        Number(cl.expenses_total || 0),
        Number(cl.net_profit || 0),
        Number(cl.cash_total || 0),
        Number(cl.invoices_count || 0),
        String(cl.notes || ''),
        userId,
        cl.created_at ? String(cl.created_at) : null
      );
    }

    logAudit(storeId, userId, 'PHARMA_RESTORE_BACKUP', 'store', String(storeId), {
      drugsCount: drugs.length,
      salesCount: sales.length,
    });

    return { drugsRestored: drugs.length, salesRestored: sales.length };
  });
}
