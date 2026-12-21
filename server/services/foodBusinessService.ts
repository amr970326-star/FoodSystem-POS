import crypto from 'node:crypto';
import { db, withTransaction } from '../db.ts';
import {
  assertBarcodeAvailable,
  generateUniqueCode128BarcodeUnsafeInTx,
  registerBarcodeInLedger,
} from './barcodeService.ts';
import { emitStoreNotification } from './notificationService.ts';
import { broadcastStoreEvent } from './realtimeService.ts';
import { getStoreCashBalance } from './returnsService.ts';

export function logAudit(
  storeId: number | null,
  userId: number | null,
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown> = {}
) {
  db.prepare(
    `INSERT INTO audit_logs (store_id, user_id, action, entity_type, entity_id, details_json)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(storeId, userId, action, entityType, entityId, JSON.stringify(details));
}

// ==================== PRODUCTS & BARCODES ====================

export function listProducts(storeId: number) {
  const products = db
    .prepare(
      `SELECT p.*, s.name as supplier_name
       FROM products p
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.store_id = ? AND p.is_active = 1
       ORDER BY p.id DESC`
    )
    .all(storeId) as Array<Record<string, unknown>>;

  const barcodes = db
    .prepare(`SELECT product_id, barcode FROM product_barcodes WHERE store_id = ?`)
    .all(storeId) as Array<{ product_id: number; barcode: string }>;

  const barcodeMap = new Map<number, string[]>();
  for (const b of barcodes) {
    const arr = barcodeMap.get(b.product_id) ?? [];
    arr.push(b.barcode);
    barcodeMap.set(b.product_id, arr);
  }

  return products.map((p) => ({
    ...p,
    barcodes: barcodeMap.get(Number(p.id)) ?? [],
  }));
}

export function upsertProduct(
  storeId: number,
  userId: number,
  input: {
    id?: number;
    name: string;
    category?: string;
    has_barcode: boolean;
    auto_generate_barcode?: boolean;
    barcodes?: string[];
    purchase_price: number;
    sale_price: number;
    stock_qty: number;
    min_stock: number;
    expiry_date?: string | null;
    supplier_id?: number | null;
    image_url?: string;
    description?: string;
    sku?: string;
    color?: string;
    size?: string;
    prep_time_minutes?: number | string | null;
  }
) {
  const cleanName = input.name.trim();
  if (!cleanName) throw new Error('اسم المنتج مطلوب.');
  if (input.sale_price < 0 || input.purchase_price < 0) throw new Error('الأسعار لا يمكن أن تكون سالبة.');
  let normalizedPrepTime: number | null = null;
  if (input.prep_time_minutes !== undefined && input.prep_time_minutes !== null && input.prep_time_minutes !== '') {
    const parsedPrep = Math.round(Number(input.prep_time_minutes));
    if (!Number.isFinite(parsedPrep) || parsedPrep < 0 || parsedPrep > 1440) {
      throw new Error('وقت تحضير الوجبة يجب أن يكون عدداً صحيحاً بين 0 و 1440 دقيقة.');
    }
    normalizedPrepTime = parsedPrep === 0 ? null : parsedPrep;
  }

  return withTransaction(() => {
    const settingsRow = db
      .prepare(`SELECT auto_barcode_enabled FROM store_settings WHERE store_id = ?`)
      .get(storeId) as { auto_barcode_enabled?: number } | undefined;
    const autoBarcodeEnabled = Number(settingsRow?.auto_barcode_enabled ?? 1) === 1;

    let effectiveHasBarcode = Boolean(input.has_barcode || input.auto_generate_barcode);
    let cleanBarcodes = effectiveHasBarcode
      ? Array.from(new Set((input.barcodes ?? []).map((b) => b.trim()).filter(Boolean)))
      : [];

    if (effectiveHasBarcode && cleanBarcodes.length === 0) {
      if (autoBarcodeEnabled || input.auto_generate_barcode) {
        const generated = generateUniqueCode128BarcodeUnsafeInTx(
          storeId,
          'food',
          undefined,
          'reserved',
          null
        );
        cleanBarcodes = [generated];
        effectiveHasBarcode = true;
      } else {
        throw new Error('يرجى إدخال باركود واحد على الأقل أو اختيار "منتج بدون باركود".');
      }
    }

    // Enforce store-wide uniqueness across permanent barcode registry and active items
    for (const bc of cleanBarcodes) {
      assertBarcodeAvailable(storeId, bc, 'product', input.id);
    }

    const primaryBarcode = cleanBarcodes[0] ?? null;
    let productId = input.id;

    if (productId) {
      const existing = db
        .prepare(`SELECT * FROM products WHERE id = ? AND store_id = ?`)
        .get(productId, storeId) as { stock_qty: number; image_url?: string } | undefined;
      if (!existing) throw new Error('المنتج غير موجود.');

      const nextImageUrl =
        input.image_url !== undefined ? input.image_url.trim() : String(existing.image_url || '');

      db.prepare(
        `UPDATE products
         SET name = ?, category = ?, has_barcode = ?, primary_barcode = ?,
             purchase_price = ?, sale_price = ?, stock_qty = ?, min_stock = ?,
             expiry_date = ?, supplier_id = ?, image_url = ?, description = ?, sku = ?,
             color = ?, size = ?, prep_time_minutes = ?,
             updated_at = datetime('now')
         WHERE id = ? AND store_id = ?`
      ).run(
        cleanName,
        input.category?.trim() || 'مواد غذائية',
        effectiveHasBarcode ? 1 : 0,
        primaryBarcode,
        Number(input.purchase_price),
        Number(input.sale_price),
        Number(input.stock_qty),
        Number(input.min_stock),
        input.expiry_date || null,
        input.supplier_id || null,
        nextImageUrl,
        input.description?.trim() || '',
        input.sku?.trim() || '',
        input.color?.trim() || '',
        input.size?.trim() || '',
        normalizedPrepTime,
        productId,
        storeId
      );

      if (existing.stock_qty !== Number(input.stock_qty)) {
        const delta = Number(input.stock_qty) - existing.stock_qty;
        db.prepare(
          `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, notes, created_by)
           VALUES (?, ?, 'manual_adjustment', ?, ?, ?, 'تعديل رصيد من بطاقة المنتج', ?)`
        ).run(storeId, productId, delta, existing.stock_qty, Number(input.stock_qty), userId);
      }
    } else {
      const info = db
        .prepare(
          `INSERT INTO products (store_id, name, category, has_barcode, primary_barcode, purchase_price, sale_price, stock_qty, min_stock, expiry_date, supplier_id, image_url, description, sku, color, size, prep_time_minutes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          storeId,
          cleanName,
          input.category?.trim() || 'مواد غذائية',
          effectiveHasBarcode ? 1 : 0,
          primaryBarcode,
          Number(input.purchase_price),
          Number(input.sale_price),
          Number(input.stock_qty),
          Number(input.min_stock),
          input.expiry_date || null,
          input.supplier_id || null,
          input.image_url?.trim() || '',
          input.description?.trim() || '',
          input.sku?.trim() || '',
          input.color?.trim() || '',
          input.size?.trim() || '',
          normalizedPrepTime
        );
      productId = Number(info.lastInsertRowid);

      if (Number(input.stock_qty) !== 0) {
        db.prepare(
          `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, notes, created_by)
           VALUES (?, ?, 'manual_adjustment', ?, 0, ?, 'رصيد افتتاحي للمنتج', ?)`
        ).run(storeId, productId, Number(input.stock_qty), Number(input.stock_qty), userId);
      }
    }

    db.prepare(`DELETE FROM product_barcodes WHERE store_id = ? AND product_id = ?`).run(storeId, productId);
    const insertBc = db.prepare(`INSERT INTO product_barcodes (store_id, product_id, barcode) VALUES (?, ?, ?)`);
    for (const bc of cleanBarcodes) {
      insertBc.run(storeId, productId, bc);
      registerBarcodeInLedger(storeId, 'food', bc, 'product', productId);
    }

    logAudit(storeId, userId, input.id ? 'UPDATE_PRODUCT' : 'CREATE_PRODUCT', 'product', String(productId), {
      name: cleanName,
      has_barcode: effectiveHasBarcode,
    });

    const saved = listProducts(storeId).find((p) => Number((p as Record<string, unknown>).id) === productId);
    broadcastStoreEvent(storeId, 'inventory:updated', { productId });
    return saved;
  });
}

