import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Bell,
  BookOpen,
  Boxes,
  ChefHat,
  Coffee,
  FileText,
  Lock,
  LogOut,
  Package,
  Receipt,
  RefreshCw,
  RotateCcw,
  Settings,
  Shirt,
  ShoppingCart,
  Sparkles,
  Store,
  Truck,
  UtensilsCrossed,
  Wallet,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { apiRequest } from '../../core/api';
import { getModuleLogoUrl } from '../../core/cashierVisualConfig';
import { NotificationsCenter } from '../../core/NotificationsCenter';
import { applyThemeCssVars, resolveThemeFromSettings } from '../../core/themeConfig';
import { getOrCreateDeviceId, useStoreRealtime } from '../../core/useStoreRealtime';
import {
  cacheLicenseSnapshot,
  cacheStoreProducts,
  cacheStoreSettings,
  deleteOfflineHeldInvoice,
  getCachedProducts,
  getCachedSettings,
  getOfflineHeldInvoices,
  getPendingOfflineSales,
  pendingSaleToSaleRecord,
  removeSyncedSale,
  saveOfflineHeldInvoice,
} from '../../core/offlineDb';
import type {
  AuthUser,
  CartBoxItem,
  CashierPaymentMethod,
  HeldInvoice,
  LicenseInfo,
  Product,
  RestaurantOrder,
  RestaurantOrderStatus,
  ReturnItemCondition,
  Sale,
  StoreSettings,
  Supplier,
} from '../../core/types';
import { CafeCashierPOS } from '../cafe/CafeCashierPOS';
import { ClothingCashierPOS } from '../clothing/ClothingCashierPOS';
import { ChefKitchenScreen } from '../restaurant/ChefKitchenScreen';
import { CashierPOS } from './CashierPOS';
import { formatReceiptQty } from './thermalReceipt';
import { DailyClosePage } from './DailyClosePage';
import { ExpensesPage } from './ExpensesPage';
import { InventoryPage } from './InventoryPage';
import { ProductsPage } from './ProductsPage';
import { PurchasesPage } from './PurchasesPage';
import { ReportsPage } from './ReportsPage';
import { ReturnsPage } from './ReturnsPage';
import { SalesInvoicesPage } from './SalesInvoicesPage';
import { SettingsPage } from './SettingsPage';
import { SuppliersPage } from './SuppliersPage';

export type FoodShellSystemType =
  | 'food'
  | 'clothing'
  | 'cafe'
  | 'cleaning'
  | 'restaurant'
  | 'bookstore';

const SYSTEM_META: Record<
  FoodShellSystemType,
  { subtitle: string; defaultTitle: string; icon: React.ReactNode }
> = {
  food: {
    subtitle: 'منظومة المواد الغذائية',
    defaultTitle: 'FoodSystem',
    icon: <Store className="w-5 h-5 text-blue-400 shrink-0" />,
  },
  clothing: {
    subtitle: 'منظومة الملابس والأحذية',
    defaultTitle: 'Clothing System',
    icon: <Shirt className="w-5 h-5 text-blue-400 shrink-0" />,
  },
  cafe: {
    subtitle: 'منظومة الكافيهات',
    defaultTitle: 'Cafe System',
    icon: <Coffee className="w-5 h-5 text-amber-400 shrink-0" />,
  },
  cleaning: {
    subtitle: 'منظومة مواد التنظيف',
    defaultTitle: 'Cleaning System',
    icon: <Sparkles className="w-5 h-5 text-cyan-400 shrink-0" />,
  },
  restaurant: {
    subtitle: 'منظومة المطاعم والمطبخ',
    defaultTitle: 'Restaurant System',
    icon: <UtensilsCrossed className="w-5 h-5 text-orange-400 shrink-0" />,
  },
  bookstore: {
    subtitle: 'منظومة المكتبات والقرطاسية',
    defaultTitle: 'Bookstore System',
    icon: <BookOpen className="w-5 h-5 text-indigo-400 shrink-0" />,
  },
};

type FoodTab =
  | 'pos'
  | 'kitchen'
  | 'products'
  | 'purchases'
  | 'inventory'
  | 'suppliers'
  | 'expenses'
  | 'sales'
  | 'returns'
  | 'reports'
  | 'daily_close'
  | 'settings';

interface FoodSystemShellProps {
  user: AuthUser;
  initialLicense: LicenseInfo | null;
  systemType?: FoodShellSystemType;
  onLogout: () => void;
}

