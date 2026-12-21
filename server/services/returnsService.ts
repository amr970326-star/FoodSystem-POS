import crypto from 'node:crypto';
import { db, withTransaction } from '../db.ts';
import { logAudit } from './foodBusinessService.ts';
import { emitStoreNotification } from './notificationService.ts';

/**
 * Computes real available physical cash in the store's drawer (excluding electronic/bank-card sales & returns).
 */
export function getStoreCashBalance(storeId: number, systemType: 'food' | 'pharmacy'): number {
  if (systemType === 'food') {
    const cashSales = (
      db
        .prepare(
          `SELECT COALESCE(SUM(total_amount), 0) as v
           FROM sales
           WHERE store_id = ? AND status = 'completed' AND payment_method = 'نقدي'`
        )
        .get(storeId) as { v: number }
    ).v;

    const cashReturns = (
      db
        .prepare(
          `SELECT COALESCE(SUM(total_refund), 0) as v
           FROM sales_returns
           WHERE store_id = ? AND refund_method = 'نقدي'`
        )
        .get(storeId) as { v: number }
    ).v;

    const cashPurchases = (
      db
        .prepare(`SELECT COALESCE(SUM(paid_amount), 0) as v FROM purchases WHERE store_id = ?`)
        .get(storeId) as { v: number }
    ).v;

    const cashExpenses = (
      db
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as v
           FROM expenses
           WHERE store_id = ? AND payment_method = 'نقدي'`
        )
        .get(storeId) as { v: number }
    ).v;

    const cashSupPayments = (
      db
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as v
           FROM supplier_payments
           WHERE store_id = ? AND payment_method = 'نقدي'`
        )
        .get(storeId) as { v: number }
    ).v;

    const manualAdj = (
      db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) as v
           FROM cash_movements
           WHERE store_id = ? AND system_type = 'food' AND movement_type IN ('manual_cash_in', 'manual_cash_out')`
        )
        .get(storeId) as { v: number }
    ).v;

    return Number((cashSales - cashReturns - cashPurchases - cashExpenses - cashSupPayments + manualAdj).toFixed(2));
  }

  // Pharmacy
  const cashSales = (
    db
      .prepare(
        `SELECT COALESCE(SUM(total_amount), 0) as v
         FROM pharmacy_sales
         WHERE store_id = ? AND status = 'completed' AND payment_method = 'نقدي'`
      )
      .get(storeId) as { v: number }
  ).v;

  const cashReturns = (
    db
      .prepare(
        `SELECT COALESCE(SUM(total_refund), 0) as v
         FROM pharmacy_returns
         WHERE store_id = ? AND refund_method = 'نقدي'`
      )
      .get(storeId) as { v: number }
  ).v;

  const cashPurchases = (
    db
      .prepare(`SELECT COALESCE(SUM(paid_amount), 0) as v FROM pharmacy_purchases WHERE store_id = ?`)
      .get(storeId) as { v: number }
  ).v;

  const cashExpenses = (
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as v
         FROM expenses
         WHERE store_id = ? AND payment_method = 'نقدي'`
      )
      .get(storeId) as { v: number }
  ).v;

  const cashSupPayments = (
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as v
         FROM supplier_payments
         WHERE store_id = ? AND payment_method = 'نقدي'`
      )
      .get(storeId) as { v: number }
  ).v;

  const manualAdj = (
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) as v
         FROM cash_movements
         WHERE store_id = ? AND system_type = 'pharmacy' AND movement_type IN ('manual_cash_in', 'manual_cash_out')`
      )
      .get(storeId) as { v: number }
  ).v;

  return Number((cashSales - cashReturns - cashPurchases - cashExpenses - cashSupPayments + manualAdj).toFixed(2));
}

