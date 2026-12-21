import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Coffee,
  Minus,
  Plus,
  ShoppingCart,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { apiRequest, NetworkOfflineError } from '../../core/api';
import {
  getTileSizeSpec,
  getVisualConfigFromSettings,
} from '../../core/cashierVisualConfig';
import {
  enqueueOfflineSale,
  isWithinOfflineGrace,
  pendingSaleToSaleRecord,
} from '../../core/offlineDb';
import type {
  CartBoxItem,
  CashierPaymentMethod,
  HeldInvoice,
  KitchenEtaEstimate,
  LicenseInfo,
  Product,
  RestaurantOrder,
  Sale,
  StoreSettings,
} from '../../core/types';
import { useCashierKeyboardNav } from '../../core/useCashierKeyboardNav';
import { getOrCreateDeviceId } from '../../core/useStoreRealtime';
import {
  buildThermalReceiptHtml,
  formatReceiptAmount,
  formatReceiptQty,
} from '../food/thermalReceipt';

interface ChefLite {
  id: number;
  name: string;
  status: string;
}

interface CafeCashierPOSProps {
  mode: 'cafe' | 'restaurant';
  storeId: number;
  products: Product[];
  settings: StoreSettings | null;
  license: LicenseInfo | null;
  isOnline: boolean;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
  cart: CartBoxItem[];
  setCart: React.Dispatch<React.SetStateAction<CartBoxItem[]>>;
  selectedProductId: number | null;
  setSelectedProductId: React.Dispatch<React.SetStateAction<number | null>>;
  paymentMethod: CashierPaymentMethod;
  setPaymentMethod: React.Dispatch<React.SetStateAction<CashierPaymentMethod>>;
  activeCartTxIdRef: React.MutableRefObject<string>;
  resetActiveCartTxId: () => void;
  setLastCompletedSale: React.Dispatch<React.SetStateAction<Sale | null>>;
  heldInvoices: HeldInvoice[];
  onHoldInvoice: () => Promise<{ ok: boolean; message: string }>;
  onRecallHeldInvoice: (held: HeldInvoice) => Promise<{ ok: boolean; message: string }>;
  onSaleCompleted: (items: Array<{ productId: number; quantity: number }>, offlineQueued: boolean) => void;
  orders?: RestaurantOrder[];
  chefs?: ChefLite[];
  onOrderCreated?: (order: RestaurantOrder) => void;
  onMarkOrderDelivered?: (orderId: number) => Promise<void>;
}

const DEFAULT_CAFE_CATS = ['الكل', 'قهوة ساخنة', 'قهوة باردة', 'مشروبات طبيعية', 'حلويات', 'معجنات'];
const DEFAULT_REST_CATS = ['الكل', 'وجبات رئيسية', 'مشويات', 'برجر وساندويتش', 'بيتزا ومعجنات', 'مقبلات', 'مشروبات'];