export const FoodSystemShell: React.FC<FoodSystemShellProps> = ({
  user,
  initialLicense,
  systemType = 'food',
  onLogout,
}) => {
  const storeId = user.storeId!;
  const isChefUser = user.role === 'chef';
  const [activeTab, setActiveTab] = useState<FoodTab>(isChefUser ? 'kitchen' : 'pos');
  const [isFullscreenPOS, setIsFullscreenPOS] = useState(false);
  const [notificationTick, setNotificationTick] = useState(0);

  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [license, setLicense] = useState<LicenseInfo | null>(initialLicense);
  const [licenseError, setLicenseError] = useState<string | null>(null);

  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [settings, setSettings] = useState<StoreSettings | null>(null);
  const [pendingOfflineSales, setPendingOfflineSales] = useState<Sale[]>([]);
  const [syncing, setSyncing] = useState(false);

  // Restaurant real-time kitchen state
  const [restaurantOrders, setRestaurantOrders] = useState<RestaurantOrder[]>([]);
  const [restaurantChefs, setRestaurantChefs] = useState<Array<{ id: number; name: string; status: string }>>([]);
  const [readyOrderToast, setReadyOrderToast] = useState<string | null>(null);

  // Shared FoodSystem POS session state (persisted across tab switches & controlled from SettingsPage)
  const [cart, setCart] = useState<CartBoxItem[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<number | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<CashierPaymentMethod>('نقدي');
  const [returnCondition, setReturnCondition] = useState<ReturnItemCondition>('valid');
  const [lastCompletedSale, setLastCompletedSale] = useState<Sale | null>(null);
  const [heldInvoices, setHeldInvoices] = useState<HeldInvoice[]>([]);
  const [returningBusy, setReturningBusy] = useState(false);
  const activeCartTxIdRef = useRef<string>(crypto.randomUUID());
  const returningRef = useRef<boolean>(false);

  const refreshStoreData = useCallback(async () => {
    const pending = await getPendingOfflineSales(storeId);
    setPendingOfflineSales(pending.map(pendingSaleToSaleRecord));

    if (!navigator.onLine) {
      const [cachedProds, cachedSet] = await Promise.all([
        getCachedProducts(storeId),
        getCachedSettings(storeId),
      ]);
      if (cachedProds.length > 0) setProducts(cachedProds);
      if (cachedSet) setSettings(cachedSet);
      return;
    }

    try {
      const [prodsRes, supRes, setRes] = await Promise.all([
        apiRequest<Product[]>('/api/store/products'),
        apiRequest<Supplier[]>('/api/store/suppliers'),
        apiRequest<{ settings: StoreSettings }>('/api/store/settings'),
      ]);
      setProducts(prodsRes);
      setSuppliers(supRes);
      setSettings(setRes.settings);
      await Promise.all([
        cacheStoreProducts(storeId, prodsRes),
        cacheStoreSettings(storeId, setRes.settings),
      ]);
      setIsOnline(true);
      setNotificationTick((t) => t + 1);
    } catch (err) {
      const e = err as Error & { licenseInvalid?: boolean };
      if (e.licenseInvalid) {
        setLicenseError(e.message);
        return;
      }
      setIsOnline(false);
      const [cachedProds, cachedSet] = await Promise.all([
        getCachedProducts(storeId),
        getCachedSettings(storeId),
      ]);
      if (cachedProds.length > 0) setProducts(cachedProds);
      if (cachedSet) setSettings(cachedSet);
    }
  }, [storeId]);

  const syncOfflineQueueAndVerifyLicense = useCallback(async () => {
    if (!navigator.onLine) {
      setIsOnline(false);
      return;
    }
    setSyncing(true);
    try {
      const hb = await apiRequest<{
        valid: boolean;
        licenseExpiresAt?: string;
        offlineGraceHours?: number;
        daysRemaining?: number;
        isPermanent?: boolean;
      }>('/api/auth/heartbeat', {
        method: 'POST',
        body: JSON.stringify({ clientVersion: '1.0.0' }),
      });
      setIsOnline(true);
      if (license && hb.licenseExpiresAt) {
        const updatedLic: LicenseInfo = {
          ...license,
          licenseExpiresAt: hb.licenseExpiresAt,
          offlineGraceHours: hb.offlineGraceHours ?? license.offlineGraceHours,
          daysRemaining: hb.daysRemaining ?? license.daysRemaining,
          isPermanent: hb.isPermanent ?? license.isPermanent,
        };
        setLicense(updatedLic);
        await cacheLicenseSnapshot(storeId, updatedLic);
      }

      const pending = await getPendingOfflineSales(storeId);
      if (pending.length > 0) {
        const res = await apiRequest<{
          results: Array<{ clientTxId: string; status: string }>;
        }>('/api/store/sync', {
          method: 'POST',
          body: JSON.stringify({
            operations: pending.map((p) => ({
              clientTxId: p.clientTxId,
              type: 'sale',
              payload: {
                items: p.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
                paymentMethod: p.paymentMethod,
                createdAt: p.createdAt,
              },
            })),
          }),
        });
        for (const r of res.results) {
          if (r.status === 'synced' || r.status === 'duplicate') {
            await removeSyncedSale(r.clientTxId);
          }
        }
      }
      await refreshStoreData();
    } catch (err) {
      const e = err as Error & { licenseInvalid?: boolean; status?: number };
      if (e.licenseInvalid || e.status === 403) {
        setLicenseError(e.message || 'تم إيقاف الحساب أو انتهت صلاحية الترخيص.');
      } else {
        setIsOnline(false);
      }
    } finally {
      setSyncing(false);
    }
  }, [storeId, license, refreshStoreData]);

  useEffect(() => {
    refreshStoreData();
  }, [refreshStoreData]);

  // Apply store theme CSS variables globally without altering the default navy_blue palette
  useEffect(() => {
    applyThemeCssVars(resolveThemeFromSettings(settings));
  }, [settings]);

  const refreshRestaurantData = useCallback(async () => {
    if (systemType !== 'restaurant' || !navigator.onLine) return;
    try {
      const [ordersRes, chefsRes] = await Promise.all([
        apiRequest<RestaurantOrder[]>('/api/store/orders'),
        apiRequest<Array<{ id: number; name: string; status: string }>>('/api/store/chefs'),
      ]);
      setRestaurantOrders(ordersRes);
      setRestaurantChefs(chefsRes);
    } catch {
      // ignore offline/transient errors
    }
  }, [systemType]);

  useEffect(() => {
    refreshRestaurantData();
  }, [refreshRestaurantData]);

  const sendDeviceHeartbeat = useCallback(async () => {
    if (!navigator.onLine) return;
    try {
      const deviceId = getOrCreateDeviceId();
      await apiRequest('/api/store/devices/heartbeat', {
        method: 'POST',
        body: JSON.stringify({
          deviceId,
          deviceName: `${SYSTEM_META[systemType].defaultTitle} - ${user.name}`,
        }),
      });
    } catch {
      // ignore transient heartbeat failure
    }
  }, [systemType, user.name]);

  useEffect(() => {
    sendDeviceHeartbeat();
    const hbInterval = window.setInterval(sendDeviceHeartbeat, 60_000);
    return () => window.clearInterval(hbInterval);
  }, [sendDeviceHeartbeat]);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      syncOfflineQueueAndVerifyLicense();
      refreshRestaurantData();
      sendDeviceHeartbeat();
    };
    const onOffline = () => setIsOnline(false);

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const interval = setInterval(() => {
      if (navigator.onLine) {
        syncOfflineQueueAndVerifyLicense();
      }
    }, 60_000);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      clearInterval(interval);
    };
  }, [syncOfflineQueueAndVerifyLicense, refreshRestaurantData, sendDeviceHeartbeat]);

  const currency = settings?.currency || 'د.ل';

  const loadHeldInvoices = useCallback(async () => {
    const offlineHeld = await getOfflineHeldInvoices(storeId);
    if (!isOnline) {
      setHeldInvoices(offlineHeld);
      return;
    }
    try {
      const remoteHeld = await apiRequest<HeldInvoice[]>('/api/store/held-invoices');
      setHeldInvoices([...remoteHeld, ...offlineHeld]);
    } catch {
      setHeldInvoices(offlineHeld);
    }
  }, [storeId, isOnline]);

  useEffect(() => {
    loadHeldInvoices();
  }, [loadHeldInvoices]);

  // Real-time SSE events across devices in the same store (Bearer header auth)
  useStoreRealtime(isOnline, ({ event, data }) => {
    if (event === 'sale:created' || event === 'inventory:updated' || event === 'settings:updated') {
      refreshStoreData();
    } else if (event === 'held:updated') {
      loadHeldInvoices();
    } else if (event === 'order:created' || event === 'order:updated') {
      if (systemType === 'restaurant') {
        refreshRestaurantData();
        if (event === 'order:updated' && data.status === 'ready') {
          const orderObj = (data.order || {}) as Record<string, unknown>;
          const orderNum = String(orderObj.daily_order_number || orderObj.order_number || orderObj.id || data.orderNumber || data.orderId || '');
          setReadyOrderToast(`الطلب ${orderNum ? `#${orderNum}` : ''} جاهز للتسليم`);
          window.setTimeout(() => setReadyOrderToast(null), 10_000);
        }
      }
    }
  });

  const handleUpdateOrderStatus = useCallback(
    async (orderId: number, status: RestaurantOrderStatus) => {
      await apiRequest(`/api/store/orders/${orderId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await refreshRestaurantData();
    },
    [refreshRestaurantData]
  );

  const handleMarkOrderDelivered = useCallback(
    async (orderId: number) => {
      await handleUpdateOrderStatus(orderId, 'delivered');
    },
    [handleUpdateOrderStatus]
  );

  const selectedItem = useMemo(
    () => cart.find((c) => c.product.id === selectedProductId) ?? cart[cart.length - 1] ?? null,
    [cart, selectedProductId]
  );

  const invoiceTotal = useMemo(
    () => Number(cart.reduce((sum, item) => sum + item.product.sale_price * item.quantity, 0).toFixed(2)),
    [cart]
  );

  const resetActiveCartTxId = useCallback(() => {
    activeCartTxIdRef.current = crypto.randomUUID();
  }, []);

  const clearPosCart = useCallback(() => {
    activeCartTxIdRef.current = crypto.randomUUID();
    setCart([]);
    setSelectedProductId(null);
  }, []);

  const handleHoldInvoice = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (cart.length === 0) {
      return { ok: false, message: 'لا توجد منتجات في الفاتورة الحالية لتعليقها.' };
    }
    const label = `فاتورة معلقة (${new Date().toLocaleTimeString('ar-LY', { hour: '2-digit', minute: '2-digit' })})`;
    const itemsPayload = cart.map((c) => ({
      productId: c.product.id,
      quantity: c.quantity,
      color: c.color || '',
      size: c.size || '',
      notes: c.notes || '',
      productSnapshot: {
        id: c.product.id,
        store_id: c.product.store_id,
        name: c.product.name,
        category: c.product.category,
        has_barcode: c.product.has_barcode,
        primary_barcode: c.product.primary_barcode,
        barcodes: c.product.barcodes || [],
        purchase_price: c.product.purchase_price,
        sale_price: c.product.sale_price,
        stock_qty: c.product.stock_qty,
        min_stock: c.product.min_stock,
        expiry_date: c.product.expiry_date,
        supplier_id: c.product.supplier_id,
        image_url: c.product.image_url || '',
        description: c.product.description || '',
        sku: c.product.sku || '',
        color: c.product.color || '',
        size: c.product.size || '',
        prep_time_minutes: c.product.prep_time_minutes ?? null,
      },
      salePrice: c.product.sale_price,
      lineTotal: Number((c.product.sale_price * c.quantity).toFixed(2)),
    }));
    const serialized = JSON.stringify(itemsPayload);

    if (isOnline) {
      try {
        await apiRequest('/api/store/held-invoices', {
          method: 'POST',
          body: JSON.stringify({ label, items: itemsPayload, totalAmount: invoiceTotal }),
        });
      } catch {
        await saveOfflineHeldInvoice(storeId, {
          id: `off_held_${Date.now()}`,
          label,
          items_json: serialized,
          total_amount: invoiceTotal,
          created_at: new Date().toISOString(),
          isOffline: true,
        });
      }
    } else {
      await saveOfflineHeldInvoice(storeId, {
        id: `off_held_${Date.now()}`,
        label,
        items_json: serialized,
        total_amount: invoiceTotal,
        created_at: new Date().toISOString(),
        isOffline: true,
      });
    }

    activeCartTxIdRef.current = crypto.randomUUID();
    setCart([]);
    setSelectedProductId(null);
    await loadHeldInvoices();
    return { ok: true, message: 'تم تعليق الفاتورة بنجاح ويمكنك استرجاعها في أي وقت.' };
  }, [cart, isOnline, invoiceTotal, storeId, loadHeldInvoices]);

  const handleRecallHeldInvoice = useCallback(
    async (held: HeldInvoice, switchToPos = false): Promise<{ ok: boolean; message: string }> => {
      try {
        const parsed = JSON.parse(held.items_json) as Array<{
          productId: number;
          quantity: number;
          color?: string;
          size?: string;
          notes?: string;
          salePrice?: number;
          productSnapshot?: Product;
        }>;
        const restored: CartBoxItem[] = [];
        for (const line of parsed) {
          const liveProd = products.find((p) => p.id === line.productId);
          const snap = line.productSnapshot;
          if (liveProd) {
            restored.push({
              product:
                typeof line.salePrice === 'number' && Number.isFinite(line.salePrice)
                  ? { ...liveProd, sale_price: line.salePrice }
                  : liveProd,
              quantity: Number(line.quantity) || 1,
              color: line.color ?? snap?.color ?? liveProd.color ?? '',
              size: line.size ?? snap?.size ?? liveProd.size ?? '',
              notes: line.notes ?? '',
            });
          } else if (snap) {
            restored.push({
              product: {
                ...snap,
                sale_price:
                  typeof line.salePrice === 'number' && Number.isFinite(line.salePrice)
                    ? line.salePrice
                    : snap.sale_price,
              },
              quantity: Number(line.quantity) || 1,
              color: line.color ?? snap.color ?? '',
              size: line.size ?? snap.size ?? '',
              notes: line.notes ?? '',
            });
          }
        }
        activeCartTxIdRef.current = crypto.randomUUID();
        setCart(restored);
        setSelectedProductId(restored[0]?.product.id ?? null);
        if (held.isOffline || typeof held.id === 'string') {
          await deleteOfflineHeldInvoice(held.id);
        } else if (isOnline) {
          await apiRequest(`/api/store/held-invoices/${held.id}`, { method: 'DELETE' });
        }
        await loadHeldInvoices();
        if (switchToPos) {
          setActiveTab('pos');
        }
        return { ok: true, message: `تم استرجاع (${held.label}) إلى شاشة الكاشير.` };
      } catch {
        return { ok: false, message: 'تعذر استرجاع الفاتورة المعلقة.' };
      }
    },
    [products, isOnline, loadHeldInvoices]
  );

  const handleExecuteFastReturn = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (!selectedItem) {
      return { ok: false, message: 'يرجى تحديد منتج داخل جدول الفاتورة أولاً لتنفيذ المرتجع السريع.' };
    }
    if (returningRef.current) {
      return { ok: false, message: 'جاري تنفيذ مرتجع آخر...' };
    }
    if (!isOnline) {
      return { ok: false, message: 'المرتجع السريع يتطلب الاتصال بالخادم المركزي للتحقق من الفواتير ورصيد الدرج.' };
    }

    returningRef.current = true;
    setReturningBusy(true);
    try {
      const res = await apiRequest<{
        returnRecord: { return_number: string };
        totalRefund: number;
      }>('/api/store/returns', {
        method: 'POST',
        body: JSON.stringify({
          itemId: selectedItem.product.id,
          quantity: selectedItem.quantity,
          itemCondition: returnCondition,
          clientTxId: crypto.randomUUID(),
        }),
      });

      const returnedProdId = selectedItem.product.id;
      const returnedName = selectedItem.product.name;
      const returnedQty = selectedItem.quantity;

      setCart((prev) => prev.filter((item) => item.product.id !== returnedProdId));
      setSelectedProductId(null);
      await refreshStoreData();
      return {
        ok: true,
        message: `تم تنفيذ المرتجع (${res.returnRecord?.return_number || ''}) لـ ${returnedName} (${formatReceiptQty(returnedQty)}) واسترداد ${Number(res.totalRefund).toFixed(2)} ${currency} نقداً.`,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'تعذر تنفيذ المرتجع.' };
    } finally {
      returningRef.current = false;
      setReturningBusy(false);
    }
  }, [selectedItem, isOnline, returnCondition, currency, refreshStoreData]);

  const handleFetchLatestSale = useCallback(async (): Promise<Sale | null> => {
    if (lastCompletedSale) return lastCompletedSale;
    if (!isOnline) return null;
    try {
      const sales = await apiRequest<Sale[]>('/api/store/sales');
      const completed = sales.find((s) => s.status !== 'cancelled') || sales[0] || null;
      if (completed) {
        setLastCompletedSale(completed);
      }
      return completed;
    } catch {
      return null;
    }
  }, [lastCompletedSale, isOnline]);

  const handleSaleCompleted = async (
    soldItems: Array<{ productId: number; quantity: number }>,
    offlineQueued: boolean
  ) => {
    setProducts((prev) =>
      prev.map((p) => {
        const match = soldItems.find((s) => s.productId === p.id);
        return match ? { ...p, stock_qty: Number((p.stock_qty - match.quantity).toFixed(3)) } : p;
      })
    );
    if (offlineQueued) {
      const pending = await getPendingOfflineSales(storeId);
      setPendingOfflineSales(pending.map(pendingSaleToSaleRecord));
    } else {
      await refreshStoreData();
    }
  };

  if (licenseError) {
    return (
      <div className="min-h-screen bg-[#0B1120] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#111827] border border-red-800 rounded-2xl p-6 text-center space-y-4">
          <Lock className="w-10 h-10 text-red-400 mx-auto" />
          <h2 className="text-lg font-bold text-white">تعذر متابعة التشغيل</h2>
          <p className="text-sm text-red-300">{licenseError}</p>
          <button
            type="button"
            onClick={onLogout}
            className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold cursor-pointer"
          >
            العودة لشاشة تسجيل الدخول
          </button>
        </div>
      </div>
    );
  }

  const isOwner = user.role === 'store_owner';
  const perms = user.permissions || {};
  const systemMeta = SYSTEM_META[systemType];
  const readyOrdersCount = restaurantOrders.filter((o) => o.status === 'ready').length;
  const activeKitchenOrdersCount = restaurantOrders.filter(
    (o) => o.status === 'new' || o.status === 'preparing'
  ).length;

  const allNavItems: Array<{
    id: FoodTab;
    label: string;
    icon: React.ReactNode;
    visible: boolean;
    badge?: number;
  }> = isChefUser
    ? [
        {
          id: 'kitchen',
          label: 'شاشة الشيف والطلبات',
          icon: <ChefHat className="w-4 h-4" />,
          visible: true,
          badge: activeKitchenOrdersCount,
        },
      ]
    : [
        { id: 'pos', label: 'الكاشير', icon: <ShoppingCart className="w-4 h-4" />, visible: isOwner || perms.pos !== false },
        { id: 'products', label: 'المنتجات', icon: <Package className="w-4 h-4" />, visible: isOwner || Boolean(perms.products) },
        { id: 'purchases', label: 'المشتريات', icon: <Truck className="w-4 h-4" />, visible: isOwner || Boolean(perms.purchases) },
        { id: 'inventory', label: 'المخزون والجرد', icon: <Boxes className="w-4 h-4" />, visible: isOwner || Boolean(perms.inventory) },
        { id: 'suppliers', label: 'الموردون والديون', icon: <Store className="w-4 h-4" />, visible: isOwner || Boolean(perms.suppliers) },
        { id: 'expenses', label: 'المصروفات', icon: <Wallet className="w-4 h-4" />, visible: isOwner || Boolean(perms.expenses) },
        { id: 'sales', label: 'المبيعات والفواتير', icon: <Receipt className="w-4 h-4" />, visible: isOwner || perms.pos !== false },
        {
          id: 'returns',
          label: 'المرتجعات',
          icon: <RotateCcw className="w-4 h-4" />,
          visible: isOwner || (perms.returns !== undefined ? Boolean(perms.returns) : perms.pos !== false),
        },
        { id: 'reports', label: 'التقارير والأرباح', icon: <BarChart3 className="w-4 h-4" />, visible: isOwner || Boolean(perms.reports) },
        { id: 'daily_close', label: 'إقفال اليوم', icon: <FileText className="w-4 h-4" />, visible: isOwner || Boolean(perms.reports) },
        { id: 'settings', label: 'الإعدادات', icon: <Settings className="w-4 h-4" />, visible: isOwner || Boolean(perms.settings) },
      ];
  const navItems = allNavItems.filter((item) => item.visible);

  const handleNotificationNavigate = (targetTab: string) => {
    const mapped = (targetTab === 'invoices' ? 'sales' : targetTab) as FoodTab;
    const exists = navItems.some((item) => item.id === mapped);
    if (exists) {
      setActiveTab(mapped);
    }
  };

  const customModuleLogo = getModuleLogoUrl(settings, systemType);

  return (
    <div
      style={{ backgroundColor: 'var(--app-bg, #0B1120)' }}
      className="flex-1 h-full min-h-0 overflow-hidden text-slate-100 flex"
    >
      {/* Navigation Sidebar (Hidden automatically in Fullscreen POS Mode) */}
      {!isFullscreenPOS && (
        <aside
          style={{
            backgroundColor: 'var(--app-sidebar, #0F172A)',
            borderColor: 'var(--app-border, #1E293B)',
          }}
          className="w-60 h-full min-h-0 overflow-hidden border-l flex flex-col justify-between shrink-0"
        >
          <div className="min-h-0 flex-1 flex flex-col">
            <div
              style={{ borderColor: 'var(--app-border, #1E293B)' }}
              className="h-16 px-4 border-b flex items-center gap-2.5 shrink-0"
            >
              {customModuleLogo ? (
                <img
                  src={customModuleLogo}
                  alt={systemMeta.defaultTitle}
                  className="w-8 h-8 rounded-lg object-cover border border-slate-700 shrink-0"
                />
              ) : (
                systemMeta.icon
              )}
              <div className="min-w-0">
                <div className="font-bold text-white text-sm truncate">
                  {settings?.shop_name || license?.storeName || systemMeta.defaultTitle}
                </div>
                <div className="text-[11px] text-slate-400 truncate">{systemMeta.subtitle}</div>
              </div>
            </div>

            <nav className="p-3 space-y-1 overflow-y-auto scroll-clean flex-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  style={
                    activeTab === item.id
                      ? { backgroundColor: 'var(--app-primary, #2563EB)' }
                      : undefined
                  }
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                    activeTab === item.id
                      ? 'text-white'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge !== undefined && item.badge > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold font-mono-num shrink-0">
                      {item.badge}
                    </span>
                  )}
                </button>
              ))}
            </nav>
          </div>

          <div
            style={{ borderColor: 'var(--app-border, #1E293B)' }}
            className="p-3 border-t space-y-2 shrink-0"
          >
            <div
              style={{
                backgroundColor: 'var(--app-bg, #0B1120)',
                borderColor: 'var(--app-border, #1E293B)',
              }}
              className="px-3 py-2 rounded-xl border text-xs space-y-1"
            >
              <div className="font-medium text-white truncate">{user.name}</div>
              {isChefUser && <div className="text-[11px] text-amber-400">حساب شيف (المطبخ)</div>}
              {license && (
                <div className="text-[11px] text-slate-400 font-mono-num">
                  {license.isPermanent
                    ? 'ترخيص دائم (مدى الحياة)'
                    : `صلاحية الترخيص: ${license.daysRemaining} يوم`}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-xl border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>تسجيل الخروج</span>
            </button>
          </div>
        </aside>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {!isFullscreenPOS && (
          <header
            style={{
              backgroundColor: 'var(--app-sidebar, #0F172A)',
              borderColor: 'var(--app-border, #1E293B)',
            }}
            className="h-16 border-b px-6 flex items-center justify-between gap-6 shrink-0"
          >
            <div className="text-sm font-bold text-white whitespace-nowrap shrink-0">
              {navItems.find((i) => i.id === activeTab)?.label}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              {readyOrderToast && (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-950/90 border border-emerald-500 text-emerald-200 text-xs font-semibold">
                  <Bell className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span>{readyOrderToast}</span>
                  <button
                    type="button"
                    onClick={() => setReadyOrderToast(null)}
                    className="text-emerald-300 hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {pendingOfflineSales.length > 0 && (
                <button
                  type="button"
                  onClick={syncOfflineQueueAndVerifyLicense}
                  disabled={syncing || !isOnline}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-950/70 border border-amber-700 text-amber-300 text-xs cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>مزامنة فواتير معلقة ({pendingOfflineSales.length})</span>
                </button>
              )}

              {!isChefUser && (
                <NotificationsCenter
                  systemType="food"
                  isOwner={isOwner}
                  canEditSettings={Boolean(perms.settings)}
                  onNavigateTab={handleNotificationNavigate}
                  refreshTrigger={notificationTick}
                />
              )}

              <div
                className={`flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-lg border ${
                  isOnline
                    ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
                    : 'bg-red-950/60 border-red-800 text-red-300'
                }`}
              >
                {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
                <span>{isOnline ? 'متصل بالخادم المركزي' : 'وضع العمل دون اتصال (Offline)'}</span>
              </div>
            </div>
          </header>
        )}

        <main
          className={`flex-1 min-h-0 ${
            activeTab === 'pos' ? 'overflow-hidden flex flex-col' : 'overflow-y-auto scroll-clean pb-8'
          } ${isFullscreenPOS ? 'p-3' : 'p-5'}`}
        >
          {activeTab === 'pos' && !isChefUser && systemType === 'clothing' && (
            <ClothingCashierPOS
              storeId={storeId}
              products={products}
              settings={settings}
              license={license}
              isOnline={isOnline}
              isFullscreen={isFullscreenPOS}
              onToggleFullscreen={() => setIsFullscreenPOS((v) => !v)}
              cart={cart}
              setCart={setCart}
              selectedProductId={selectedProductId}
              setSelectedProductId={setSelectedProductId}
              paymentMethod={paymentMethod}
              setPaymentMethod={setPaymentMethod}
              activeCartTxIdRef={activeCartTxIdRef}
              resetActiveCartTxId={resetActiveCartTxId}
              lastCompletedSale={lastCompletedSale}
              setLastCompletedSale={setLastCompletedSale}
              heldInvoices={heldInvoices}
              onHoldInvoice={handleHoldInvoice}
              onRecallHeldInvoice={(held) => handleRecallHeldInvoice(held, false)}
              onFetchLatestSale={handleFetchLatestSale}
              onExecuteFastReturn={handleExecuteFastReturn}
              onSaleCompleted={handleSaleCompleted}
            />
          )}
          {activeTab === 'pos' && !isChefUser && (systemType === 'cafe' || systemType === 'restaurant') && (
            <CafeCashierPOS
              mode={systemType}
              storeId={storeId}
              products={products}
              settings={settings}
              license={license}
              isOnline={isOnline}
              isFullscreen={isFullscreenPOS}
              onToggleFullscreen={() => setIsFullscreenPOS((v) => !v)}
              cart={cart}
              setCart={setCart}
              selectedProductId={selectedProductId}
              setSelectedProductId={setSelectedProductId}
              paymentMethod={paymentMethod}
              setPaymentMethod={setPaymentMethod}
              activeCartTxIdRef={activeCartTxIdRef}
              resetActiveCartTxId={resetActiveCartTxId}
              setLastCompletedSale={setLastCompletedSale}
              heldInvoices={heldInvoices}
              onHoldInvoice={handleHoldInvoice}
              onRecallHeldInvoice={(held) => handleRecallHeldInvoice(held, false)}
              onSaleCompleted={handleSaleCompleted}
              orders={systemType === 'restaurant' ? restaurantOrders : undefined}
              chefs={systemType === 'restaurant' ? restaurantChefs : undefined}
              onOrderCreated={() => {
                refreshRestaurantData();
              }}
              onMarkOrderDelivered={systemType === 'restaurant' ? handleMarkOrderDelivered : undefined}
            />
          )}
          {activeTab === 'pos' &&
            !isChefUser &&
            (systemType === 'food' || systemType === 'cleaning' || systemType === 'bookstore') && (
              <CashierPOS
                systemType={systemType}
                storeId={storeId}
                products={products}
                settings={settings}
                license={license}
                isOnline={isOnline}
                isFullscreen={isFullscreenPOS}
                onToggleFullscreen={() => setIsFullscreenPOS((v) => !v)}
                cart={cart}
                setCart={setCart}
                selectedProductId={selectedProductId}
                setSelectedProductId={setSelectedProductId}
                paymentMethod={paymentMethod}
                setPaymentMethod={setPaymentMethod}
                returnCondition={returnCondition}
                activeCartTxIdRef={activeCartTxIdRef}
                resetActiveCartTxId={resetActiveCartTxId}
                lastCompletedSale={lastCompletedSale}
                setLastCompletedSale={setLastCompletedSale}
                heldInvoices={heldInvoices}
                onHoldInvoice={handleHoldInvoice}
                onRecallHeldInvoice={(held) => handleRecallHeldInvoice(held, false)}
                onFetchLatestSale={handleFetchLatestSale}
                onExecuteFastReturn={handleExecuteFastReturn}
                onSaleCompleted={handleSaleCompleted}
              />
            )}
          {activeTab === 'kitchen' && isChefUser && systemType === 'restaurant' && (
            <ChefKitchenScreen
              orders={restaurantOrders}
              currentUserId={user.id}
              currentUserRole={user.role}
              onUpdateStatus={handleUpdateOrderStatus}
              onRefresh={refreshRestaurantData}
            />
          )}
          {activeTab === 'products' && !isChefUser && (
            <ProductsPage
              systemType={systemType}
              products={products}
              suppliers={suppliers}
              currency={currency}
              settings={settings}
              onRefresh={refreshStoreData}
            />
          )}
          {activeTab === 'purchases' && !isChefUser && (
            <PurchasesPage
              products={products}
              suppliers={suppliers}
              currency={currency}
              onRefreshAll={refreshStoreData}
            />
          )}
          {activeTab === 'inventory' && !isChefUser && (
            <InventoryPage
              products={products}
              currency={currency}
              onRefreshAll={refreshStoreData}
            />
          )}
          {activeTab === 'suppliers' && !isChefUser && (
            <SuppliersPage
              suppliers={suppliers}
              currency={currency}
              onRefresh={refreshStoreData}
            />
          )}
          {activeTab === 'expenses' && !isChefUser && <ExpensesPage currency={currency} />}
          {activeTab === 'sales' && !isChefUser && (
            <SalesInvoicesPage
              user={user}
              settings={settings}
              pendingOfflineSales={pendingOfflineSales}
              onRefreshAll={refreshStoreData}
            />
          )}
          {activeTab === 'returns' && !isChefUser && <ReturnsPage currency={currency} />}
          {activeTab === 'reports' && !isChefUser && <ReportsPage currency={currency} />}
          {activeTab === 'daily_close' && !isChefUser && <DailyClosePage currency={currency} />}
          {activeTab === 'settings' && !isChefUser && (
            <SettingsPage
              systemType={systemType}
              user={user}
              settings={settings}
              products={products}
              onRefreshAll={refreshStoreData}
              onSettingsUpdated={(updated) => setSettings(updated)}
              posTools={{
                cartCount: cart.length,
                invoiceTotal,
                selectedItemName: selectedItem?.product.name || null,
                heldInvoices,
                lastCompletedSale,
                returnCondition,
                setReturnCondition,
                returningBusy,
                isFullscreenPOS,
                onToggleFullscreenPOS: () => {
                  setIsFullscreenPOS((prev) => {
                    const next = !prev;
                    if (next) setActiveTab('pos');
                    return next;
                  });
                },
                onOpenPosTab: () => setActiveTab('pos'),
                onClearCart: clearPosCart,
                onHoldInvoice: handleHoldInvoice,
                onRecallHeldInvoice: (held) => handleRecallHeldInvoice(held, true),
                onExecuteFastReturn: handleExecuteFastReturn,
                onFetchLatestSale: handleFetchLatestSale,
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
};