export function deleteProduct(storeId: number, userId: number, productId: number): boolean {
  const info = db
    .prepare(`UPDATE products SET is_active = 0, updated_at = datetime('now') WHERE id = ? AND store_id = ? AND is_active = 1`)
    .run(productId, storeId);
  if (Number(info.changes) === 0) {
    return false;
  }
  db.prepare(`DELETE FROM product_barcodes WHERE store_id = ? AND product_id = ?`).run(storeId, productId);
  logAudit(storeId, userId, 'ARCHIVE_PRODUCT', 'product', String(productId), {});
  return true;
}

// ==================== SALES / POS ====================

export function createSale(
  storeId: number,
  userId: number,
  input: {
    clientTxId?: string;
    items: Array<{ productId: number; quantity: number; color?: string; size?: string; notes?: string }>;
    paymentMethod?: string;
    discountAmount?: number;
    taxAmount?: number;
    deviceId?: string;
    createdAt?: string;
  }
) {
  if (!input.items || input.items.length === 0) {
    throw new Error('لا يمكن إتمام فاتورة فارغة.');
  }
  const clientTxId = input.clientTxId?.trim() || crypto.randomUUID();
  const userRow = db.prepare(`SELECT name FROM users WHERE id = ?`).get(userId) as { name?: string } | undefined;
  const cashierName = userRow?.name || '';

  const saleResult = withTransaction(() => {
    const existing = db
      .prepare(`SELECT * FROM sales WHERE store_id = ? AND client_tx_id = ?`)
      .get(storeId, clientTxId) as Record<string, unknown> | undefined;

    if (existing) {
      const existingId = Number(existing.id);
      const existingItems = db.prepare(`SELECT * FROM sale_items WHERE sale_id = ?`).all(existingId);
      return {
        ...(existing as { id: number; invoice_number: string }),
        id: existingId,
        items: existingItems,
        duplicate: true,
      };
    }

    const invoiceSeq = (
      db.prepare(`SELECT COUNT(*) as c FROM sales WHERE store_id = ?`).get(storeId) as { c: number }
    ).c + 1;
    const invoiceNumber = `INV-${String(storeId).padStart(2, '0')}-${String(invoiceSeq).padStart(6, '0')}`;

    let subtotalAmount = 0;
    let totalCost = 0;
    let itemsCount = 0;

    const preparedItems: Array<{
      productId: number;
      name: string;
      quantity: number;
      unitPrice: number;
      unitCost: number;
      lineTotal: number;
      lineCost: number;
      beforeQty: number;
      afterQty: number;
      color: string;
      size: string;
      notes: string;
    }> = [];

    for (const line of input.items) {
      const qty = Number(line.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new Error('الكمية يجب أن تكون أكبر من صفر.');
      }
      const prod = db
        .prepare(`SELECT * FROM products WHERE id = ? AND store_id = ? AND is_active = 1`)
        .get(line.productId, storeId) as
        | { id: number; name: string; sale_price: number; purchase_price: number; stock_qty: number; color?: string; size?: string }
        | undefined;
      if (!prod) {
        throw new Error(`المنتج رقم ${line.productId} غير موجود.`);
      }

      const lineTotal = Number((prod.sale_price * qty).toFixed(2));
      const lineCost = Number((prod.purchase_price * qty).toFixed(2));
      subtotalAmount += lineTotal;
      totalCost += lineCost;
      itemsCount += qty;

      preparedItems.push({
        productId: prod.id,
        name: prod.name,
        quantity: qty,
        unitPrice: prod.sale_price,
        unitCost: prod.purchase_price,
        lineTotal,
        lineCost,
        beforeQty: prod.stock_qty,
        afterQty: Number((prod.stock_qty - qty).toFixed(3)),
        color: (line.color ?? prod.color ?? '').trim(),
        size: (line.size ?? prod.size ?? '').trim(),
        notes: (line.notes ?? '').trim(),
      });
    }

    subtotalAmount = Number(subtotalAmount.toFixed(2));
    const discountAmount = Math.max(0, Math.min(subtotalAmount, Number(input.discountAmount || 0)));
    const taxAmount = Math.max(0, Number(input.taxAmount || 0));
    const totalAmount = Number((subtotalAmount - discountAmount + taxAmount).toFixed(2));
    totalCost = Number(totalCost.toFixed(2));
    const grossProfit = Number((totalAmount - totalCost).toFixed(2));

    const saleInfo = db
      .prepare(
        `INSERT INTO sales (store_id, invoice_number, client_tx_id, subtotal_amount, discount_amount, tax_amount, total_amount, total_cost, gross_profit, items_count, payment_method, status, created_by, cashier_name, device_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, COALESCE(?, datetime('now')))`
      )
      .run(
        storeId,
        invoiceNumber,
        clientTxId,
        subtotalAmount,
        discountAmount,
        taxAmount,
        totalAmount,
        totalCost,
        grossProfit,
        Math.round(itemsCount),
        input.paymentMethod || 'نقدي',
        userId,
        cashierName,
        input.deviceId?.trim() || '',
        input.createdAt || null
      );

    const saleId = Number(saleInfo.lastInsertRowid);
    const insertItem = db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, unit_cost, line_total, line_cost, color, size, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const updateStock = db.prepare(`UPDATE products SET stock_qty = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`);
    const insertMove = db.prepare(
      `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
       VALUES (?, ?, 'sale', ?, ?, ?, ?, ?, ?)`
    );

    for (const item of preparedItems) {
      insertItem.run(
        saleId,
        item.productId,
        item.name,
        item.quantity,
        item.unitPrice,
        item.unitCost,
        item.lineTotal,
        item.lineCost,
        item.color,
        item.size,
        item.notes
      );
      updateStock.run(item.afterQty, item.productId, storeId);
      insertMove.run(
        storeId,
        item.productId,
        -item.quantity,
        item.beforeQty,
        item.afterQty,
        invoiceNumber,
        `بيع فاتورة ${invoiceNumber} (${cashierName || 'كاشير'})`,
        userId
      );
    }

    logAudit(storeId, userId, 'COMPLETE_SALE', 'sale', invoiceNumber, {
      saleId,
      totalAmount,
      discountAmount,
      grossProfit,
      cashierName,
      deviceId: input.deviceId || '',
    });

    emitStoreNotification(storeId, 'food', {
      eventKey: `food:sale:${invoiceNumber}`,
      category: 'sale_completed',
      title: `فاتورة بيع جديدة (${invoiceNumber})`,
      message: `تم إتمام فاتورة بقيمة ${totalAmount.toFixed(2)} (${input.paymentMethod || 'نقدي'}) بواسطة ${cashierName || 'الكاشير'}.`,
      severity: 'info',
      entityType: 'sale',
      entityId: String(saleId),
      targetTab: 'invoices',
    });

    const created = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId) as Record<string, unknown>;
    const items = db.prepare(`SELECT * FROM sale_items WHERE sale_id = ?`).all(saleId);
    return {
      ...created,
      id: saleId,
      invoice_number: invoiceNumber,
      items,
      duplicate: false,
    };
  });

  if (!saleResult.duplicate) {
    broadcastStoreEvent(storeId, 'sale:created', {
      saleId: saleResult.id,
      invoiceNumber: saleResult.invoice_number,
    });
    broadcastStoreEvent(storeId, 'inventory:updated', { source: 'sale' });
  }

  return saleResult;
}