export const CafeCashierPOS: React.FC<CafeCashierPOSProps> = ({
  mode,
  storeId,
  products,
  settings,
  license,
  isOnline,
  isFullscreen = false,
  onToggleFullscreen,
  cart,
  setCart,
  selectedProductId,
  setSelectedProductId,
  paymentMethod,
  setPaymentMethod,
  activeCartTxIdRef,
  resetActiveCartTxId,
  setLastCompletedSale,
  heldInvoices,
  onHoldInvoice,
  onRecallHeldInvoice,
  onSaleCompleted,
  orders = [],
  onOrderCreated,
  onMarkOrderDelivered,
}) => {
  const [activeCategory, setActiveCategory] = useState('الكل');
  const [showCartModal, setShowCartModal] = useState(false);
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [tableOrLabel, setTableOrLabel] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [printNotice, setPrintNotice] = useState<string | null>(null);

  // Top floating success toast for restaurant orders sent to kitchen
  const [topOrderToast, setTopOrderToast] = useState<{
    orderNumber: string;
    etaMinutes: number | null;
    isApproximate: boolean;
  } | null>(null);

  // Live kitchen ETA estimate inside confirmation modal
  const [etaEstimate, setEtaEstimate] = useState<KitchenEtaEstimate | null>(null);
  const [loadingEta, setLoadingEta] = useState(false);

  const submittingRef = useRef(false);
  const printedTxIdsRef = useRef<Set<string>>(new Set());
  const productsGridRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const currency = settings?.currency || 'د.ل';
  const autoPrintEnabled = settings?.auto_print_enabled !== 0;
  const visualConfig = useMemo(() => getVisualConfigFromSettings(settings), [settings]);
  const tileSpec = useMemo(() => getTileSizeSpec(visualConfig.tileSize), [visualConfig.tileSize]);
  const tileOverlayAlpha = Math.max(0.25, Math.min(0.9, visualConfig.tileBgOverlayOpacity / 100));

  const categories = useMemo(() => {
    const base = mode === 'restaurant' ? DEFAULT_REST_CATS : DEFAULT_CAFE_CATS;
    const dyn = Array.from(new Set(products.map((p) => p.category).filter(Boolean)));
    return Array.from(new Set([...base, ...dyn]));
  }, [mode, products]);

  const filteredProducts = useMemo(() => {
    if (activeCategory === 'الكل') return products;
    return products.filter((p) => p.category === activeCategory);
  }, [products, activeCategory]);

  const showTopKitchenToast = useCallback(
    (orderNumber: string, etaMinutes: number | null, isApproximate: boolean) => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
      setTopOrderToast({ orderNumber, etaMinutes, isApproximate });
      toastTimerRef.current = window.setTimeout(() => {
        setTopOrderToast(null);
      }, 6500);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Fetch live kitchen ETA estimate whenever confirmation modal opens or cart changes in restaurant mode
  useEffect(() => {
    if (mode !== 'restaurant' || !showCartModal || cart.length === 0 || !isOnline) {
      if (cart.length === 0) setEtaEstimate(null);
      return;
    }
    let cancelled = false;
    setLoadingEta(true);
    apiRequest<KitchenEtaEstimate>('/api/store/orders/estimate', {
      method: 'POST',
      body: JSON.stringify({
        items: cart.map((c) => ({ productId: c.product.id, quantity: c.quantity })),
      }),
    })
      .then((res) => {
        if (!cancelled) setEtaEstimate(res);
      })
      .catch(() => {
        if (!cancelled) setEtaEstimate(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingEta(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, showCartModal, cart, isOnline]);

  const addToCart = useCallback(
    (product: Product) => {
      setError(null);
      setCart((prev) => {
        if (prev.length === 0) resetActiveCartTxId();
        const idx = prev.findIndex((i) => i.product.id === product.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = { ...next[idx], quantity: Number((next[idx].quantity + 1).toFixed(3)) };
          return next;
        }
        return [...prev, { product, quantity: 1, notes: '' }];
      });
      setSelectedProductId(product.id);
    },
    [setCart, resetActiveCartTxId, setSelectedProductId]
  );

  const navProductIds = useMemo(() => filteredProducts.map((p) => p.id), [filteredProducts]);

  const kbNav = useCashierKeyboardNav({
    enabled: !showCartModal && !showHeldModal,
    itemIds: navProductIds,
    containerRef: productsGridRef,
    initialZone: 'invoice',
  });

  const updateQty = (productId: number, delta: number) => {
    setCart((prev) =>
      prev
        .map((it) =>
          it.product.id === productId
            ? { ...it, quantity: Number((it.quantity + delta).toFixed(3)) }
            : it
        )
        .filter((it) => it.quantity > 0)
    );
  };

  const updateItemNotes = (productId: number, notes: string) => {
    setCart((prev) => prev.map((it) => (it.product.id === productId ? { ...it, notes } : it)));
  };

  const removeItem = (productId: number) => {
    setCart((prev) => prev.filter((it) => it.product.id !== productId));
    if (selectedProductId === productId) setSelectedProductId(null);
  };

  const totalAmount = useMemo(
    () => Number(cart.reduce((s, it) => s + it.product.sale_price * it.quantity, 0).toFixed(2)),
    [cart]
  );

  const totalCount = useMemo(
    () => Number(cart.reduce((s, it) => s + it.quantity, 0).toFixed(3)),
    [cart]
  );

  const readyOrders = useMemo(() => orders.filter((o) => o.status === 'ready'), [orders]);

  const tryAutoPrint = useCallback(
    async (saleForPrint: Sale, txKey: string) => {
      if (!autoPrintEnabled || printedTxIdsRef.current.has(txKey)) return;
      printedTxIdsRef.current.add(txKey);

      if (window.desktopRuntime?.printSilentReceipt) {
        try {
          const receiptHtml = buildThermalReceiptHtml(saleForPrint, settings);
          const result = await window.desktopRuntime.printSilentReceipt({
            printerName: settings?.printer_name,
            receiptSize: settings?.receipt_size,
            receiptHtml,
          });
          if (result && result.ok === false) {
            setPrintNotice(`تم حفظ الفاتورة بنجاح، لكن تعذرت الطباعة التلقائية: ${result.error || 'تحقق من الطابعة'}`);
          } else {
            setPrintNotice(null);
          }
        } catch (printErr) {
          setPrintNotice(
            `تم حفظ الفاتورة بنجاح، لكن تعذرت الطباعة التلقائية: ${
              printErr instanceof Error ? printErr.message : 'تحقق من الطابعة المتصلة'
            }`
          );
        }
      } else if (settings?.printer_name?.trim()) {
        // Printer configured in settings but silent bridge unavailable in web browser
        setPrintNotice('تم حفظ الفاتورة بنجاح. للطباعة التلقائية المباشرة افتح التطبيق المكتبي المتصل بالطابعة.');
      }
    },
    [autoPrintEnabled, settings]
  );

  const handleCheckout = useCallback(async () => {
    if (cart.length === 0 || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    setPrintNotice(null);

    const clientTxId = activeCartTxIdRef.current;
    const itemsPayload = cart.map((c) => ({
      productId: c.product.id,
      quantity: c.quantity,
      notes: c.notes || '',
    }));

    try {
      if (!isOnline) throw new NetworkOfflineError();
      const sale = await apiRequest<Sale>('/api/store/sales', {
        method: 'POST',
        body: JSON.stringify({
          clientTxId,
          items: itemsPayload,
          paymentMethod,
          deviceId: getOrCreateDeviceId(),
        }),
      });

      let enrichedSale: Sale = sale;

      if (mode === 'restaurant') {
        try {
          const createdOrder = await apiRequest<RestaurantOrder>('/api/store/orders', {
            method: 'POST',
            body: JSON.stringify({
              saleId: sale.id,
              invoiceNumber: sale.invoice_number,
              clientTxId: `ord-${clientTxId}`,
              tableOrLabel: tableOrLabel.trim(),
              notes: orderNotes.trim(),
              totalAmount: sale.total_amount,
              items: cart.map((c) => ({
                productId: c.product.id,
                productName: c.product.name,
                quantity: c.quantity,
                unitPrice: c.product.sale_price,
                notes: c.notes || '',
              })),
            }),
          });
          const dailyNo = createdOrder.daily_order_number ?? (Number(createdOrder.order_number) || null);
          const etaMins =
            typeof createdOrder.estimated_delivery_minutes === 'number' && createdOrder.estimated_delivery_minutes > 0
              ? createdOrder.estimated_delivery_minutes
              : null;
          const isApprox = Boolean(createdOrder.is_eta_approximate);

          enrichedSale = {
            ...sale,
            daily_order_number: dailyNo,
            order_number: createdOrder.order_number,
            estimated_delivery_minutes: etaMins,
            is_eta_approximate: isApprox,
          };

          onOrderCreated?.(createdOrder);
          const displayOrderNum = dailyNo ? `#${dailyNo}` : `#${createdOrder.order_number}`;
          showTopKitchenToast(displayOrderNum, etaMins, isApprox);
          setNotice(
            `تم حفظ الفاتورة (${sale.invoice_number}) — الطلب اليومي ${displayOrderNum}${
              etaMins ? ` · وقت التسليم المتوقع: ${etaMins} دقيقة${isApprox ? ' (تقدير تقريبي)' : ''}` : ''
            }`
          );
        } catch (orderErr) {
          setError(
            `تم حفظ الفاتورة (${sale.invoice_number})، لكن تعذر إرسال الطلب إلى المطبخ: ${
              orderErr instanceof Error ? orderErr.message : 'تحقق من الاتصال'
            }`
          );
        }
      } else {
        setNotice(`تم إتمام الطلب بنجاح — فاتورة رقم ${sale.invoice_number} (${paymentMethod}).`);
      }

      setLastCompletedSale(enrichedSale);
      resetActiveCartTxId();
      setCart([]);
      setSelectedProductId(null);
      setTableOrLabel('');
      setOrderNotes('');
      setEtaEstimate(null);
      setShowCartModal(false);
      onSaleCompleted(itemsPayload, false);

      await tryAutoPrint(enrichedSale, clientTxId);
    } catch (err) {
      if (err instanceof NetworkOfflineError || !navigator.onLine) {
        if (!isWithinOfflineGrace(license)) {
          setError('انتهت فترة السماح للعمل دون اتصال.');
          return;
        }
        const offNo = `CF-OFF-${Date.now().toString().slice(-6)}`;
        const pending = {
          clientTxId,
          storeId,
          offlineInvoiceNumber: offNo,
          items: cart.map((c) => ({
            productId: c.product.id,
            productName: c.product.name,
            quantity: c.quantity,
            unitPrice: c.product.sale_price,
            lineTotal: Number((c.product.sale_price * c.quantity).toFixed(2)),
          })),
          totalAmount,
          paymentMethod,
          createdAt: new Date().toISOString(),
        };
        await enqueueOfflineSale(pending);
        const offlineSale = pendingSaleToSaleRecord(pending);
        setLastCompletedSale(offlineSale);
        resetActiveCartTxId();
        setCart([]);
        setSelectedProductId(null);
        setShowCartModal(false);
        setNotice(`تم حفظ الطلب ${offNo} محلياً وسيتم مزامنته تلقائياً عند عودة الاتصال.`);
        onSaleCompleted(itemsPayload, true);
      } else {
        setError(err instanceof Error ? err.message : 'تعذر إتمام الطلب.');
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [
    cart,
    activeCartTxIdRef,
    isOnline,
    paymentMethod,
    mode,
    tableOrLabel,
    orderNotes,
    onOrderCreated,
    showTopKitchenToast,
    setLastCompletedSale,
    resetActiveCartTxId,
    setCart,
    setSelectedProductId,
    onSaleCompleted,
    tryAutoPrint,
    license,
    storeId,
    totalAmount,
  ]);

  // Keyboard shortcuts:
  // Backspace delete last item, 1-9 qty active item, F4 hold/instant-restore,
  // F6 payment toggle, F9 held list, F toggle fullscreen, ESC exit/close,
  // Enter 2-step confirmation (first Enter opens modal, second Enter inside modal completes sale)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const isTyping = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

      if (e.key === 'Escape') {
        if (showCartModal) {
          setShowCartModal(false);
          return;
        }
        if (showHeldModal) {
          setShowHeldModal(false);
          return;
        }
        if (isFullscreen && onToggleFullscreen) {
          onToggleFullscreen();
        }
        return;
      }

      if (e.key === 'Backspace' && !isTyping) {
        e.preventDefault();
        if (!showCartModal && !showHeldModal && cart.length > 0) {
          setCart((prev) => {
            const next = prev.slice(0, -1);
            setSelectedProductId(next[next.length - 1]?.product.id ?? null);
            return next;
          });
        }
        return;
      }

      if (!isTyping && !showHeldModal && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
        const arabicIdx = arabicDigits.indexOf(e.key);
        const digit = e.key >= '1' && e.key <= '9' ? Number(e.key) : arabicIdx >= 1 ? arabicIdx : null;
        if (digit !== null && !showCartModal) {
          const activeId = selectedProductId ?? cart[cart.length - 1]?.product.id;
          if (activeId) {
            setCart((prev) => prev.map((it) => (it.product.id === activeId ? { ...it, quantity: digit } : it)));
          }
          return;
        }
      }

      if (e.key === 'F4' && !showHeldModal) {
        e.preventDefault();
        if (cart.length > 0) {
          onHoldInvoice().then((r) => {
            if (r.ok) {
              setShowCartModal(false);
              setNotice(r.message);
            } else setError(r.message);
          });
        } else if (heldInvoices.length > 0) {
          onRecallHeldInvoice(heldInvoices[0]).then((r) => {
            if (r.ok) setNotice(r.message);
            else setError(r.message);
          });
        } else {
          setError('لا توجد فاتورة حالية لتعليقها أو فاتورة معلقة لاسترجاعها.');
        }
        return;
      }

      if (e.key === 'F6' && !showHeldModal) {
        e.preventDefault();
        setPaymentMethod((p) => (p === 'نقدي' ? 'خدمات مصرفية' : 'نقدي'));
        return;
      }

      if (e.key === 'F9') {
        e.preventDefault();
        setShowHeldModal((v) => !v);
        return;
      }

      if (
        !isTyping &&
        !showCartModal &&
        !showHeldModal &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.key === 'f' || e.key === 'F' || e.key === 'ب')
      ) {
        if (onToggleFullscreen) {
          e.preventDefault();
          onToggleFullscreen();
        }
        return;
      }

      // 2-step Enter confirmation flow:
      // 1st Enter (outside modal) opens confirmation modal — NEVER adds products, sells immediately, or increments qty.
      // 2nd Enter (inside confirmation modal) completes the sale with duplicate guard.
      if (e.key === 'Enter' && !isTyping && !showHeldModal) {
        if (showCartModal) {
          e.preventDefault();
          e.stopPropagation();
          if (cart.length > 0 && !submittingRef.current) {
            handleCheckout();
          }
          return;
        }
        if (cart.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          setShowCartModal(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    cart,
    heldInvoices,
    selectedProductId,
    setCart,
    setSelectedProductId,
    showCartModal,
    showHeldModal,
    isFullscreen,
    onToggleFullscreen,
    onHoldInvoice,
    onRecallHeldInvoice,
    setPaymentMethod,
    handleCheckout,
  ]);

  return (
    <div className="flex-1 h-full min-h-0 flex flex-col gap-2.5 select-none relative">
      {/* Optional Cashier Screen Background Image (non-blocking pointer-events-none layer) */}
      {visualConfig.cashierBgImageUrl && (
        <div className="absolute inset-0 -m-2 pointer-events-none overflow-hidden rounded-2xl z-0">
          <img
            src={visualConfig.cashierBgImageUrl}
            alt=""
            aria-hidden="true"
            className="w-full h-full object-cover"
            style={{ opacity: visualConfig.cashierBgOpacity / 100 }}
          />
          <div className="absolute inset-0 bg-[#0B1120]/35" />
        </div>
      )}
      {/* Compact Top Notification Toast when restaurant order is successfully sent to kitchen */}
      {topOrderToast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[60] max-w-md w-[92vw] px-4 py-2.5 rounded-xl bg-emerald-950/95 border border-emerald-400 shadow-2xl shadow-black/60 text-emerald-100 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <div className="leading-snug">
              <div className="font-extrabold">تم إرسال الطلب إلى المطبخ بنجاح</div>
              <div className="text-[11px] text-emerald-200 flex flex-wrap items-center gap-x-2">
                <span className="font-mono-num font-bold">رقم الطلب: {topOrderToast.orderNumber}</span>
                {topOrderToast.etaMinutes !== null && (
                  <span className="font-mono-num">
                    · وقت التسليم المتوقع: {topOrderToast.etaMinutes} دقيقة
                    {topOrderToast.isApproximate ? ' (تقدير تقريبي)' : ''}
                  </span>
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setTopOrderToast(null)}
            className="text-emerald-300 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Top Bar: Categories + Cart Icon with Live Count Badge */}
      <div className="relative z-10 shrink-0 bg-[#111827]/95 border border-slate-800 rounded-2xl px-3.5 py-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto flex-1 min-w-0">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setActiveCategory(cat)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                activeCategory === cat
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#0B1120] border border-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setShowCartModal(true)}
          className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shrink-0 cursor-pointer shadow-lg shadow-emerald-950/50"
        >
          <div className="relative">
            <ShoppingCart className="w-4 h-4" />
            <span className="absolute -top-2 -left-2 min-w-[18px] h-4 px-1 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black flex items-center justify-center font-mono-num">
              {formatReceiptQty(totalCount)}
            </span>
          </div>
          <span>السلة</span>
        </button>
      </div>

      {/* Restaurant Ready Orders Alert Banner (without chef screen links/labels) */}
      {mode === 'restaurant' && readyOrders.length > 0 && (
        <div className="shrink-0 bg-emerald-950/70 border border-emerald-500/80 rounded-xl px-4 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-emerald-200 text-xs font-bold">
            <Bell className="w-4 h-4 text-emerald-400 animate-bounce" />
            <span>
              يوجد ({readyOrders.length}) طلبات جاهزة للتسليم:{' '}
              {readyOrders
                .map((o) => `#${o.daily_order_number ?? o.order_number}${o.table_or_label ? ` (${o.table_or_label})` : ''}`)
                .join(' · ')}
            </span>
          </div>
          {onMarkOrderDelivered && readyOrders[0] && (
            <button
              type="button"
              onClick={() => onMarkOrderDelivered(readyOrders[0].id)}
              className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
            >
              تسليم #{readyOrders[0].daily_order_number ?? readyOrders[0].order_number}
            </button>
          )}
        </div>
      )}

      {notice && (
        <div className="shrink-0 px-3.5 py-2 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-200 text-xs flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {printNotice && (
        <div className="shrink-0 px-3.5 py-2 rounded-xl bg-amber-950/60 border border-amber-700 text-amber-200 text-xs flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            {printNotice}
          </span>
          <button type="button" onClick={() => setPrintNotice(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {error && (
        <div className="shrink-0 px-3.5 py-2 rounded-xl bg-red-950/60 border border-red-800 text-red-200 text-xs flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Customizable Responsive Product Cards Grid */}
      <div
        ref={productsGridRef}
        onClick={() => kbNav.setFocusZone('products')}
        className={`relative z-10 flex-1 min-h-0 overflow-y-auto scroll-clean grid ${tileSpec.gridClass} gap-2 content-start p-1 rounded-xl border transition-colors ${
          kbNav.focusZone === 'products' ? 'border-blue-500/60' : 'border-transparent'
        }`}
      >
        {filteredProducts.length === 0 ? (
          <div className="col-span-full py-20 text-center text-slate-400 space-y-2">
            {mode === 'restaurant' ? (
              <UtensilsCrossed className="w-10 h-10 text-slate-600 mx-auto" />
            ) : (
              <Coffee className="w-10 h-10 text-slate-600 mx-auto" />
            )}
            <div className="text-sm font-semibold">لا توجد أصناف في هذا القسم حالياً.</div>
            <div className="text-xs text-slate-500">أضف منتجات من صفحة «المنتجات» لتظهر هنا باللمس السريع.</div>
          </div>
        ) : (
          filteredProducts.map((p) => {
            const inCart = cart.find((c) => c.product.id === p.id);
            const isNavFocused = kbNav.isItemFocused(p.id);
            const isNavHighlighted = kbNav.isItemHighlighted(p.id);
            const hasProductImg = Boolean(p.image_url && p.image_url.trim());
            const bgImageUrl =
              visualConfig.tileBgMode === 'product_image' && hasProductImg
                ? p.image_url
                : visualConfig.tileBgMode === 'custom_image' && visualConfig.tileBgImageUrl
                ? visualConfig.tileBgImageUrl
                : '';
            const useBgImage = Boolean(bgImageUrl);
            const showInlineProductImg = hasProductImg && visualConfig.tileBgMode !== 'product_image';

            return (
              <button
                key={p.id}
                type="button"
                {...kbNav.getItemNavProps(p.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  kbNav.setFocusedItemId(p.id);
                  addToCart(p);
                }}
                className={`relative overflow-hidden ${tileSpec.minHeightClass} rounded-xl border p-2.5 flex flex-col justify-between text-right transition-all cursor-pointer active:scale-[0.98] ${
                  isNavHighlighted
                    ? 'ring-2 ring-amber-400 border-amber-400 bg-amber-950/25'
                    : isNavFocused
                    ? 'ring-2 ring-blue-400 border-blue-400 bg-blue-900/35'
                    : inCart
                    ? 'bg-emerald-950/45 border-emerald-500 shadow shadow-emerald-950/40'
                    : 'bg-[#111827] border-slate-800 hover:border-blue-500'
                }`}
              >
                {useBgImage && (
                  <>
                    <img
                      src={bgImageUrl}
                      alt=""
                      aria-hidden="true"
                      className="absolute inset-0 w-full h-full object-cover pointer-events-none"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                    />
                    <div
                      className="absolute inset-0 pointer-events-none"
                      style={{
                        background: `linear-gradient(to top, rgba(2,6,23,${Math.min(0.95, tileOverlayAlpha + 0.18)}), rgba(2,6,23,${tileOverlayAlpha * 0.65}))`,
                      }}
                    />
                  </>
                )}

                <div className="relative z-10 w-full flex items-start justify-between gap-1.5">
                  {showInlineProductImg ? (
                    <img
                      src={p.image_url}
                      alt={p.name}
                      className={`w-full ${tileSpec.thumbHeightClass} rounded-lg object-cover border border-slate-700/70 bg-slate-900`}
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <div
                      className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                        useBgImage
                          ? 'bg-black/45 border-white/20'
                          : 'bg-[#0B1120] border-slate-800'
                      }`}
                    >
                      {mode === 'restaurant' ? (
                        <UtensilsCrossed className="w-3.5 h-3.5 text-amber-400" />
                      ) : (
                        <Coffee className="w-3.5 h-3.5 text-amber-400" />
                      )}
                    </div>
                  )}
                  {inCart && (
                    <span
                      className={`${
                        showInlineProductImg ? 'absolute top-1 left-1' : ''
                      } px-1.5 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black font-mono-num shadow`}
                    >
                      {formatReceiptQty(inCart.quantity)}
                    </span>
                  )}
                </div>
                <div className="relative z-10 space-y-0.5 pt-1.5 w-full">
                  <div
                    className={`${tileSpec.nameClass} font-extrabold text-white leading-tight line-clamp-2 ${
                      useBgImage ? 'drop-shadow' : ''
                    }`}
                  >
                    {p.name}
                  </div>
                  <div className="flex items-center justify-between gap-1">
                    <span
                      className={`${tileSpec.priceClass} font-black text-emerald-400 font-mono-num ${
                        useBgImage ? 'drop-shadow' : ''
                      }`}
                    >
                      {formatReceiptAmount(p.sale_price)} {currency}
                    </span>
                    {mode === 'restaurant' && p.prep_time_minutes ? (
                      <span className="text-[10px] text-amber-300 font-mono-num flex items-center gap-0.5">
                        <Clock className="w-2.5 h-2.5" />
                        {p.prep_time_minutes}د
                      </span>
                    ) : null}
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {/* Prominent Bottom Total Bar */}
      <div
        onClick={() => kbNav.setFocusZone('invoice')}
        className="relative z-10 shrink-0 bg-[#111827]/95 border border-slate-800 rounded-2xl px-5 py-3 flex items-center justify-between gap-4"
      >
        <div>
          <div className="text-[11px] text-slate-400">
            إجمالي الفاتورة ({formatReceiptQty(totalCount)} صنف) · {paymentMethod} (F6)
          </div>
          <div className="text-2xl xl:text-3xl font-black text-emerald-400 font-mono-num tabular-nums leading-tight">
            {totalAmount.toFixed(2)} <span className="text-sm text-slate-300 font-bold">{currency}</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          {heldInvoices.length > 0 && (
            <button
              type="button"
              onClick={() => setShowHeldModal(true)}
              className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs font-bold cursor-pointer"
            >
              المعلقة ({heldInvoices.length})
            </button>
          )}
          <button
            type="button"
            disabled={cart.length === 0}
            onClick={() => setShowCartModal(true)}
            className="px-6 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-black text-sm cursor-pointer shadow-lg shadow-emerald-950/50"
          >
            {mode === 'restaurant' ? 'مراجعة وتأكيد الطلب (Enter)' : 'مراجعة وتأكيد البيع (Enter)'}
          </button>
        </div>
      </div>

      {/* 2-Step Confirmation & Cart Modal (Press Enter again inside modal to complete sale) */}
      {showCartModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-[#111827] border border-slate-700 rounded-2xl p-5 max-h-[90vh] flex flex-col gap-3.5 shadow-2xl">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                <ShoppingCart className="w-5 h-5 text-emerald-400" />
                <span>تأكيد الفاتورة ({formatReceiptQty(totalCount)} صنف)</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowCartModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {mode === 'restaurant' && cart.length > 0 && (
              <div className="shrink-0 px-3.5 py-2 rounded-xl bg-amber-950/40 border border-amber-600/50 text-xs flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 text-amber-200 font-semibold">
                  <Clock className="w-4 h-4 text-amber-400 shrink-0" />
                  {loadingEta
                    ? 'جاري حساب وقت التسليم المتوقع...'
                    : etaEstimate
                    ? `وقت التسليم المتوقع: ${etaEstimate.estimatedDeliveryMinutes} دقيقة${
                        etaEstimate.isApproximate ? ' (تقدير تقريبي)' : ''
                      }`
                    : 'وقت التسليم المتوقع غير متاح حالياً'}
                </span>
                {etaEstimate && etaEstimate.activeOrdersCount > 0 && (
                  <span className="text-[11px] text-amber-300 font-mono-num">
                    الطلبات النشطة: {etaEstimate.activeOrdersCount}
                  </span>
                )}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto scroll-clean space-y-2">
              {cart.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-400">السلة فارغة حالياً.</div>
              ) : (
                cart.map((it) => (
                  <div
                    key={it.product.id}
                    className="p-2.5 rounded-xl bg-[#0B1120] border border-slate-800 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-bold text-white text-xs truncate">{it.product.name}</div>
                        <div className="text-[11px] text-slate-400 font-mono-num">
                          سعر الوحدة: {formatReceiptAmount(it.product.sale_price)} {currency}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateQty(it.product.id, 1)}
                          className="w-7 h-7 rounded-lg bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-7 text-center text-xs font-bold text-white font-mono-num">
                          {formatReceiptQty(it.quantity)}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateQty(it.product.id, -1)}
                          className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-16 text-left font-bold text-emerald-400 font-mono-num text-xs">
                          {formatReceiptAmount(it.product.sale_price * it.quantity)} {currency}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeItem(it.product.id)}
                          className="p-1 rounded-lg text-red-400 hover:bg-red-950/60 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {mode === 'restaurant' && (
                      <input
                        type="text"
                        value={it.notes || ''}
                        onChange={(e) => updateItemNotes(it.product.id, e.target.value)}
                        placeholder="ملاحظة للمطبخ على هذا الصنف..."
                        className="w-full px-3 py-1.5 rounded-lg bg-[#111827] border border-slate-700 text-xs text-white outline-none focus:border-blue-500"
                      />
                    )}
                  </div>
                ))
              )}
            </div>

            {mode === 'restaurant' && cart.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 shrink-0 pt-2 border-t border-slate-800">
                <input
                  type="text"
                  value={tableOrLabel}
                  onChange={(e) => setTableOrLabel(e.target.value)}
                  placeholder="رقم الطاولة / سفري..."
                  className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-xs text-white outline-none"
                />
                <input
                  type="text"
                  value={orderNotes}
                  onChange={(e) => setOrderNotes(e.target.value)}
                  placeholder="ملاحظات عامة للطلب..."
                  className="px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-700 text-xs text-white outline-none"
                />
              </div>
            )}

            <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentMethod('نقدي')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    paymentMethod === 'نقدي' ? 'bg-emerald-600 text-white' : 'bg-[#0B1120] border border-slate-700 text-slate-300'
                  }`}
                >
                  نقدي
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod('خدمات مصرفية')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    paymentMethod === 'خدمات مصرفية' ? 'bg-blue-600 text-white' : 'bg-[#0B1120] border border-slate-700 text-slate-300'
                  }`}
                >
                  خدمات مصرفية
                </button>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-lg font-black text-emerald-400 font-mono-num">
                  {totalAmount.toFixed(2)} {currency}
                </span>
                <button
                  type="button"
                  disabled={cart.length === 0 || submitting}
                  onClick={handleCheckout}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-bold text-xs cursor-pointer"
                >
                  {submitting
                    ? 'جاري التنفيذ...'
                    : mode === 'restaurant'
                    ? 'تأكيد وإرسال للمطبخ (Enter)'
                    : 'تأكيد وإتمام البيع (Enter)'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Held Invoices Modal (F9) */}
      {showHeldModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[#111827] border border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">الفواتير المعلقة</h3>
              <button type="button" onClick={() => setShowHeldModal(false)} className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            {heldInvoices.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">لا توجد فواتير معلقة حالياً.</div>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto scroll-clean">
                {heldInvoices.map((h) => (
                  <div key={h.id} className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-white">{h.label}</div>
                      <div className="text-xs text-emerald-400 font-mono-num">
                        الإجمالي: {Number(h.total_amount).toFixed(2)} {currency}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await onRecallHeldInvoice(h);
                        setShowHeldModal(false);
                        if (res.ok) setNotice(res.message);
                        else setError(res.message);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      استرجاع
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