export function processFoodReturn(
  storeId: number,
  userId: number,
  input: {
    itemId: number;
    quantity: number;
    saleId?: number;
    invoiceNumber?: string;
    itemCondition?: 'valid' | 'damaged';
    notes?: string;
    clientTxId?: string;
  }
) {
  const qtyRequested = Number(input.quantity);
  if (!Number.isFinite(qtyRequested) || qtyRequested <= 0) {
    throw new Error('كمية الإرجاع يجب أن تكون أكبر من صفر.');
  }
  const itemCondition = input.itemCondition === 'damaged' ? 'damaged' : 'valid';
  const clientTxId = input.clientTxId?.trim() || crypto.randomUUID();

  return withTransaction(() => {
    const duplicate = db
      .prepare(`SELECT * FROM sales_returns WHERE store_id = ? AND client_tx_id = ?`)
      .get(storeId, clientTxId) as Record<string, unknown> | undefined;
    if (duplicate) {
      return { returnRecord: duplicate, duplicate: true };
    }

    const userRow = db.prepare(`SELECT name FROM users WHERE id = ?`).get(userId) as { name?: string } | undefined;
    const cashierName = userRow?.name || '';

    const conditions = [`s.store_id = ?`, `s.status = 'completed'`, `si.product_id = ?`];
    const params: Array<string | number> = [storeId, input.itemId];
    if (input.saleId) {
      conditions.push(`s.id = ?`);
      params.push(Number(input.saleId));
    }
    if (input.invoiceNumber?.trim()) {
      conditions.push(`s.invoice_number = ?`);
      params.push(input.invoiceNumber.trim());
    }

    const saleLines = db
      .prepare(
        `SELECT s.id as sale_id, s.invoice_number, s.payment_method, s.created_at,
                si.product_id, si.product_name, si.quantity as sold_qty, si.unit_price, si.unit_cost
         FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY s.id DESC`
      )
      .all(...params) as Array<{
      sale_id: number;
      invoice_number: string;
      payment_method: string;
      product_id: number;
      product_name: string;
      sold_qty: number;
      unit_price: number;
      unit_cost: number;
    }>;

    if (saleLines.length === 0) {
      throw new Error('لم يتم العثور على هذا المنتج في أي فاتورة بيع مكتملة لهذا المحل.');
    }

    let remainingToReturn = qtyRequested;
    const allocations: Array<{
      saleId: number;
      invoiceNumber: string;
      originalPaymentMethod: string;
      productName: string;
      qty: number;
      unitPrice: number;
      unitCost: number;
      refundAmount: number;
    }> = [];

    for (const line of saleLines) {
      if (remainingToReturn <= 0) break;
      const alreadyReturned = (
        db
          .prepare(
            `SELECT COALESCE(SUM(quantity), 0) as q
             FROM sales_returns
             WHERE store_id = ? AND sale_id = ? AND item_id = ?`
          )
          .get(storeId, line.sale_id, line.product_id) as { q: number }
      ).q;

      const returnable = Number((line.sold_qty - alreadyReturned).toFixed(3));
      if (returnable <= 0) continue;

      const take = Number(Math.min(returnable, remainingToReturn).toFixed(3));
      allocations.push({
        saleId: line.sale_id,
        invoiceNumber: line.invoice_number,
        originalPaymentMethod: line.payment_method || 'نقدي',
        productName: line.product_name,
        qty: take,
        unitPrice: line.unit_price,
        unitCost: line.unit_cost,
        refundAmount: Number((line.unit_price * take).toFixed(2)),
      });
      remainingToReturn = Number((remainingToReturn - take).toFixed(3));
    }

    if (allocations.length === 0 || remainingToReturn > 0.0001) {
      throw new Error('الكمية المطلوب إرجاعها تتجاوز الكمية القابلة للإرجاع أو تم إرجاع هذا الصنف مسبقاً.');
    }

    const totalRefund = Number(allocations.reduce((s, a) => s + a.refundAmount, 0).toFixed(2));
    const availableCash = getStoreCashBalance(storeId, 'food');
    if (availableCash < totalRefund) {
      throw new Error(
        `رصيد الصندوق النقدي المتاح (${availableCash.toFixed(2)}) لا يكفي لصرف قيمة المرتجع نقداً (${totalRefund.toFixed(2)}).`
      );
    }

    const baseSeq = (
      db.prepare(`SELECT COUNT(*) as c FROM sales_returns WHERE store_id = ?`).get(storeId) as { c: number }
    ).c;

    const createdRows: Array<Record<string, unknown>> = [];

    for (let i = 0; i < allocations.length; i++) {
      const alloc = allocations[i];
      const returnNumber = `RET-${String(storeId).padStart(2, '0')}-${String(baseSeq + i + 1).padStart(6, '0')}`;
      const restockedQty = itemCondition === 'valid' ? alloc.qty : 0;
      const damagedQty = itemCondition === 'damaged' ? alloc.qty : 0;

      const info = db
        .prepare(
          `INSERT INTO sales_returns
           (store_id, return_number, sale_id, invoice_number, client_tx_id, item_id, item_name, quantity,
            unit_price, unit_cost, total_refund, original_payment_method, refund_method, item_condition,
            restocked_qty, damaged_qty, notes, created_by, cashier_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'نقدي', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          storeId,
          returnNumber,
          alloc.saleId,
          alloc.invoiceNumber,
          i === 0 ? clientTxId : `${clientTxId}-${i}`,
          input.itemId,
          alloc.productName,
          alloc.qty,
          alloc.unitPrice,
          alloc.unitCost,
          alloc.refundAmount,
          alloc.originalPaymentMethod,
          itemCondition,
          restockedQty,
          damagedQty,
          input.notes?.trim() || 'مرتجع سريع من شاشة الكاشير',
          userId,
          cashierName
        );

      // Update inventory ONLY if item is sellable/undamaged
      const prod = db
        .prepare(`SELECT stock_qty FROM products WHERE id = ? AND store_id = ?`)
        .get(input.itemId, storeId) as { stock_qty: number } | undefined;

      if (prod && restockedQty > 0) {
        const afterQty = Number((prod.stock_qty + restockedQty).toFixed(3));
        db.prepare(`UPDATE products SET stock_qty = ?, updated_at = datetime('now') WHERE id = ? AND store_id = ?`).run(
          afterQty,
          input.itemId,
          storeId
        );
        db.prepare(
          `INSERT INTO inventory_movements
           (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, 'return', ?, ?, ?, ?, ?, ?)`
        ).run(
          storeId,
          input.itemId,
          restockedQty,
          prod.stock_qty,
          afterQty,
          returnNumber,
          `مرتجع سليم من فاتورة ${alloc.invoiceNumber}`,
          userId
        );
      } else if (prod && damagedQty > 0) {
        db.prepare(
          `INSERT INTO inventory_movements
           (store_id, product_id, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, 'damaged_return', 0, ?, ?, ?, ?, ?)`
        ).run(
          storeId,
          input.itemId,
          prod.stock_qty,
          prod.stock_qty,
          returnNumber,
          `مرتجع تالف (${damagedQty}) من فاتورة ${alloc.invoiceNumber} — لم يُعد للمخزون القابل للبيع`,
          userId
        );
      }

      db.prepare(
        `INSERT INTO cash_movements
         (store_id, system_type, movement_type, amount, direction, reference_id, notes, created_by)
         VALUES (?, 'food', 'return_cash_out', ?, 'out', ?, ?, ?)`
      ).run(
        storeId,
        alloc.refundAmount,
        returnNumber,
        `استرجاع نقدي عن فاتورة ${alloc.invoiceNumber} (أصل الدفع: ${alloc.originalPaymentMethod})`,
        userId
      );

      logAudit(storeId, userId, 'FOOD_RETURN', 'sales_return', returnNumber, {
        invoiceNumber: alloc.invoiceNumber,
        itemId: input.itemId,
        qty: alloc.qty,
        refundAmount: alloc.refundAmount,
        refundMethod: 'نقدي',
        originalPaymentMethod: alloc.originalPaymentMethod,
        itemCondition,
      });

      createdRows.push(db.prepare(`SELECT * FROM sales_returns WHERE id = ?`).get(info.lastInsertRowid) as Record<string, unknown>);
    }

    emitStoreNotification(storeId, 'food', {
      eventKey: `food:return:${createdRows[0].return_number}`,
      category: 'return_completed',
      title: `عملية إرجاع (${createdRows[0].return_number})`,
      message: `تم إرجاع ${qtyRequested} من (${allocations[0].productName}) بقيمة ${totalRefund.toFixed(2)} نقداً.`,
      severity: 'info',
      entityType: 'sales_return',
      entityId: String(createdRows[0].id),
      targetTab: 'returns',
    });

    return {
      returnRecord: createdRows[0],
      records: createdRows,
      totalRefund,
      refundMethod: 'نقدي',
      cashBalanceAfter: getStoreCashBalance(storeId, 'food'),
      duplicate: false,
    };
  });
}

export function processPharmacyReturn(
  storeId: number,
  userId: number,
  input: {
    itemId: number;
    quantity: number;
    saleId?: number;
    invoiceNumber?: string;
    itemCondition?: 'valid' | 'damaged';
    notes?: string;
    clientTxId?: string;
  }
) {
  const qtyRequested = Number(input.quantity);
  if (!Number.isFinite(qtyRequested) || qtyRequested <= 0) {
    throw new Error('كمية الإرجاع يجب أن تكون أكبر من صفر.');
  }
  const itemCondition = input.itemCondition === 'damaged' ? 'damaged' : 'valid';
  const clientTxId = input.clientTxId?.trim() || crypto.randomUUID();
  const todayIso = new Date().toISOString().slice(0, 10);

  return withTransaction(() => {
    const duplicate = db
      .prepare(`SELECT * FROM pharmacy_returns WHERE store_id = ? AND client_tx_id = ?`)
      .get(storeId, clientTxId) as Record<string, unknown> | undefined;
    if (duplicate) {
      return { returnRecord: duplicate, duplicate: true };
    }

    const userRow = db.prepare(`SELECT name FROM users WHERE id = ?`).get(userId) as { name?: string } | undefined;
    const cashierName = userRow?.name || '';

    const conditions = [`s.store_id = ?`, `s.status = 'completed'`, `si.drug_id = ?`];
    const params: Array<string | number> = [storeId, input.itemId];
    if (input.saleId) {
      conditions.push(`s.id = ?`);
      params.push(Number(input.saleId));
    }
    if (input.invoiceNumber?.trim()) {
      conditions.push(`s.invoice_number = ?`);
      params.push(input.invoiceNumber.trim());
    }

    const saleItemLines = db
      .prepare(
        `SELECT s.id as sale_id, s.invoice_number, s.payment_method,
                si.id as sale_item_id, si.drug_id, si.drug_name, si.quantity as sold_qty, si.unit_price, si.unit_cost
         FROM pharmacy_sale_items si
         JOIN pharmacy_sales s ON s.id = si.sale_id
         WHERE ${conditions.join(' AND ')}
         ORDER BY s.id DESC`
      )
      .all(...params) as Array<{
      sale_id: number;
      invoice_number: string;
      payment_method: string;
      sale_item_id: number;
      drug_id: number;
      drug_name: string;
      sold_qty: number;
      unit_price: number;
      unit_cost: number;
    }>;

    if (saleItemLines.length === 0) {
      throw new Error('لم يتم العثور على هذا الدواء في أي فاتورة بيع مكتملة لهذه الصيدلية.');
    }

    let remainingToReturn = qtyRequested;
    const allocations: Array<{
      saleId: number;
      invoiceNumber: string;
      originalPaymentMethod: string;
      drugName: string;
      batchId: number | null;
      batchNumber: string;
      expiryDate: string;
      qty: number;
      unitPrice: number;
      unitCost: number;
      refundAmount: number;
    }> = [];

    for (const line of saleItemLines) {
      if (remainingToReturn <= 0) break;

      const batchAllocs = db
        .prepare(`SELECT * FROM pharmacy_sale_item_batches WHERE sale_item_id = ? ORDER BY id DESC`)
        .all(line.sale_item_id) as Array<{
        batch_id: number;
        batch_number: string;
        expiry_date: string;
        quantity: number;
        unit_cost: number;
      }>;

      if (batchAllocs.length > 0) {
        for (const ba of batchAllocs) {
          if (remainingToReturn <= 0) break;
          const returnedForBatch = (
            db
              .prepare(
                `SELECT COALESCE(SUM(quantity), 0) as q
                 FROM pharmacy_returns
                 WHERE store_id = ? AND sale_id = ? AND item_id = ? AND batch_number = ?`
              )
              .get(storeId, line.sale_id, line.drug_id, ba.batch_number) as { q: number }
          ).q;

          const returnable = Number((ba.quantity - returnedForBatch).toFixed(3));
          if (returnable <= 0) continue;

          const take = Number(Math.min(returnable, remainingToReturn).toFixed(3));
          allocations.push({
            saleId: line.sale_id,
            invoiceNumber: line.invoice_number,
            originalPaymentMethod: line.payment_method || 'نقدي',
            drugName: line.drug_name,
            batchId: ba.batch_id,
            batchNumber: ba.batch_number,
            expiryDate: ba.expiry_date,
            qty: take,
            unitPrice: line.unit_price,
            unitCost: ba.unit_cost || line.unit_cost,
            refundAmount: Number((line.unit_price * take).toFixed(2)),
          });
          remainingToReturn = Number((remainingToReturn - take).toFixed(3));
        }
      } else {
        const returnedTotal = (
          db
            .prepare(
              `SELECT COALESCE(SUM(quantity), 0) as q
               FROM pharmacy_returns
               WHERE store_id = ? AND sale_id = ? AND item_id = ?`
            )
            .get(storeId, line.sale_id, line.drug_id) as { q: number }
        ).q;
        const returnable = Number((line.sold_qty - returnedTotal).toFixed(3));
        if (returnable > 0) {
          const take = Number(Math.min(returnable, remainingToReturn).toFixed(3));
          allocations.push({
            saleId: line.sale_id,
            invoiceNumber: line.invoice_number,
            originalPaymentMethod: line.payment_method || 'نقدي',
            drugName: line.drug_name,
            batchId: null,
            batchNumber: '',
            expiryDate: '',
            qty: take,
            unitPrice: line.unit_price,
            unitCost: line.unit_cost,
            refundAmount: Number((line.unit_price * take).toFixed(2)),
          });
          remainingToReturn = Number((remainingToReturn - take).toFixed(3));
        }
      }
    }

    if (allocations.length === 0 || remainingToReturn > 0.0001) {
      throw new Error('الكمية المطلوب إرجاعها تتجاوز الكمية القابلة للإرجاع أو تم إرجاع هذا الدواء مسبقاً.');
    }

    const totalRefund = Number(allocations.reduce((s, a) => s + a.refundAmount, 0).toFixed(2));
    const availableCash = getStoreCashBalance(storeId, 'pharmacy');
    if (availableCash < totalRefund) {
      throw new Error(
        `رصيد الصندوق النقدي في الصيدلية (${availableCash.toFixed(2)}) لا يكفي لصرف قيمة المرتجع نقداً (${totalRefund.toFixed(2)}).`
      );
    }

    const baseSeq = (
      db.prepare(`SELECT COUNT(*) as c FROM pharmacy_returns WHERE store_id = ?`).get(storeId) as { c: number }
    ).c;

    const createdRows: Array<Record<string, unknown>> = [];

    for (let i = 0; i < allocations.length; i++) {
      const alloc = allocations[i];
      const returnNumber = `PHR-${String(storeId).padStart(2, '0')}-${String(baseSeq + i + 1).padStart(6, '0')}`;
      const isBatchExpired = Boolean(alloc.expiryDate && alloc.expiryDate.slice(0, 10) < todayIso);
      const effectiveCondition = itemCondition === 'damaged' || isBatchExpired ? 'damaged' : 'valid';
      const restockedQty = effectiveCondition === 'valid' ? alloc.qty : 0;
      const damagedQty = effectiveCondition === 'damaged' ? alloc.qty : 0;

      const info = db
        .prepare(
          `INSERT INTO pharmacy_returns
           (store_id, return_number, sale_id, invoice_number, client_tx_id, item_id, item_name, quantity,
            unit_price, unit_cost, total_refund, original_payment_method, refund_method, item_condition,
            batch_number, expiry_date, restocked_qty, damaged_qty, notes, created_by, cashier_name)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'نقدي', ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          storeId,
          returnNumber,
          alloc.saleId,
          alloc.invoiceNumber,
          i === 0 ? clientTxId : `${clientTxId}-${i}`,
          input.itemId,
          alloc.drugName,
          alloc.qty,
          alloc.unitPrice,
          alloc.unitCost,
          alloc.refundAmount,
          alloc.originalPaymentMethod,
          effectiveCondition,
          alloc.batchNumber,
          alloc.expiryDate,
          restockedQty,
          damagedQty,
          isBatchExpired
            ? `${input.notes?.trim() || 'مرتجع'} (تشغيلة منتهية الصلاحية — لم تُعد للمخزون الصالح)`
            : input.notes?.trim() || 'مرتجع سريع من كاشير الصيدلية',
          userId,
          cashierName
        );

      const batchRow = alloc.batchId
        ? (db
            .prepare(`SELECT id, quantity FROM pharmacy_batches WHERE id = ? AND store_id = ?`)
            .get(alloc.batchId, storeId) as { id: number; quantity: number } | undefined)
        : undefined;

      if (restockedQty > 0 && batchRow) {
        const afterQty = Number((batchRow.quantity + restockedQty).toFixed(3));
        db.prepare(`UPDATE pharmacy_batches SET quantity = ?, updated_at = datetime('now') WHERE id = ?`).run(
          afterQty,
          batchRow.id
        );
        db.prepare(
          `INSERT INTO pharmacy_movements
           (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, ?, ?, ?, 'return', ?, ?, ?, ?, ?, ?)`
        ).run(
          storeId,
          input.itemId,
          batchRow.id,
          alloc.batchNumber,
          alloc.expiryDate,
          restockedQty,
          batchRow.quantity,
          afterQty,
          returnNumber,
          `مرتجع دواء سليم من فاتورة ${alloc.invoiceNumber} (تشغيلة ${alloc.batchNumber})`,
          userId
        );
      } else {
        const beforeQty = batchRow?.quantity ?? 0;
        db.prepare(
          `INSERT INTO pharmacy_movements
           (store_id, drug_id, batch_id, batch_number, expiry_date, movement_type, quantity_delta, before_qty, after_qty, reference_id, notes, created_by)
           VALUES (?, ?, ?, ?, ?, 'damaged_return', 0, ?, ?, ?, ?, ?)`
        ).run(
          storeId,
          input.itemId,
          batchRow?.id ?? null,
          alloc.batchNumber,
          alloc.expiryDate,
          beforeQty,
          beforeQty,
          returnNumber,
          `مرتجع (${damagedQty}) ${isBatchExpired ? 'منتهي الصلاحية' : 'تالف'} من فاتورة ${alloc.invoiceNumber} — لم يُضف للرصيد الصالح`,
          userId
        );
      }

      db.prepare(
        `INSERT INTO cash_movements
         (store_id, system_type, movement_type, amount, direction, reference_id, notes, created_by)
         VALUES (?, 'pharmacy', 'return_cash_out', ?, 'out', ?, ?, ?)`
      ).run(
        storeId,
        alloc.refundAmount,
        returnNumber,
        `استرجاع نقدي عن فاتورة ${alloc.invoiceNumber} (أصل الدفع: ${alloc.originalPaymentMethod})`,
        userId
      );

      logAudit(storeId, userId, 'PHARMA_RETURN', 'pharmacy_return', returnNumber, {
        invoiceNumber: alloc.invoiceNumber,
        drugId: input.itemId,
        batchNumber: alloc.batchNumber,
        qty: alloc.qty,
        refundAmount: alloc.refundAmount,
        refundMethod: 'نقدي',
        originalPaymentMethod: alloc.originalPaymentMethod,
        effectiveCondition,
      });

      createdRows.push(db.prepare(`SELECT * FROM pharmacy_returns WHERE id = ?`).get(info.lastInsertRowid) as Record<string, unknown>);
    }

    emitStoreNotification(storeId, 'pharmacy', {
      eventKey: `pharma:return:${createdRows[0].return_number}`,
      category: 'return_completed',
      title: `مرتجع صيدلية (${createdRows[0].return_number})`,
      message: `تم إرجاع ${qtyRequested} من (${allocations[0].drugName}) بقيمة ${totalRefund.toFixed(2)} نقداً.`,
      severity: 'info',
      entityType: 'pharmacy_return',
      entityId: String(createdRows[0].id),
      targetTab: 'returns',
    });

    return {
      returnRecord: createdRows[0],
      records: createdRows,
      totalRefund,
      refundMethod: 'نقدي',
      cashBalanceAfter: getStoreCashBalance(storeId, 'pharmacy'),
      duplicate: false,
    };
  });
}

