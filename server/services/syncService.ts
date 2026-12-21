import { db } from '../db.ts';
import { createSale } from './foodBusinessService.ts';

export interface OfflineSyncOperation {
  clientTxId: string;
  type: 'sale';
  payload: {
    items: Array<{ productId: number; quantity: number }>;
    paymentMethod: string;
    createdAt?: string;
  };
}

export function processSyncBatch(storeId: number, userId: number, operations: OfflineSyncOperation[]) {
  const results: Array<{ clientTxId: string; status: 'synced' | 'duplicate' | 'error'; invoiceNumber?: string; message?: string }> = [];

  for (const op of operations) {
    if (!op.clientTxId) continue;
    const alreadySynced = db
      .prepare(`SELECT id FROM sync_logs WHERE store_id = ? AND client_tx_id = ?`)
      .get(storeId, op.clientTxId);

    if (alreadySynced) {
      results.push({ clientTxId: op.clientTxId, status: 'duplicate' });
      continue;
    }

    try {
      if (op.type === 'sale') {
        const sale = createSale(storeId, userId, {
          clientTxId: op.clientTxId,
          items: op.payload.items,
          paymentMethod: op.payload.paymentMethod || 'نقدي',
          createdAt: op.payload.createdAt,
        });
        db.prepare(
          `INSERT OR IGNORE INTO sync_logs (store_id, client_tx_id, operation_type, status, payload_json)
           VALUES (?, ?, ?, 'synced', ?)`
        ).run(storeId, op.clientTxId, op.type, JSON.stringify({ saleId: sale.id, invoiceNumber: sale.invoice_number }));

        results.push({
          clientTxId: op.clientTxId,
          status: sale.duplicate ? 'duplicate' : 'synced',
          invoiceNumber: sale.invoice_number,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'فشل مزامنة العملية';
      db.prepare(
        `INSERT OR IGNORE INTO sync_logs (store_id, client_tx_id, operation_type, status, payload_json)
         VALUES (?, ?, ?, 'error', ?)`
      ).run(storeId, op.clientTxId, op.type, JSON.stringify({ message }));
      results.push({ clientTxId: op.clientTxId, status: 'error', message });
    }
  }

  return results;
}