export function listSales(storeId: number, search = '', dateFilter = '') {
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
       FROM sales s
       LEFT JOIN users u ON u.id = s.created_by
       LEFT JOIN sale_cancellations sc ON sc.sale_id = s.id
       WHERE ${conditions.join(' AND ')}
       ORDER BY s.id DESC
       LIMIT 200`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const getItems = db.prepare(`SELECT * FROM sale_items WHERE sale_id = ?`);
  const getReturns = db.prepare(`SELECT * FROM sales_returns WHERE store_id = ? AND sale_id = ? ORDER BY id DESC`);
  return sales.map((s) => ({
    ...s,
    items: getItems.all(Number(s.id)),
    returns: getReturns.all(storeId, Number(s.id)),
  }));
}

export function cancelSale(storeId: number, userId: number, saleId: number, reason: string) {
  if (!reason.trim()) throw new Error('يجب إدخال سبب إلغاء الفاتورة.');

  return withTransaction(() => {
    const sale = db
      .prepare(`SELECT * FROM sales WHERE id = ? AND store_id = ?`)
      .get(saleId, storeId) as { id: number; invoice_number: string; status: string } | undefined;

    if (!sale) throw new Error('الفاتورة غير موجودة.');
    if (sale.status === 'cancelled') throw new Error('هذه الفاتورة ملغاة مسبقاً.');

    // Never delete the original invoice; mark cancelled and log reason
    db.prepare(`UPDATE sales SET status = 'cancelled' WHERE id = ? AND store_id = ?`).run(saleId, storeId);
    db.prepare(
      `INSERT INTO sale_cancellations (store_id, sale_id, reason, cancelled_by) VALUES (?, ?, ?, ?)`
    ).run(storeId, saleId, reason.trim(), userId);

    const items = db
      .prepare(`SELECT * FROM sale_items WHERE sale_id = ?`)
      .all(saleId) as Array<{ product_id: number; quantity: number }>;

    for (const item of items) {
      const prod = db
        .prepare(`SELECT stock_qty FROM products WHERE id = ? AND store_id = ?`)
        .get(item.product_id, storeId) as { stock_qty: number } | undefined;
      if (prod) {
        const afterQty = Number((prod.stock_qty + item.quantity).toFixed(3));
        db.prepare(`UPDATE products SET stock_qty = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`).run(
          afterQty,
          item.product_id,
          storeId
        );
        db.prepare(
          `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, 'cancellation', ?, ?, ?, ?, ?, ?)`
        ).run(
          storeId,
          item.product_id,
          item.quantity,
          prod.stock_qty,
          afterQty,
          sale.invoice_number,
          `إرجاع مخزون لإلغاء فاتورة ${sale.invoice_number}: ${reason.trim()}`,
          userId
        );
      }
    }

    logAudit(storeId, userId, 'CANCEL_SALE', 'sale', sale.invoice_number, { saleId, reason: reason.trim() });
    return { success: true };
  });
}

// ==================== HELD INVOICES ====================

export function listHeldInvoices(storeId: number) {
  return db
    .prepare(`SELECT * FROM held_invoices WHERE store_id = ? ORDER BY id DESC`)
    .all(storeId);
}

export function createHeldInvoice(
  storeId: number,
  userId: number,
  label: string,
  items: unknown[],
  totalAmount: number
) {
  const info = db
    .prepare(
      `INSERT INTO held_invoices (store_id, label, items_json, total_amount, created_by) VALUES (?, ?, ?, ?, ?)`
    )
    .run(storeId, label.trim() || 'فاتورة معلقة', JSON.stringify(items), totalAmount, userId);
  return db.prepare(`SELECT * FROM held_invoices WHERE id = ?`).get(info.lastInsertRowid);
}

export function deleteHeldInvoice(storeId: number, heldId: number) {
  db.prepare(`DELETE FROM held_invoices WHERE id = ? AND store_id = ?`).run(heldId, storeId);
}

// ==================== SUPPLIERS & PURCHASES ====================

export function listSuppliers(storeId: number) {
  const suppliers = db
    .prepare(`SELECT * FROM suppliers WHERE store_id = ? ORDER BY id DESC`)
    .all(storeId) as Array<Record<string, unknown>>;

  const getPurchases = db.prepare(`SELECT * FROM purchases WHERE supplier_id = ? AND store_id = ? ORDER BY id DESC`);
  const getPayments = db.prepare(
    `SELECT * FROM supplier_payments WHERE supplier_id = ? AND store_id = ? ORDER BY id DESC`
  );

  return suppliers.map((sup) => ({
    ...sup,
    purchases: getPurchases.all(Number(sup.id), storeId),
    payments: getPayments.all(Number(sup.id), storeId),
  }));
}

export function upsertSupplier(
  storeId: number,
  userId: number,
  input: { id?: number; name: string; phone?: string; address?: string; notes?: string }
) {
  if (!input.name.trim()) throw new Error('اسم المورد مطلوب.');
  if (input.id) {
    db.prepare(
      `UPDATE suppliers SET name = ?, phone = ?, address = ?, notes = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`
    ).run(input.name.trim(), input.phone?.trim() || '', input.address?.trim() || '', input.notes?.trim() || '', input.id, storeId);
    logAudit(storeId, userId, 'UPDATE_SUPPLIER', 'supplier', String(input.id), { name: input.name });
    return db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(input.id);
  }
  const info = db
    .prepare(`INSERT INTO suppliers (store_id, name, phone, address, notes) VALUES (?, ?, ?, ?, ?)`)
    .run(storeId, input.name.trim(), input.phone?.trim() || '', input.address?.trim() || '', input.notes?.trim() || '');
  logAudit(storeId, userId, 'CREATE_SUPPLIER', 'supplier', String(info.lastInsertRowid), { name: input.name });
  return db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(info.lastInsertRowid);
}

export function recordSupplierPayment(
  storeId: number,
  userId: number,
  input: { supplierId: number; amount: number; paymentMethod?: string; notes?: string }
) {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('قيمة الدفعة يجب أن تكون أكبر من صفر.');

  return withTransaction(() => {
    const sup = db
      .prepare(`SELECT * FROM suppliers WHERE id = ? AND store_id = ?`)
      .get(input.supplierId, storeId) as { id: number; name: string; total_debt: number } | undefined;
    if (!sup) throw new Error('المورد غير موجود.');

    const newDebt = Math.max(0, Number((sup.total_debt - amount).toFixed(2)));
    db.prepare(`UPDATE suppliers SET total_debt = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`).run(
      newDebt,
      sup.id,
      storeId
    );
    db.prepare(
      `INSERT INTO supplier_payments (store_id, supplier_id, amount, payment_method, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(storeId, sup.id, amount, input.paymentMethod || 'نقدي', input.notes?.trim() || '', userId);

    logAudit(storeId, userId, 'SUPPLIER_PAYMENT', 'supplier', String(sup.id), { amount, newDebt });
    return { supplierId: sup.id, newDebt };
  });
}

