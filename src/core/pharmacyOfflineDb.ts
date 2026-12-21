import type { HeldInvoice, PharmacyDrug, Sale, StoreSettings } from './types';

const DB_NAME = 'PharmacySystemOfflineDB';
const DB_VERSION = 1;

export interface PendingPharmacySyncSale {
  clientTxId: string;
  storeId: number;
  offlineInvoiceNumber: string;
  items: Array<{
    drugId: number;
    drugName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  totalAmount: number;
  paymentMethod: string;
  createdAt: string;
}

function openOfflineDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pharma_cache')) {
        db.createObjectStore('pharma_cache', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('pharma_sync_queue')) {
        db.createObjectStore('pharma_sync_queue', { keyPath: 'clientTxId' });
      }
      if (!db.objectStoreNames.contains('pharma_offline_held')) {
        db.createObjectStore('pharma_offline_held', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putCache(key: string, value: unknown): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pharma_cache', 'readwrite');
    tx.objectStore('pharma_cache').put({ key, value, updatedAt: new Date().toISOString() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getCache<T>(key: string): Promise<T | null> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pharma_cache', 'readonly');
    const req = tx.objectStore('pharma_cache').get(key);
    req.onsuccess = () => resolve((req.result?.value as T) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function cachePharmacyDrugs(storeId: number, drugs: PharmacyDrug[]): Promise<void> {
  await putCache(`drugs_${storeId}`, drugs);
}

export async function getCachedPharmacyDrugs(storeId: number): Promise<PharmacyDrug[]> {
  return (await getCache<PharmacyDrug[]>(`drugs_${storeId}`)) ?? [];
}

export async function cachePharmacySettings(storeId: number, settings: StoreSettings): Promise<void> {
  await putCache(`settings_${storeId}`, settings);
}

export async function getCachedPharmacySettings(storeId: number): Promise<StoreSettings | null> {
  return getCache<StoreSettings>(`settings_${storeId}`);
}

export async function enqueueOfflinePharmacySale(sale: PendingPharmacySyncSale): Promise<void> {
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('pharma_sync_queue', 'readwrite');
    tx.objectStore('pharma_sync_queue').put(sale);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  // Deduct from cached valid batches in FEFO order locally while offline
  const cached = await getCachedPharmacyDrugs(sale.storeId);
  if (cached.length > 0) {
    const qtyByDrug = new Map<number, number>();
    for (const item of sale.items) {
      qtyByDrug.set(item.drugId, (qtyByDrug.get(item.drugId) ?? 0) + item.quantity);
    }
    const todayIso = new Date().toISOString().slice(0, 10);
    const updated = cached.map((d) => {
      const deduct = qtyByDrug.get(d.id);
      if (!deduct) return d;
      let rem = deduct;
      const nextBatches = (d.batches || []).map((b) => {
        if (rem <= 0 || b.expiry_date < todayIso || b.quantity <= 0) return b;
        const take = Math.min(b.quantity, rem);
        rem = Number((rem - take).toFixed(3));
        return { ...b, quantity: Number((b.quantity - take).toFixed(3)) };
      });
      const nextValid = Number(Math.max(0, d.valid_stock_qty - deduct).toFixed(3));
      return {
        ...d,
        batches: nextBatches,
        valid_stock_qty: nextValid,
        total_stock_qty: Number((nextValid + d.expired_stock_qty).toFixed(3)),
      };
    });
    await cachePharmacyDrugs(sale.storeId, updated);
  }
}

export async function getPendingOfflinePharmacySales(storeId: number): Promise<PendingPharmacySyncSale[]> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pharma_sync_queue', 'readonly');
    const req = tx.objectStore('pharma_sync_queue').getAll();
    req.onsuccess = () => {
      const all = (req.result as PendingPharmacySyncSale[]) ?? [];
      resolve(all.filter((s) => s.storeId === storeId));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function removeSyncedPharmacySale(clientTxId: string): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pharma_sync_queue', 'readwrite');
    tx.objectStore('pharma_sync_queue').delete(clientTxId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveOfflinePharmacyHeldInvoice(storeId: number, held: HeldInvoice): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pharma_offline_held', 'readwrite');
    tx.objectStore('pharma_offline_held').put({ ...held, storeId });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getOfflinePharmacyHeldInvoices(storeId: number): Promise<HeldInvoice[]> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pharma_offline_held', 'readonly');
    const req = tx.objectStore('pharma_offline_held').getAll();
    req.onsuccess = () => {
      const all = (req.result as Array<HeldInvoice & { storeId: number }>) ?? [];
      resolve(all.filter((h) => h.storeId === storeId));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteOfflinePharmacyHeldInvoice(id: string | number): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('pharma_offline_held', 'readwrite');
    tx.objectStore('pharma_offline_held').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function pendingPharmacySaleToRecord(p: PendingPharmacySyncSale): Sale {
  return {
    id: -1,
    invoice_number: p.offlineInvoiceNumber,
    client_tx_id: p.clientTxId,
    total_amount: p.totalAmount,
    total_cost: 0,
    gross_profit: 0,
    items_count: p.items.reduce((acc, i) => acc + i.quantity, 0),
    payment_method: p.paymentMethod,
    status: 'completed',
    created_at: p.createdAt,
    items: p.items.map((i) => ({
      product_id: i.drugId,
      product_name: i.drugName,
      quantity: i.quantity,
      unit_price: i.unitPrice,
      line_total: i.lineTotal,
    })),
    isOfflinePending: true,
  };
}
