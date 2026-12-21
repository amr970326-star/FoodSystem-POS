import { isDemoModeActive } from './demoMode';
import type { HeldInvoice, LicenseInfo, Product, Sale, StoreSettings } from './types';

const DB_NAME = 'FoodSystemOfflineDB';
const DB_VERSION = 1;

export interface PendingSyncSale {
  clientTxId: string;
  storeId: number;
  offlineInvoiceNumber: string;
  items: Array<{
    productId: number;
    productName: string;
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
      if (!db.objectStoreNames.contains('store_cache')) {
        db.createObjectStore('store_cache', { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains('sync_queue')) {
        db.createObjectStore('sync_queue', { keyPath: 'clientTxId' });
      }
      if (!db.objectStoreNames.contains('offline_held')) {
        db.createObjectStore('offline_held', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function putCache(key: string, value: unknown): Promise<void> {
  if (isDemoModeActive()) return;
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('store_cache', 'readwrite');
    tx.objectStore('store_cache').put({ key, value, updatedAt: new Date().toISOString() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getCache<T>(key: string): Promise<T | null> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('store_cache', 'readonly');
    const req = tx.objectStore('store_cache').get(key);
    req.onsuccess = () => resolve((req.result?.value as T) ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function cacheStoreProducts(storeId: number, products: Product[]): Promise<void> {
  await putCache(`products_${storeId}`, products);
}

export async function getCachedProducts(storeId: number): Promise<Product[]> {
  return (await getCache<Product[]>(`products_${storeId}`)) ?? [];
}

export async function cacheStoreSettings(storeId: number, settings: StoreSettings): Promise<void> {
  await putCache(`settings_${storeId}`, settings);
}

export async function getCachedSettings(storeId: number): Promise<StoreSettings | null> {
  return getCache<StoreSettings>(`settings_${storeId}`);
}

export async function cacheLicenseSnapshot(storeId: number, license: LicenseInfo): Promise<void> {
  await putCache(`license_${storeId}`, { ...license, lastVerifiedAt: new Date().toISOString() });
}

export async function getCachedLicenseSnapshot(storeId: number): Promise<LicenseInfo | null> {
  return getCache<LicenseInfo>(`license_${storeId}`);
}

export function isWithinOfflineGrace(license: LicenseInfo | null): boolean {
  if (!license) return false;
  if (license.status !== 'active') return false;
  const expMs = new Date(license.licenseExpiresAt).getTime();
  if (Number.isNaN(expMs) || expMs < Date.now()) return false;
  if (!license.lastVerifiedAt) return true;
  const verifiedMs = new Date(license.lastVerifiedAt).getTime();
  const graceMs = (license.offlineGraceHours || 72) * 60 * 60 * 1000;
  return Date.now() - verifiedMs <= graceMs;
}

export async function enqueueOfflineSale(sale: PendingSyncSale): Promise<void> {
  if (isDemoModeActive()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    tx.objectStore('sync_queue').put(sale);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  // Deduct from local cached product stock immediately
  const cached = await getCachedProducts(sale.storeId);
  if (cached.length > 0) {
    const qtyByProd = new Map<number, number>();
    for (const item of sale.items) {
      qtyByProd.set(item.productId, (qtyByProd.get(item.productId) ?? 0) + item.quantity);
    }
    const updated = cached.map((p) => {
      const d = qtyByProd.get(p.id);
      return d ? { ...p, stock_qty: Number((p.stock_qty - d).toFixed(3)) } : p;
    });
    await cacheStoreProducts(sale.storeId, updated);
  }
}

export async function getPendingOfflineSales(storeId: number): Promise<PendingSyncSale[]> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readonly');
    const req = tx.objectStore('sync_queue').getAll();
    req.onsuccess = () => {
      const all = (req.result as PendingSyncSale[]) ?? [];
      resolve(all.filter((s) => s.storeId === storeId));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function removeSyncedSale(clientTxId: string): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sync_queue', 'readwrite');
    tx.objectStore('sync_queue').delete(clientTxId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveOfflineHeldInvoice(storeId: number, held: HeldInvoice): Promise<void> {
  if (isDemoModeActive()) return;
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('offline_held', 'readwrite');
    tx.objectStore('offline_held').put({ ...held, storeId });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getOfflineHeldInvoices(storeId: number): Promise<HeldInvoice[]> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('offline_held', 'readonly');
    const req = tx.objectStore('offline_held').getAll();
    req.onsuccess = () => {
      const all = (req.result as Array<HeldInvoice & { storeId: number }>) ?? [];
      resolve(all.filter((h) => h.storeId === storeId));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deleteOfflineHeldInvoice(id: string | number): Promise<void> {
  const db = await openOfflineDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('offline_held', 'readwrite');
    tx.objectStore('offline_held').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function pendingSaleToSaleRecord(p: PendingSyncSale): Sale {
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
      product_id: i.productId,
      product_name: i.productName,
      quantity: i.quantity,
      unit_price: i.unitPrice,
      line_total: i.lineTotal,
    })),
    isOfflinePending: true,
  };
}