export function createPurchase(
  storeId: number,
  userId: number,
  input: {
    supplierId: number | null;
    invoiceNumber?: string;
    paidAmount: number;
    notes?: string;
    items: Array<{ productId: number; quantity: number; unitCost: number }>;
  }
) {
  if (!input.items || input.items.length === 0) throw new Error('يجب إضافة منتج واحد على الأقل لفاتورة الشراء.');

  return withTransaction(() => {
    let totalAmount = 0;
    const prepared: Array<{
      productId: number;
      productName: string;
      quantity: number;
      unitCost: number;
      lineTotal: number;
      beforeQty: number;
      afterQty: number;
    }> = [];

    for (const item of input.items) {
      const qty = Number(item.quantity);
      const cost = Number(item.unitCost);
      if (qty <= 0 || cost < 0) throw new Error('الكمية والتكلفة غير صحيحة.');
      const prod = db
        .prepare(`SELECT id, name, stock_qty FROM products WHERE id = ? AND store_id = ? AND is_active = 1`)
        .get(item.productId, storeId) as { id: number; name: string; stock_qty: number } | undefined;
      if (!prod) throw new Error('أحد المنتجات غير موجود.');

      const lineTotal = Number((qty * cost).toFixed(2));
      totalAmount += lineTotal;
      prepared.push({
        productId: prod.id,
        productName: prod.name,
        quantity: qty,
        unitCost: cost,
        lineTotal,
        beforeQty: prod.stock_qty,
        afterQty: Number((prod.stock_qty + qty).toFixed(3)),
      });
    }

    totalAmount = Number(totalAmount.toFixed(2));
    const paidAmount = Math.max(0, Number(input.paidAmount));
    const remainingAmount = Math.max(0, Number((totalAmount - paidAmount).toFixed(2)));
    const seq = (db.prepare(`SELECT COUNT(*) as c FROM purchases WHERE store_id = ?`).get(storeId) as { c: number }).c + 1;
    const invoiceNumber = input.invoiceNumber?.trim() || `PUR-${String(seq).padStart(5, '0')}`;

    const info = db
      .prepare(
        `INSERT INTO purchases (store_id, supplier_id, invoice_number, total_amount, paid_amount, remaining_amount, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(storeId, input.supplierId || null, invoiceNumber, totalAmount, paidAmount, remainingAmount, input.notes?.trim() || '', userId);

    const purchaseId = Number(info.lastInsertRowid);
    const insItem = db.prepare(
      `INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit_cost, line_total)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    const updProd = db.prepare(
      `UPDATE products SET stock_qty = ?, purchase_price = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`
    );
    const insMove = db.prepare(
      `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
       VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?, ?)`
    );

    for (const p of prepared) {
      insItem.run(purchaseId, p.productId, p.productName, p.quantity, p.unitCost, p.lineTotal);
      updProd.run(p.afterQty, p.unitCost, p.productId, storeId);
      insMove.run(
        storeId,
        p.productId,
        p.quantity,
        p.beforeQty,
        p.afterQty,
        invoiceNumber,
        `توريد فاتورة شراء ${invoiceNumber}`,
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

    logAudit(storeId, userId, 'CREATE_PURCHASE', 'purchase', invoiceNumber, { totalAmount, remainingAmount });
    return db.prepare(`SELECT * FROM purchases WHERE id = ?`).get(purchaseId);
  });
}

export function listPurchases(storeId: number) {
  const purchases = db
    .prepare(
      `SELECT pu.*, s.name as supplier_name
       FROM purchases pu
       LEFT JOIN suppliers s ON s.id = pu.supplier_id
       WHERE pu.store_id = ?
       ORDER BY pu.id DESC
       LIMIT 150`
    )
    .all(storeId) as Array<Record<string, unknown>>;
  const getItems = db.prepare(`SELECT * FROM purchase_items WHERE purchase_id = ?`);
  return purchases.map((p) => ({ ...p, items: getItems.all(Number(p.id)) }));
}

// ==================== INVENTORY MOVEMENTS & STOCKTAKES ====================

export function listInventoryMovements(storeId: number) {
  return db
    .prepare(
      `SELECT im.*, p.name as product_name, u.name as user_name
       FROM inventory_movements im
       JOIN products p ON p.id = im.product_id
       LEFT JOIN users u ON u.id = im.created_by
       WHERE im.store_id = ?
       ORDER BY im.id DESC
       LIMIT 250`
    )
    .all(storeId);
}

export function performStocktake(
  storeId: number,
  userId: number,
  input: { notes?: string; items: Array<{ productId: number; actualQty: number }> }
) {
  if (!input.items || input.items.length === 0) throw new Error('يرجى إدخال نتائج الجرد لمنتج واحد على الأقل.');

  return withTransaction(() => {
    let totalVarianceValue = 0;
    const rows: Array<{
      productId: number;
      name: string;
      systemQty: number;
      actualQty: number;
      varianceQty: number;
      unitCost: number;
    }> = [];

    for (const entry of input.items) {
      const prod = db
        .prepare(`SELECT id, name, stock_qty, purchase_price FROM products WHERE id = ? AND store_id = ? AND is_active = 1`)
        .get(entry.productId, storeId) as
        | { id: number; name: string; stock_qty: number; purchase_price: number }
        | undefined;
      if (!prod) continue;
      const actualQty = Number(entry.actualQty);
      const varianceQty = Number((actualQty - prod.stock_qty).toFixed(3));
      totalVarianceValue += varianceQty * prod.purchase_price;
      rows.push({
        productId: prod.id,
        name: prod.name,
        systemQty: prod.stock_qty,
        actualQty,
        varianceQty,
        unitCost: prod.purchase_price,
      });
    }

    const info = db
      .prepare(
        `INSERT INTO stocktakes (store_id, notes, total_items_checked, total_variance_value, created_by)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(storeId, input.notes?.trim() || '', rows.length, Number(totalVarianceValue.toFixed(2)), userId);
    const stocktakeId = Number(info.lastInsertRowid);

    const insItem = db.prepare(
      `INSERT INTO stocktake_items (stocktake_id, product_id, product_name, system_qty, actual_qty, variance_qty, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const updProd = db.prepare(`UPDATE products SET stock_qty = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`);
    const insMove = db.prepare(
      `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
       VALUES (?, ?, 'stocktake', ?, ?, ?, ?, ?, ?)`
    );

    for (const r of rows) {
      insItem.run(stocktakeId, r.productId, r.name, r.systemQty, r.actualQty, r.varianceQty, r.unitCost);
      if (r.varianceQty !== 0) {
        updProd.run(r.actualQty, r.productId, storeId);
        insMove.run(
          storeId,
          r.productId,
          r.varianceQty,
          r.systemQty,
          r.actualQty,
          `STK-${stocktakeId}`,
          `تسوية جرد فعلي #${stocktakeId}`,
          userId
        );
      }
    }

    logAudit(storeId, userId, 'STOCKTAKE', 'stocktake', String(stocktakeId), {
      itemsChecked: rows.length,
      totalVarianceValue: Number(totalVarianceValue.toFixed(2)),
    });

    return db.prepare(`SELECT * FROM stocktakes WHERE id = ?`).get(stocktakeId);
  });
}

// ==================== EXPENSES ====================

export function listExpenses(storeId: number) {
  return db.prepare(`SELECT * FROM expenses WHERE store_id = ? ORDER BY expense_date DESC, id DESC`).all(storeId);
}

export function createExpense(
  storeId: number,
  userId: number,
  input: {
    title: string;
    expenseType?: string;
    amount: number;
    expenseDate: string;
    paymentMethod?: string;
    notes?: string;
  }
) {
  if (!input.title.trim()) throw new Error('اسم المصروف مطلوب.');
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('مبلغ المصروف يجب أن يكون أكبر من صفر.');
  const expenseType = input.expenseType?.trim() || 'تشغيلي';

  const info = db
    .prepare(
      `INSERT INTO expenses (store_id, title, expense_type, amount, expense_date, payment_method, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      storeId,
      input.title.trim(),
      expenseType,
      amount,
      input.expenseDate || new Date().toISOString().slice(0, 10),
      input.paymentMethod || 'نقدي',
      input.notes?.trim() || '',
      userId
    );
  logAudit(storeId, userId, 'CREATE_EXPENSE', 'expense', String(info.lastInsertRowid), {
    title: input.title,
    expenseType,
    amount,
  });
  return db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(info.lastInsertRowid);
}

export function deleteExpense(storeId: number, userId: number, expenseId: number) {
  db.prepare(`DELETE FROM expenses WHERE id = ? AND store_id = ?`).run(expenseId, storeId);
  logAudit(storeId, userId, 'DELETE_EXPENSE', 'expense', String(expenseId), {});
}

// ==================== REPORTS & DAILY CLOSING ====================

export type UnifiedReportPeriod = 'daily' | 'weekly' | 'monthly' | 'yearly';

export function resolveUnifiedPeriodBounds(period: string): {
  period: UnifiedReportPeriod;
  periodLabel: string;
  startDate: string;
  endDate: string;
} {
  const normalized: UnifiedReportPeriod =
    period === 'weekly' || period === 'monthly' || period === 'yearly' ? period : 'daily';

  const startExpr =
    normalized === 'daily'
      ? `date('now')`
      : normalized === 'weekly'
        ? `date('now', '-6 days')`
        : normalized === 'monthly'
          ? `date('now', 'start of month')`
          : `date('now', 'start of year')`;

  const row = db
    .prepare(`SELECT ${startExpr} as startDate, date('now') as endDate`)
    .get() as { startDate: string; endDate: string };

  const periodLabel =
    normalized === 'daily'
      ? 'تقرير الجرد اليومي'
      : normalized === 'weekly'
        ? 'تقرير الجرد الأسبوعي'
        : normalized === 'monthly'
          ? 'تقرير الجرد الشهري'
          : 'تقرير الجرد السنوي';

  return {
    period: normalized,
    periodLabel,
    startDate: row.startDate,
    endDate: row.endDate,
  };
}

export function getReportsSummary(storeId: number, periodInput: UnifiedReportPeriod | string = 'daily') {
  const { period, periodLabel, startDate, endDate } = resolveUnifiedPeriodBounds(periodInput);

  const salesAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_amount), 0) as total_sales,
              COALESCE(SUM(total_cost), 0) as cogs,
              COALESCE(SUM(gross_profit), 0) as gross_profit,
              COUNT(*) as invoices_count
       FROM sales
       WHERE store_id = ? AND status = 'completed' AND date(created_at) BETWEEN ? AND ?`
    )
    .get(storeId, startDate, endDate) as {
    total_sales: number;
    cogs: number;
    gross_profit: number;
    invoices_count: number;
  };

  const expensesRows = db
    .prepare(
      `SELECT *
       FROM expenses
       WHERE store_id = ? AND date(expense_date) BETWEEN ? AND ?
       ORDER BY expense_date DESC, id DESC`
    )
    .all(storeId, startDate, endDate) as Array<Record<string, unknown>>;

  const totalExpensesRaw = expensesRows.reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const purchasesAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_amount), 0) as total_purchases
       FROM purchases
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?`
    )
    .get(storeId, startDate, endDate) as { total_purchases: number };

  const inventoryAgg = db
    .prepare(
      `SELECT COALESCE(SUM(stock_qty * purchase_price), 0) as inventory_cost_value,
              COALESCE(SUM(stock_qty * sale_price), 0) as inventory_retail_value,
              COUNT(*) as active_products
       FROM products
       WHERE store_id = ? AND is_active = 1`
    )
    .get(storeId) as { inventory_cost_value: number; inventory_retail_value: number; active_products: number };

  const debtAgg = db
    .prepare(`SELECT COALESCE(SUM(total_debt), 0) as total_supplier_debt FROM suppliers WHERE store_id = ?`)
    .get(storeId) as { total_supplier_debt: number };

  const topProducts = db
    .prepare(
      `SELECT si.product_id, si.product_name,
              SUM(si.quantity) as total_qty,
              SUM(si.line_total) as total_revenue,
              SUM(si.line_total - si.line_cost) as total_profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = ? AND s.status = 'completed' AND date(s.created_at) BETWEEN ? AND ?
       GROUP BY si.product_id, si.product_name
       ORDER BY total_qty DESC
       LIMIT 10`
    )
    .all(storeId, startDate, endDate);

  const slowMovingProducts = db
    .prepare(
      `SELECT p.id, p.name, p.stock_qty, p.sale_price, p.purchase_price,
              COALESCE(SUM(CASE WHEN s.status = 'completed' AND date(s.created_at) >= date('now', '-30 days') THEN si.quantity ELSE 0 END), 0) as sold_30d
       FROM products p
       LEFT JOIN sale_items si ON si.product_id = p.id
       LEFT JOIN sales s ON s.id = si.sale_id
       WHERE p.store_id = ? AND p.is_active = 1 AND p.stock_qty > 0
       GROUP BY p.id
       ORDER BY sold_30d ASC, p.stock_qty DESC
       LIMIT 10`
    )
    .all(storeId);

  // Full active product movement table & store health metrics
  const activeProductRows = db
    .prepare(
      `SELECT id, name, stock_qty, min_stock
       FROM products
       WHERE store_id = ? AND is_active = 1
       ORDER BY name COLLATE NOCASE ASC, id ASC`
    )
    .all(storeId) as Array<{ id: number; name: string; stock_qty: number; min_stock: number }>;

  const inMovementRows = db
    .prepare(
      `SELECT product_id,
              COALESCE(SUM(CASE WHEN movement_type != 'cancellation' AND quantity_delta > 0 THEN quantity_delta ELSE 0 END), 0) as in_qty
       FROM inventory_movements
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?
       GROUP BY product_id`
    )
    .all(storeId, startDate, endDate) as Array<{ product_id: number; in_qty: number }>;

  const soldProductRows = db
    .prepare(
      `SELECT si.product_id,
              COALESCE(SUM(si.quantity), 0) as sold_qty
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.store_id = ? AND s.status = 'completed' AND date(s.created_at) BETWEEN ? AND ?
       GROUP BY si.product_id`
    )
    .all(storeId, startDate, endDate) as Array<{ product_id: number; sold_qty: number }>;

  const returnedProductRows = db
    .prepare(
      `SELECT item_id as product_id,
              COALESCE(SUM(quantity), 0) as returned_qty
       FROM sales_returns
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?
       GROUP BY item_id`
    )
    .all(storeId, startDate, endDate) as Array<{ product_id: number; returned_qty: number }>;

  const returnsAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_refund), 0) as total_returns,
              COALESCE(SUM(unit_cost * restocked_qty), 0) as restocked_cost,
              COUNT(*) as returns_count
       FROM sales_returns
       WHERE store_id = ? AND date(created_at) BETWEEN ? AND ?`
    )
    .get(storeId, startDate, endDate) as {
    total_returns: number;
    restocked_cost: number;
    returns_count: number;
  };

  const inMap = new Map<number, number>();
  for (const r of inMovementRows) {
    inMap.set(Number(r.product_id), Number(r.in_qty || 0));
  }

  const returnedMap = new Map<number, number>();
  for (const r of returnedProductRows) {
    returnedMap.set(Number(r.product_id), Number(r.returned_qty || 0));
  }

  const soldMap = new Map<number, number>();
  for (const r of soldProductRows) {
    const netSold = Math.max(0, Number(r.sold_qty || 0) - (returnedMap.get(Number(r.product_id)) ?? 0));
    soldMap.set(Number(r.product_id), netSold);
  }

  let lowStockCount = 0;
  let outOfStockCount = 0;
  let unsoldCount = 0;
  let addedProductsCount = 0;

  const productMovements = activeProductRows.map((p) => {
    const inQty = Number((inMap.get(p.id) ?? 0).toFixed(3));
    const soldQty = Number((soldMap.get(p.id) ?? 0).toFixed(3));
    const remainingQty = Number(Number(p.stock_qty || 0).toFixed(3));
    const minStock = Number(p.min_stock || 0);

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
      id: p.id,
      name: p.name,
      inQty,
      soldQty,
      remainingQty,
      minStock,
    };
  });

  const grossSales = Number(salesAgg.total_sales.toFixed(2));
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
    cashBalance: getStoreCashBalance(storeId, 'food'),
    totalSales,
    cogs,
    grossProfit,
    totalExpenses,
    netProfit,
    totalPurchases: Number(purchasesAgg.total_purchases.toFixed(2)),
    invoicesCount: salesAgg.invoices_count,
    inventoryCostValue: Number(inventoryAgg.inventory_cost_value.toFixed(2)),
    inventoryRetailValue: Number(inventoryAgg.inventory_retail_value.toFixed(2)),
    activeProducts: inventoryAgg.active_products,
    totalSupplierDebt: Number(debtAgg.total_supplier_debt.toFixed(2)),
    topProducts,
    slowMovingProducts,
    productMovements,
    storeHealth: {
      lowStockCount,
      outOfStockCount,
      unsoldCount,
      addedProductsCount,
      invoicesCount: salesAgg.invoices_count,
    },
    expenses: expensesRows,
  };
}