export function listFoodReturns(storeId: number, search = '', dateFilter = '') {
  const conditions = [`r.store_id = ?`];
  const params: Array<string | number> = [storeId];
  if (search.trim()) {
    conditions.push(`(r.return_number LIKE ? OR r.invoice_number LIKE ? OR r.item_name LIKE ?)`);
    const like = `%${search.trim()}%`;
    params.push(like, like, like);
  }
  if (dateFilter.trim()) {
    conditions.push(`date(r.created_at) = date(?)`);
    params.push(dateFilter.trim());
  }
  return db
    .prepare(
      `SELECT r.*
       FROM sales_returns r
       WHERE ${conditions.join(' AND ')}
       ORDER BY r.id DESC
       LIMIT 300`
    )
    .all(...params);
}

export function listPharmacyReturns(storeId: number, search = '', dateFilter = '') {
  const conditions = [`r.store_id = ?`];
  const params: Array<string | number> = [storeId];
  if (search.trim()) {
    conditions.push(`(r.return_number LIKE ? OR r.invoice_number LIKE ? OR r.item_name LIKE ? OR r.batch_number LIKE ?)`);
    const like = `%${search.trim()}%`;
    params.push(like, like, like, like);
  }
  if (dateFilter.trim()) {
    conditions.push(`date(r.created_at) = date(?)`);
    params.push(dateFilter.trim());
  }
  return db
    .prepare(
      `SELECT r.*
       FROM pharmacy_returns r
       WHERE ${conditions.join(' AND ')}
       ORDER BY r.id DESC
       LIMIT 300`
    )
    .all(...params);
}