export function listDailyClosings(storeId: number) {
  return db
    .prepare(
      `SELECT dc.*, u.name as closed_by_name
       FROM daily_closings dc
       LEFT JOIN users u ON u.id = dc.closed_by
       WHERE dc.store_id = ?
       ORDER BY dc.id DESC
       LIMIT 90`
    )
    .all(storeId);
}

export function closeDay(storeId: number, userId: number, notes = '') {
  const today = new Date().toISOString().slice(0, 10);

  const salesAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_amount), 0) as sales_total,
              COALESCE(SUM(total_cost), 0) as cogs_total,
              COALESCE(SUM(gross_profit), 0) as gross_profit,
              COALESCE(SUM(CASE WHEN payment_method = 'نقدي' THEN total_amount ELSE 0 END), 0) as cash_total,
              COUNT(*) as invoices_count
       FROM sales
       WHERE store_id = ? AND status = 'completed' AND date(created_at) = date('now')`
    )
    .get(storeId) as {
    sales_total: number;
    cogs_total: number;
    gross_profit: number;
    cash_total: number;
    invoices_count: number;
  };

  const returnsAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_refund), 0) as returns_total,
              COALESCE(SUM(unit_cost * restocked_qty), 0) as restocked_cost,
              COALESCE(SUM(CASE WHEN refund_method = 'نقدي' THEN total_refund ELSE 0 END), 0) as cash_returns
       FROM sales_returns
       WHERE store_id = ? AND date(created_at) = date('now')`
    )
    .get(storeId) as {
    returns_total: number;
    restocked_cost: number;
    cash_returns: number;
  };

  const purchasesAgg = db
    .prepare(
      `SELECT COALESCE(SUM(total_amount), 0) as purchases_total
       FROM purchases
       WHERE store_id = ? AND date(created_at) = date('now')`
    )
    .get(storeId) as { purchases_total: number };

  const expensesAgg = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) as expenses_total
       FROM expenses
       WHERE store_id = ? AND date(expense_date) = date('now')`
    )
    .get(storeId) as { expenses_total: number };

  const netSalesTotal = Number(Math.max(0, salesAgg.sales_total - returnsAgg.returns_total).toFixed(2));
  const netCogsTotal = Number(Math.max(0, salesAgg.cogs_total - returnsAgg.restocked_cost).toFixed(2));
  const netGrossProfit = Number((netSalesTotal - netCogsTotal).toFixed(2));
  const netCashTotal = Number((salesAgg.cash_total - returnsAgg.cash_returns).toFixed(2));
  const netProfit = Number((netGrossProfit - expensesAgg.expenses_total).toFixed(2));

  const info = db
    .prepare(
      `INSERT INTO daily_closings (store_id, closing_date, sales_total, cogs_total, gross_profit, purchases_total, expenses_total, net_profit, cash_total, invoices_count, notes, closed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      storeId,
      today,
      netSalesTotal,
      netCogsTotal,
      netGrossProfit,
      Number(purchasesAgg.purchases_total.toFixed(2)),
      Number(expensesAgg.expenses_total.toFixed(2)),
      netProfit,
      netCashTotal,
      salesAgg.invoices_count,
      notes.trim(),
      userId
    );

  logAudit(storeId, userId, 'DAILY_CLOSE', 'daily_closing', String(info.lastInsertRowid), {
    closingDate: today,
    netProfit,
  });

  return db.prepare(`SELECT * FROM daily_closings WHERE id = ?`).get(info.lastInsertRowid);
}

// ==================== BACKUP & RESTORE (TENANT-SCOPED) ====================

export function exportStoreBackup(storeId: number) {
  return {
    version: '2.0.0',
    exportedAt: new Date().toISOString(),
    storeId,
    settings: db.prepare(`SELECT * FROM store_settings WHERE store_id = ?`).get(storeId),
    notificationSettings: db.prepare(`SELECT * FROM notification_settings WHERE store_id = ?`).get(storeId),
    suppliers: db.prepare(`SELECT * FROM suppliers WHERE store_id = ?`).all(storeId),
    products: db.prepare(`SELECT * FROM products WHERE store_id = ?`).all(storeId),
    productBarcodes: db.prepare(`SELECT * FROM product_barcodes WHERE store_id = ?`).all(storeId),
    purchases: db.prepare(`SELECT * FROM purchases WHERE store_id = ?`).all(storeId),
    purchaseItems: db
      .prepare(`SELECT pi.* FROM purchase_items pi JOIN purchases p ON p.id = pi.purchase_id WHERE p.store_id = ?`)
      .all(storeId),
    supplierPayments: db.prepare(`SELECT * FROM supplier_payments WHERE store_id = ?`).all(storeId),
    sales: db.prepare(`SELECT * FROM sales WHERE store_id = ?`).all(storeId),
    saleItems: db
      .prepare(`SELECT si.* FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.store_id = ?`)
      .all(storeId),
    saleCancellations: db.prepare(`SELECT * FROM sale_cancellations WHERE store_id = ?`).all(storeId),
    expenses: db.prepare(`SELECT * FROM expenses WHERE store_id = ?`).all(storeId),
    inventoryMovements: db.prepare(`SELECT * FROM inventory_movements WHERE store_id = ?`).all(storeId),
    dailyClosings: db.prepare(`SELECT * FROM daily_closings WHERE store_id = ?`).all(storeId),
    heldInvoices: db.prepare(`SELECT * FROM held_invoices WHERE store_id = ?`).all(storeId),
    restaurantOrders: db.prepare(`SELECT * FROM restaurant_orders WHERE store_id = ?`).all(storeId),
    restaurantOrderItems: db
      .prepare(
        `SELECT roi.* FROM restaurant_order_items roi
         JOIN restaurant_orders ro ON ro.id = roi.order_id
         WHERE ro.store_id = ?`
      )
      .all(storeId),
  };
}

export function restoreStoreBackup(storeId: number, userId: number, backup: Record<string, unknown>) {
  if (!backup || !Array.isArray(backup.products) || !Array.isArray(backup.sales)) {
    throw new Error('ملف النسخة الاحتياطية غير صالح أو تالف.');
  }

  return withTransaction(() => {
    const validStoreUser = (candidateId: unknown): number | null => {
      const idNum = Number(candidateId);
      if (!Number.isFinite(idNum) || idNum <= 0) return null;
      const found = db.prepare(`SELECT id FROM users WHERE id = ? AND store_id = ?`).get(idNum, storeId);
      return found ? idNum : null;
    };

    db.prepare(`DELETE FROM restaurant_orders WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM sale_cancellations WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM sales WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM purchases WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM supplier_payments WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM inventory_movements WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM stocktakes WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM held_invoices WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM expenses WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM product_barcodes WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM products WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM suppliers WHERE store_id = ?`).run(storeId);
    db.prepare(`DELETE FROM daily_closings WHERE store_id = ?`).run(storeId);

    const supIdMap = new Map<number, number>();
    const prodIdMap = new Map<number, number>();

    const insSup = db.prepare(
      `INSERT INTO suppliers (store_id, name, phone, address, notes, total_debt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of (backup.suppliers as Array<Record<string, unknown>>) || []) {
      const info = insSup.run(
        storeId,
        String(s.name || ''),
        String(s.phone || ''),
        String(s.address || ''),
        String(s.notes || ''),
        Number(s.total_debt || 0),
        String(s.created_at || new Date().toISOString())
      );
      supIdMap.set(Number(s.id), Number(info.lastInsertRowid));
    }

    const insProd = db.prepare(
      `INSERT INTO products (store_id, name, category, has_barcode, primary_barcode, purchase_price, sale_price, stock_qty, min_stock, expiry_date, supplier_id, image_url, description, sku, color, size, prep_time_minutes, is_active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of backup.products as Array<Record<string, unknown>>) {
      const mappedSup = p.supplier_id ? (supIdMap.get(Number(p.supplier_id)) ?? null) : null;
      const prepVal =
        p.prep_time_minutes !== undefined && p.prep_time_minutes !== null && p.prep_time_minutes !== ''
          ? Number(p.prep_time_minutes)
          : null;
      const info = insProd.run(
        storeId,
        String(p.name || ''),
        String(p.category || 'مواد غذائية'),
        Number(p.has_barcode ?? 1),
        p.primary_barcode ? String(p.primary_barcode) : null,
        Number(p.purchase_price || 0),
        Number(p.sale_price || 0),
        Number(p.stock_qty || 0),
        Number(p.min_stock || 5),
        p.expiry_date ? String(p.expiry_date) : null,
        mappedSup,
        String(p.image_url || ''),
        String(p.description || ''),
        String(p.sku || ''),
        String(p.color || ''),
        String(p.size || ''),
        Number.isFinite(prepVal) && (prepVal as number) > 0 ? Math.round(prepVal as number) : null,
        Number(p.is_active ?? 1),
        String(p.created_at || new Date().toISOString())
      );
      prodIdMap.set(Number(p.id), Number(info.lastInsertRowid));
    }

    const insBc = db.prepare(`INSERT OR IGNORE INTO product_barcodes (store_id, product_id, barcode) VALUES (?, ?, ?)`);
    for (const bc of (backup.productBarcodes as Array<Record<string, unknown>>) || []) {
      const mappedProd = prodIdMap.get(Number(bc.product_id));
      if (mappedProd && bc.barcode) {
        insBc.run(storeId, mappedProd, String(bc.barcode));
      }
    }

    const purchaseIdMap = new Map<number, number>();
    const insPurchase = db.prepare(
      `INSERT INTO purchases (store_id, supplier_id, invoice_number, total_amount, paid_amount, remaining_amount, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const pur of (backup.purchases as Array<Record<string, unknown>>) || []) {
      const mappedSup = pur.supplier_id ? (supIdMap.get(Number(pur.supplier_id)) ?? null) : null;
      const info = insPurchase.run(
        storeId,
        mappedSup,
        String(pur.invoice_number || `PUR-REST-${pur.id}`),
        Number(pur.total_amount || 0),
        Number(pur.paid_amount || 0),
        Number(pur.remaining_amount || 0),
        String(pur.notes || ''),
        userId,
        String(pur.created_at || new Date().toISOString())
      );
      purchaseIdMap.set(Number(pur.id), Number(info.lastInsertRowid));
    }

    const insPurchaseItem = db.prepare(
      `INSERT INTO purchase_items (purchase_id, product_id, product_name, quantity, unit_cost, line_total)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const pi of (backup.purchaseItems as Array<Record<string, unknown>>) || []) {
      const mappedPur = purchaseIdMap.get(Number(pi.purchase_id));
      const mappedProd = prodIdMap.get(Number(pi.product_id));
      if (mappedPur && mappedProd) {
        insPurchaseItem.run(
          mappedPur,
          mappedProd,
          String(pi.product_name || ''),
          Number(pi.quantity || 0),
          Number(pi.unit_cost || 0),
          Number(pi.line_total || 0)
        );
      }
    }

    const insSupPay = db.prepare(
      `INSERT INTO supplier_payments (store_id, supplier_id, amount, payment_method, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const sp of (backup.supplierPayments as Array<Record<string, unknown>>) || []) {
      const mappedSup = supIdMap.get(Number(sp.supplier_id));
      if (mappedSup) {
        insSupPay.run(
          storeId,
          mappedSup,
          Number(sp.amount || 0),
          String(sp.payment_method || 'نقدي'),
          String(sp.notes || ''),
          userId,
          String(sp.created_at || new Date().toISOString())
        );
      }
    }

    const insExp = db.prepare(
      `INSERT INTO expenses (store_id, title, expense_type, amount, expense_date, payment_method, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const e of (backup.expenses as Array<Record<string, unknown>>) || []) {
      insExp.run(
        storeId,
        String(e.title || ''),
        String(e.expense_type || 'تشغيلي'),
        Number(e.amount || 0),
        String(e.expense_date || new Date().toISOString().slice(0, 10)),
        String(e.payment_method || 'نقدي'),
        String(e.notes || ''),
        userId,
        String(e.created_at || new Date().toISOString())
      );
    }

    const saleIdMap = new Map<number, number>();
    const insSale = db.prepare(
      `INSERT INTO sales (store_id, invoice_number, client_tx_id, subtotal_amount, discount_amount, tax_amount, total_amount, total_cost, gross_profit, items_count, payment_method, status, cashier_name, device_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const sa of backup.sales as Array<Record<string, unknown>>) {
      const info = insSale.run(
        storeId,
        String(sa.invoice_number || `REST-${sa.id}`),
        String(sa.client_tx_id || crypto.randomUUID()),
        Number(sa.subtotal_amount ?? sa.total_amount ?? 0),
        Number(sa.discount_amount || 0),
        Number(sa.tax_amount || 0),
        Number(sa.total_amount || 0),
        Number(sa.total_cost || 0),
        Number(sa.gross_profit || 0),
        Number(sa.items_count || 0),
        String(sa.payment_method || 'نقدي'),
        String(sa.status || 'completed'),
        String(sa.cashier_name || ''),
        String(sa.device_id || ''),
        userId,
        String(sa.created_at || new Date().toISOString())
      );
      saleIdMap.set(Number(sa.id), Number(info.lastInsertRowid));
    }

    const insSaleItem = db.prepare(
      `INSERT INTO sale_items (sale_id, product_id, product_name, quantity, unit_price, unit_cost, line_total, line_cost, color, size, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const si of (backup.saleItems as Array<Record<string, unknown>>) || []) {
      const mappedSale = saleIdMap.get(Number(si.sale_id));
      const mappedProd = prodIdMap.get(Number(si.product_id));
      if (mappedSale && mappedProd) {
        insSaleItem.run(
          mappedSale,
          mappedProd,
          String(si.product_name || ''),
          Number(si.quantity || 1),
          Number(si.unit_price || 0),
          Number(si.unit_cost || 0),
          Number(si.line_total || 0),
          Number(si.line_cost || 0),
          String(si.color || ''),
          String(si.size || ''),
          String(si.notes || '')
        );
      }
    }

    const insMov = db.prepare(
      `INSERT INTO inventory_movements (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const mv of (backup.inventoryMovements as Array<Record<string, unknown>>) || []) {
      const mappedProd = prodIdMap.get(Number(mv.product_id));
      if (mappedProd) {
        insMov.run(
          storeId,
          mappedProd,
          String(mv.movement_type || 'manual_adjustment'),
          Number(mv.quantity_delta || 0),
          Number(mv.before_qty || 0),
          Number(mv.after_qty || 0),
          String(mv.reference_id || ''),
          String(mv.notes || ''),
          userId,
          String(mv.created_at || new Date().toISOString())
        );
      }
    }

    let heldRestored = 0;
    const insHeld = db.prepare(
      `INSERT INTO held_invoices (store_id, label, items_json, total_amount, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const hi of (backup.heldInvoices as Array<Record<string, unknown>>) || []) {
      let remappedJson = String(hi.items_json || '[]');
      try {
        const arr = JSON.parse(remappedJson) as Array<Record<string, unknown>>;
        remappedJson = JSON.stringify(
          arr.map((it) => {
            const newProdId = prodIdMap.get(Number(it.productId)) ?? Number(it.productId);
            const snap = it.productSnapshot && typeof it.productSnapshot === 'object'
              ? { ...(it.productSnapshot as Record<string, unknown>), id: newProdId }
              : it.productSnapshot;
            return {
              ...it,
              productId: newProdId,
              ...(snap !== undefined ? { productSnapshot: snap } : {}),
            };
          })
        );
      } catch {
        // keep raw json if unparseable
      }
      insHeld.run(
        storeId,
        String(hi.label || 'فاتورة معلقة'),
        remappedJson,
        Number(hi.total_amount || 0),
        userId,
        String(hi.created_at || new Date().toISOString())
      );
      heldRestored++;
    }

    const orderIdMap = new Map<number, number>();
    const insOrder = db.prepare(
      `INSERT INTO restaurant_orders
       (store_id, order_number, order_date, daily_order_number, sale_id, invoice_number, client_tx_id, table_or_label, status,
        assigned_chef_id, assigned_chef_name, notes, cashier_user_id, cashier_name, total_amount,
        estimated_wait_minutes, estimated_prep_minutes, estimated_delivery_minutes, estimated_ready_at, is_eta_approximate,
        received_at, completed_at, delivered_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const ro of (backup.restaurantOrders as Array<Record<string, unknown>>) || []) {
      const mappedSale = ro.sale_id ? (saleIdMap.get(Number(ro.sale_id)) ?? null) : null;
      const info = insOrder.run(
        storeId,
        String(ro.order_number || `ORD-REST-${ro.id}`),
        String(ro.order_date || ''),
        ro.daily_order_number !== undefined && ro.daily_order_number !== null ? Number(ro.daily_order_number) : null,
        mappedSale,
        String(ro.invoice_number || ''),
        String(ro.client_tx_id || crypto.randomUUID()),
        String(ro.table_or_label || ''),
        String(ro.status || 'new'),
        validStoreUser(ro.assigned_chef_id),
        String(ro.assigned_chef_name || ''),
        String(ro.notes || ''),
        validStoreUser(ro.cashier_user_id) ?? userId,
        String(ro.cashier_name || ''),
        Number(ro.total_amount || 0),
        Number(ro.estimated_wait_minutes || 0),
        Number(ro.estimated_prep_minutes || 0),
        Number(ro.estimated_delivery_minutes || 0),
        ro.estimated_ready_at ? String(ro.estimated_ready_at) : null,
        Number(ro.is_eta_approximate ?? 1),
        ro.received_at ? String(ro.received_at) : null,
        ro.completed_at ? String(ro.completed_at) : null,
        ro.delivered_at ? String(ro.delivered_at) : null,
        String(ro.created_at || new Date().toISOString()),
        String(ro.updated_at || new Date().toISOString())
      );
      orderIdMap.set(Number(ro.id), Number(info.lastInsertRowid));
    }

    const insOrderItem = db.prepare(
      `INSERT INTO restaurant_order_items (order_id, product_id, product_name, quantity, unit_price, notes)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const roi of (backup.restaurantOrderItems as Array<Record<string, unknown>>) || []) {
      const mappedOrder = orderIdMap.get(Number(roi.order_id));
      if (mappedOrder) {
        const mappedProd = prodIdMap.get(Number(roi.product_id)) ?? Number(roi.product_id || 0);
        insOrderItem.run(
          mappedOrder,
          mappedProd,
          String(roi.product_name || ''),
          Number(roi.quantity || 1),
          Number(roi.unit_price || 0),
          String(roi.notes || '')
        );
      }
    }

    const insClosing = db.prepare(
      `INSERT INTO daily_closings (store_id, closing_date, sales_total, cogs_total, gross_profit, purchases_total, expenses_total, net_profit, cash_total, invoices_count, notes, closed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const dc of (backup.dailyClosings as Array<Record<string, unknown>>) || []) {
      insClosing.run(
        storeId,
        String(dc.closing_date || ''),
        Number(dc.sales_total || 0),
        Number(dc.cogs_total || 0),
        Number(dc.gross_profit || 0),
        Number(dc.purchases_total || 0),
        Number(dc.expenses_total || 0),
        Number(dc.net_profit || 0),
        Number(dc.cash_total || 0),
        Number(dc.invoices_count || 0),
        String(dc.notes || ''),
        userId,
        String(dc.created_at || new Date().toISOString())
      );
    }

    let settingsRestored = false;
    const rawSettings = backup.settings as Record<string, unknown> | undefined;
    if (rawSettings && typeof rawSettings === 'object') {
      db.prepare(`INSERT OR IGNORE INTO store_settings (store_id, shop_name) VALUES (?, ?)`).run(
        storeId,
        String(rawSettings.shop_name || 'متجر')
      );
      db.prepare(
        `UPDATE store_settings
         SET shop_name = ?,
             logo_data_url = ?,
             phone = ?,
             address = ?,
             currency = ?,
             printer_name = ?,
             receipt_size = ?,
             auto_print_enabled = ?,
             barcode_prefix = ?,
             auto_barcode_enabled = ?,
             show_manual_products_in_pos = ?,
             auto_backup_enabled = ?,
             backup_interval_hours = ?,
             theme_id = ?,
             theme_primary_color = ?,
             theme_accent_color = ?,
             theme_bg_color = ?,
             theme_surface_color = ?,
             manual_panel_position = ?,
             manual_panel_size = ?,
             cashier_layouts_json = ?,
             cashier_visual_config_json = ?,
             clothing_attributes_mode = ?,
             restaurant_default_chef_id = ?,
             updated_at = datetime('now')
         WHERE store_id = ?`
      ).run(
        String(rawSettings.shop_name || 'متجر'),
        String(rawSettings.logo_data_url || ''),
        String(rawSettings.phone || ''),
        String(rawSettings.address || ''),
        String(rawSettings.currency || 'د.ل'),
        String(rawSettings.printer_name || 'الطابعة الافتراضية'),
        String(rawSettings.receipt_size || '80mm'),
        Number(rawSettings.auto_print_enabled ?? 1),
        String(rawSettings.barcode_prefix || ''),
        Number(rawSettings.auto_barcode_enabled ?? 1),
        Number(rawSettings.show_manual_products_in_pos ?? 1),
        Number(rawSettings.auto_backup_enabled ?? 1),
        Number(rawSettings.backup_interval_hours || 24),
        String(rawSettings.theme_id || 'navy_blue'),
        String(rawSettings.theme_primary_color || '#2563eb'),
        String(rawSettings.theme_accent_color || '#10b981'),
        String(rawSettings.theme_bg_color || '#0b1120'),
        String(rawSettings.theme_surface_color || '#111827'),
        String(rawSettings.manual_panel_position || 'bottom'),
        String(rawSettings.manual_panel_size || 'medium'),
        typeof rawSettings.cashier_layouts_json === 'string' ? rawSettings.cashier_layouts_json : '{}',
        typeof rawSettings.cashier_visual_config_json === 'string'
          ? rawSettings.cashier_visual_config_json
          : '{}',
        String(rawSettings.clothing_attributes_mode || 'both'),
        validStoreUser(rawSettings.restaurant_default_chef_id),
        storeId
      );
      settingsRestored = true;
    }

    const rawNotifSettings = backup.notificationSettings as Record<string, unknown> | undefined;
    if (rawNotifSettings && typeof rawNotifSettings === 'object') {
      db.prepare(`INSERT OR IGNORE INTO notification_settings (store_id) VALUES (?)`).run(storeId);
      db.prepare(
        `UPDATE notification_settings
         SET enable_low_stock = ?,
             enable_out_of_stock = ?,
             enable_expiry_soon = ?,
             enable_expired = ?,
             enable_unsold = ?,
             enable_sale_completed = ?,
             enable_return_completed = ?,
             enable_print_failed = ?,
             enable_backup_failed = ?,
             low_stock_threshold_override = ?,
             expiry_warning_days = ?,
             unsold_days_threshold = ?,
             updated_at = datetime('now')
         WHERE store_id = ?`
      ).run(
        Number(rawNotifSettings.enable_low_stock ?? 1),
        Number(rawNotifSettings.enable_out_of_stock ?? 1),
        Number(rawNotifSettings.enable_expiry_soon ?? 1),
        Number(rawNotifSettings.enable_expired ?? 1),
        Number(rawNotifSettings.enable_unsold ?? 1),
        Number(rawNotifSettings.enable_sale_completed ?? 0),
        Number(rawNotifSettings.enable_return_completed ?? 1),
        Number(rawNotifSettings.enable_print_failed ?? 1),
        Number(rawNotifSettings.enable_backup_failed ?? 1),
        Number(rawNotifSettings.low_stock_threshold_override || 0),
        Number(rawNotifSettings.expiry_warning_days || 60),
        Number(rawNotifSettings.unsold_days_threshold || 30),
        storeId
      );
    }

    logAudit(storeId, userId, 'RESTORE_BACKUP', 'store', String(storeId), {
      productsRestored: prodIdMap.size,
      salesRestored: saleIdMap.size,
      heldRestored,
      restaurantOrdersRestored: orderIdMap.size,
      settingsRestored,
    });
    return {
      productsRestored: prodIdMap.size,
      salesRestored: saleIdMap.size,
      heldRestored,
      restaurantOrdersRestored: orderIdMap.size,
      settingsRestored,
    };
  });
}
