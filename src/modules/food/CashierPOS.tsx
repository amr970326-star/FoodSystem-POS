import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Minus,
  Package,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, NetworkOfflineError } from '../../core/api';
import {
  enqueueOfflineSale,
  isWithinOfflineGrace,
  pendingSaleToSaleRecord,
} from '../../core/offlineDb';
import { getCashierLayoutClasses, resolveCashierLayout } from '../../core/cashierLayout';
import { getVisualConfigFromSettings } from '../../core/cashierVisualConfig';
import type {
  CartBoxItem,
  CashierPaymentMethod,
  HeldInvoice,
  LicenseInfo,
  Product,
  ReturnItemCondition,
  Sale,
  StoreSettings,
} from '../../core/types';
import { getOrCreateDeviceId } from '../../core/useStoreRealtime';
import { resolveBarcodeCandidates, useBarcodeScanner } from '../../core/useBarcodeScanner';
import { useCashierKeyboardNav } from '../../core/useCashierKeyboardNav';
import { ReceiptModal } from './ReceiptModal';
import { buildThermalReceiptHtml, formatReceiptAmount, formatReceiptQty } from './thermalReceipt';

export type { CartBoxItem, CashierPaymentMethod };

interface CashierPOSProps {
  systemType?: string;
  storeId: number;
  products: Product[];
  settings: StoreSettings | null;
  license: LicenseInfo | null;
  isOnline: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  cart: CartBoxItem[];
  setCart: React.Dispatch<React.SetStateAction<CartBoxItem[]>>;
  selectedProductId: number | null;
  setSelectedProductId: React.Dispatch<React.SetStateAction<number | null>>;
  paymentMethod: CashierPaymentMethod;
  setPaymentMethod: React.Dispatch<React.SetStateAction<CashierPaymentMethod>>;
  returnCondition: ReturnItemCondition;
  activeCartTxIdRef: React.MutableRefObject<string>;
  resetActiveCartTxId: () => void;
  lastCompletedSale: Sale | null;
  setLastCompletedSale: React.Dispatch<React.SetStateAction<Sale | null>>;
  heldInvoices: HeldInvoice[];
  onHoldInvoice: () => Promise<{ ok: boolean; message: string }>;
  onRecallHeldInvoice: (held: HeldInvoice) => Promise<{ ok: boolean; message: string }>;
  onFetchLatestSale: () => Promise<Sale | null>;
  onExecuteFastReturn: () => Promise<{ ok: boolean; message: string }>;
  onSaleCompleted: (items: Array<{ productId: number; quantity: number }>, offlineQueued: boolean) => void;
}

const MIN_GRID_SLOTS = 16;

export const CashierPOS: React.FC<CashierPOSProps> = ({
  systemType = 'food',
  storeId,
  products,
  settings,
  license,
  isOnline,
  isFullscreen,
  onToggleFullscreen,
  cart,
  setCart,
  selectedProductId,
  setSelectedProductId,
  paymentMethod,
  setPaymentMethod,
  activeCartTxIdRef,
  resetActiveCartTxId,
  lastCompletedSale,
  setLastCompletedSale,
  heldInvoices,
  onHoldInvoice,
  onRecallHeldInvoice,
  onFetchLatestSale,
  onExecuteFastReturn,
  onSaleCompleted,
}) => {
  const [barcodeAlert, setBarcodeAlert] = useState<string | null>(null);
  const [printAlert, setPrintAlert] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [submittingSale, setSubmittingSale] = useState(false);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  const submittingRef = useRef<boolean>(false);
  const returningRef = useRef<boolean>(false);
  const ctrlSoloRef = useRef<boolean>(false);
  const preBurstQtyRef = useRef<{ productId: number; qty: number; at: number } | null>(null);
  const productsGridRef = useRef<HTMLDivElement>(null);

  const currency = settings?.currency || 'د.ل';
  const autoPrintEnabled = settings?.auto_print_enabled !== 0;
  const showManualProductsInPOS = settings?.show_manual_products_in_pos !== 0;
  const resolvedLayout = resolveCashierLayout(settings, systemType, settings?.theme_id);
  const layoutClasses = getCashierLayoutClasses(resolvedLayout.position, resolvedLayout.size);

  // Manual (no-barcode) products for FoodSystem touch/click grid
  const manualProducts = useMemo(
    () => products.filter((p) => p.has_barcode === 0 || !p.primary_barcode),
    [products]
  );

  const navProductIds = useMemo(
    () => (showManualProductsInPOS ? manualProducts.map((p) => p.id) : []),
    [showManualProductsInPOS, manualProducts]
  );

  const reportPrintFailureEvent = useCallback(async (invoiceNumber: string, reason: string) => {
    try {
      await apiRequest('/api/store/notifications/event', {
        method: 'POST',
        body: JSON.stringify({
          category: 'print_failed',
          title: `تعذر طباعة الفاتورة ${invoiceNumber}`,
          message: reason,
          severity: 'danger',
          targetTab: 'invoices',
        }),
      });
    } catch {
      // Ignore notification reporting errors while offline
    }
  }, []);

  const addProductToInvoice = useCallback(
    (product: Product) => {
      setBarcodeAlert(null);
      setStatusNotice(null);

      setCart((prev) => {
        if (prev.length === 0) {
          resetActiveCartTxId();
        }
        const idx = prev.findIndex((item) => item.product.id === product.id);
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = {
            ...updated[idx],
            quantity: Number((updated[idx].quantity + 1).toFixed(3)),
          };
          return updated;
        }
        return [...prev, { product, quantity: 1 }];
      });
      setSelectedProductId(product.id);
    },
    [setCart, resetActiveCartTxId, setSelectedProductId]
  );

  const processScannedCode = useCallback(
    (rawCode: string): boolean => {
      const raw = rawCode.trim();
      if (!raw) return false;

      const candidates = resolveBarcodeCandidates(raw, settings?.barcode_prefix);
      const exactBarcodeMatch = products.find((p) =>
        candidates.some(
          (code) => p.primary_barcode === code || p.barcodes.some((b) => b === code)
        )
      );

      if (exactBarcodeMatch) {
        addProductToInvoice(exactBarcodeMatch);
        return true;
      }

      setBarcodeAlert(`الباركود (${raw}) غير مسجل في قاعدة البيانات — يمكنك متابعة البيع بشكل طبيعي.`);
      return false;
    },
    [products, settings?.barcode_prefix, addProductToInvoice]
  );

  const burstActiveUntilRef = useRef<number>(0);

  const handleScannerBurstDetected = useCallback(() => {
    burstActiveUntilRef.current = Date.now() + 250;
    const snap = preBurstQtyRef.current;
    if (!snap) return;
    if (Date.now() - snap.at <= 350) {
      setCart((prev) =>
        prev.map((item) =>
          item.product.id === snap.productId ? { ...item, quantity: snap.qty } : item
        )
      );
    }
    preBurstQtyRef.current = null;
  }, [setCart]);

  // Global headless USB HID barcode scanner
  useBarcodeScanner({
    enabled: !receiptSale && !showHeldModal,
    onScan: (code) => {
      burstActiveUntilRef.current = 0;
      preBurstQtyRef.current = null;
      processScannedCode(code);
    },
    onBurstDetected: handleScannerBurstDetected,
    barcodePrefix: settings?.barcode_prefix,
  });

  const kbNav = useCashierKeyboardNav({
    enabled: !receiptSale && !showHeldModal && !showConfirmModal,
    itemIds: navProductIds,
    containerRef: productsGridRef,
    isBurstActive: () => Date.now() < burstActiveUntilRef.current,
    initialZone: 'invoice',
  });

  const updateItemQuantity = (productId: number, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) =>
          item.product.id === productId
            ? { ...item, quantity: Number((item.quantity + delta).toFixed(3)) }
            : item
        )
        .filter((item) => item.quantity > 0)
    );
  };

  const setItemQuantityExact = (productId: number, qty: number) => {
    if (!Number.isFinite(qty) || qty <= 0) return;
    setCart((prev) =>
      prev.map((item) => (item.product.id === productId ? { ...item, quantity: qty } : item))
    );
  };

  const removeItem = (productId: number) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
    if (selectedProductId === productId) {
      setSelectedProductId(null);
    }
  };

  const invoiceTotal = useMemo(
    () => Number(cart.reduce((sum, item) => sum + item.product.sale_price * item.quantity, 0).toFixed(2)),
    [cart]
  );

  const totalUnitsCount = useMemo(
    () => Number(cart.reduce((sum, item) => sum + item.quantity, 0).toFixed(3)),
    [cart]
  );

  const selectedItem = useMemo(
    () => cart.find((c) => c.product.id === selectedProductId) ?? cart[cart.length - 1] ?? null,
    [cart, selectedProductId]
  );

  const printDirectToThermalPrinter = useCallback(
    async (sale: Sale) => {
      setPrintAlert(null);

      try {
        if (window.desktopRuntime?.printSilentReceipt) {
          const receiptHtml = buildThermalReceiptHtml(sale, settings);
          const result = await window.desktopRuntime.printSilentReceipt({
            printerName: settings?.printer_name,
            receiptSize: settings?.receipt_size,
            receiptHtml,
          });
          if (!result.ok) {
            const errMsg = `تم حفظ الفاتورة (${sale.invoice_number}) بنجاح، لكن تعذر الطباعة: ${result.error || 'الطابعة غير متصلة'}. يمكنك إعادة الطباعة لاحقاً.`;
            setPrintAlert(errMsg);
            reportPrintFailureEvent(sale.invoice_number, result.error || 'الطابعة غير متصلة');
          }
          return;
        }

        const browserMsg = `تم حفظ الفاتورة (${sale.invoice_number}) في قاعدة البيانات بنجاح، لكن الطابعة غير متصلة بالطباعة المباشرة في وضع المتصفح. يمكنك إعادة الطباعة من صفحة الإعدادات أو سجل الفواتير.`;
        setPrintAlert(browserMsg);
      } catch {
        const errMsg = `تم حفظ الفاتورة (${sale.invoice_number}) بنجاح، لكن حدث خطأ أثناء الطباعة أو الطابعة غير متصلة. يمكنك إعادة الطباعة لاحقاً.`;
        setPrintAlert(errMsg);
        reportPrintFailureEvent(sale.invoice_number, 'خطأ غير متوقع أثناء الطباعة المباشرة');
      }
    },
    [settings, reportPrintFailureEvent]
  );

  const resetCashierForNextSale = useCallback(() => {
    resetActiveCartTxId();
    setCart([]);
    setSelectedProductId(null);
    setBarcodeAlert(null);
    setShowConfirmModal(false);
  }, [resetActiveCartTxId, setCart, setSelectedProductId]);

  // Fast In-Cashier Return (triggered by solo Ctrl tap, no confirmation dialog)
  const triggerFastReturnFromShortcut = useCallback(async () => {
    if (!selectedItem || returningRef.current || submittingRef.current) return;
    returningRef.current = true;
    setBarcodeAlert(null);
    setStatusNotice(null);
    try {
      const res = await onExecuteFastReturn();
      if (res.ok) {
        setStatusNotice(res.message);
      } else {
        setBarcodeAlert(res.message);
      }
    } finally {
      returningRef.current = false;
    }
  }, [selectedItem, onExecuteFastReturn]);

  const executeCompleteSale = useCallback(async () => {
    if (cart.length === 0 || submittingRef.current) return;
    submittingRef.current = true;
    setSubmittingSale(true);
    setBarcodeAlert(null);
    setPrintAlert(null);

    const clientTxId = activeCartTxIdRef.current;
    const saleItemsPayload = cart.map((c) => ({
      productId: c.product.id,
      quantity: c.quantity,
    }));

    try {
      if (!isOnline) {
        throw new NetworkOfflineError();
      }
      const sale = await apiRequest<Sale>('/api/store/sales', {
        method: 'POST',
        body: JSON.stringify({
          clientTxId,
          items: saleItemsPayload,
          paymentMethod,
          deviceId: getOrCreateDeviceId(),
        }),
      });

      resetCashierForNextSale();
      setLastCompletedSale(sale);
      setStatusNotice(
        autoPrintEnabled
          ? `تم اعتماد وحفظ الفاتورة ${sale.invoice_number} (${paymentMethod}) وخصم المخزون بنجاح.`
          : `تم حفظ الفاتورة ${sale.invoice_number} (${paymentMethod}) بنجاح — الطباعة التلقائية غير مفعّلة.`
      );
      onSaleCompleted(saleItemsPayload, false);

      if (autoPrintEnabled) {
        await printDirectToThermalPrinter(sale);
      }
    } catch (err) {
      if (err instanceof NetworkOfflineError || !navigator.onLine) {
        if (!isWithinOfflineGrace(license)) {
          setBarcodeAlert('انتهت فترة السماح للعمل دون اتصال. يرجى الاتصال بالإنترنت للتحقق من الترخيص.');
          return;
        }
        const offlineInvNo = `OFF-${Date.now().toString().slice(-6)}`;
        const pending = {
          clientTxId,
          storeId,
          offlineInvoiceNumber: offlineInvNo,
          items: cart.map((c) => ({
            productId: c.product.id,
            productName: c.product.name,
            quantity: c.quantity,
            unitPrice: c.product.sale_price,
            lineTotal: Number((c.product.sale_price * c.quantity).toFixed(2)),
          })),
          totalAmount: invoiceTotal,
          paymentMethod,
          createdAt: new Date().toISOString(),
        };
        await enqueueOfflineSale(pending);
        const offlineSaleRecord = pendingSaleToSaleRecord(pending);

        resetCashierForNextSale();
        setLastCompletedSale(offlineSaleRecord);
        setStatusNotice(
          autoPrintEnabled
            ? `تم حفظ الفاتورة ${offlineInvNo} (${paymentMethod}) محلياً وستتم مزامنتها تلقائياً عند عودة الإنترنت.`
            : `تم حفظ الفاتورة ${offlineInvNo} (${paymentMethod}) محلياً دون طباعة تلقائية.`
        );
        onSaleCompleted(saleItemsPayload, true);

        if (autoPrintEnabled) {
          await printDirectToThermalPrinter(offlineSaleRecord);
        }
      } else {
        setBarcodeAlert(err instanceof Error ? err.message : 'تعذر إتمام البيع ولم يتم تفريغ الفاتورة.');
      }
    } finally {
      submittingRef.current = false;
      setSubmittingSale(false);
    }
  }, [
    cart,
    activeCartTxIdRef,
    isOnline,
    paymentMethod,
    autoPrintEnabled,
    onSaleCompleted,
    printDirectToThermalPrinter,
    resetCashierForNextSale,
    setLastCompletedSale,
    license,
    storeId,
    invoiceTotal,
  ]);

  // Keyboard shortcuts: Backspace delete last item, 1-9 qty active item, F4 hold invoice, F6 payment toggle, F/ESC fullscreen, Enter complete sale, solo Ctrl fast return, F2 reprint last, F8 hold, F9 held list
  useEffect(() => {
    const mapDigit = (key: string): number | null => {
      if (key >= '0' && key <= '9') return Number(key);
      const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
      const idx = arabicDigits.indexOf(key);
      return idx >= 0 ? idx : null;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Control' && !e.repeat) {
        ctrlSoloRef.current = true;
      } else if (e.key !== 'Control') {
        ctrlSoloRef.current = false;
      }

      if (e.defaultPrevented) return;

      const target = e.target as HTMLElement | null;
      const isTypingInInput = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

      // Backspace: prevent browser back navigation & remove last added item in current invoice only
      if (e.key === 'Backspace' && !isTypingInInput) {
        e.preventDefault();
        if (!receiptSale && !showHeldModal && cart.length > 0) {
          preBurstQtyRef.current = null;
          setCart((prev) => {
            if (prev.length === 0) return prev;
            const next = prev.slice(0, -1);
            const nextSelected = next[next.length - 1]?.product.id ?? null;
            setSelectedProductId(nextSelected);
            return next;
          });
        }
        return;
      }

      // Digits 1-9: immediately update quantity of active product (0 ignored; never <= 0; blocked during HID barcode bursts)
      if (!isTypingInInput && !receiptSale && !showHeldModal && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const digit = mapDigit(e.key);
        if (digit !== null) {
          if (Date.now() < burstActiveUntilRef.current) {
            return;
          }
          if (digit >= 1 && selectedItem) {
            if (!preBurstQtyRef.current || Date.now() - preBurstQtyRef.current.at > 200) {
              preBurstQtyRef.current = {
                productId: selectedItem.product.id,
                qty: selectedItem.quantity,
                at: Date.now(),
              };
            }
            setCart((prev) =>
              prev.map((item) =>
                item.product.id === selectedItem.product.id ? { ...item, quantity: digit } : item
              )
            );
          }
          return;
        }
      }

      if (e.key === 'F2' && !receiptSale && !showHeldModal) {
        e.preventDefault();
        onFetchLatestSale().then((sale) => {
          if (sale) {
            setReceiptSale(sale);
          } else {
            setBarcodeAlert('لا توجد فاتورة مكتملة سابقة لإعادة طباعتها.');
          }
        });
        return;
      }

      // F4: Hold current invoice if non-empty, or immediately recall latest held invoice if cart is empty
      if ((e.key === 'F4' || e.key === 'F8') && !receiptSale && !showHeldModal) {
        e.preventDefault();
        if (cart.length > 0) {
          onHoldInvoice().then((res) => {
            if (res.ok) {
              setBarcodeAlert(null);
              setStatusNotice(res.message);
            } else {
              setBarcodeAlert(res.message);
            }
          });
        } else if (heldInvoices.length > 0) {
          onRecallHeldInvoice(heldInvoices[0]).then((res) => {
            if (res.ok) {
              setBarcodeAlert(null);
              setStatusNotice(res.message);
            } else {
              setBarcodeAlert(res.message);
            }
          });
        } else {
          setBarcodeAlert('لا توجد فاتورة حالية لتعليقها أو فاتورة معلقة لاسترجاعها.');
        }
        return;
      }

      // F6: Toggle payment method (cash / banking services)
      if (e.key === 'F6' && !receiptSale && !showHeldModal) {
        e.preventDefault();
        setPaymentMethod((prev) => (prev === 'نقدي' ? 'خدمات مصرفية' : 'نقدي'));
        return;
      }

      if (e.key === 'F9' && !receiptSale) {
        e.preventDefault();
        setShowHeldModal((v) => !v);
        return;
      }

      if (e.key === 'Escape') {
        if (showConfirmModal) {
          setShowConfirmModal(false);
          return;
        }
        if (receiptSale) {
          setReceiptSale(null);
          return;
        }
        if (showHeldModal) {
          setShowHeldModal(false);
          return;
        }
        if (isFullscreen) {
          onToggleFullscreen();
        }
        return;
      }

      if (!isTypingInInput && !receiptSale && !showHeldModal && !showConfirmModal) {
        if (e.key === 'f' || e.key === 'F' || e.key === 'ب') {
          e.preventDefault();
          if (!isFullscreen) onToggleFullscreen();
          return;
        }
      }

      if (e.key === 'Enter' && !isTypingInInput && !receiptSale && !showHeldModal) {
        if (cart.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (showConfirmModal) {
          if (!submittingRef.current) executeCompleteSale();
        } else {
          setShowConfirmModal(true);
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Control' && ctrlSoloRef.current) {
        ctrlSoloRef.current = false;
        const target = e.target as HTMLElement | null;
        const isTypingInInput = Boolean(
          target &&
            (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
        );
        if (!isTypingInInput && !receiptSale && !showHeldModal && selectedItem) {
          e.preventDefault();
          triggerFastReturnFromShortcut();
        }
      } else {
        ctrlSoloRef.current = false;
      }
    };

    const resetCtrl = () => {
      ctrlSoloRef.current = false;
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', resetCtrl);
    window.addEventListener('mousedown', resetCtrl);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', resetCtrl);
      window.removeEventListener('mousedown', resetCtrl);
    };
  }, [
    isFullscreen,
    onToggleFullscreen,
    setPaymentMethod,
    cart.length,
    heldInvoices,
    receiptSale,
    showConfirmModal,
    showHeldModal,
    executeCompleteSale,
    selectedItem,
    triggerFastReturnFromShortcut,
    setCart,
    setSelectedProductId,
    onFetchLatestSale,
    onHoldInvoice,
    onRecallHeldInvoice,
  ]);

  const visibleManualProducts = useMemo(
    () => (showManualProductsInPOS ? manualProducts : []),
    [showManualProductsInPOS, manualProducts]
  );

  const filledBoxesCount = visibleManualProducts.length;
  const totalSlots = Math.max(MIN_GRID_SLOTS, Math.ceil(filledBoxesCount / 8) * 8);
  const emptySlotsCount = Math.max(0, totalSlots - filledBoxesCount);

  const visualConfig = useMemo(() => getVisualConfigFromSettings(settings), [settings]);
  const tileOverlayAlpha = Math.max(0.25, Math.min(0.9, visualConfig.tileBgOverlayOpacity / 100));

  return (
    <div className="flex-1 h-full min-h-0 flex flex-col gap-2.5 select-none relative">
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
      {/* Transient Non-blocking Alerts */}
      {barcodeAlert && (
        <div className="shrink-0 px-4 py-2 rounded-xl bg-red-950/70 border border-red-700/80 text-red-200 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{barcodeAlert}</span>
          </div>
          <button type="button" onClick={() => setBarcodeAlert(null)} className="text-red-300 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {printAlert && (
        <div className="shrink-0 px-4 py-2 rounded-xl bg-red-950/70 border border-red-700/80 text-red-200 text-xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{printAlert}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {lastCompletedSale && (
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (window.desktopRuntime?.printSilentReceipt) {
                    printDirectToThermalPrinter(lastCompletedSale);
                  } else {
                    setReceiptSale(lastCompletedSale);
                  }
                }}
                className="px-3 py-1 rounded-lg bg-red-700 hover:bg-red-600 text-white font-semibold cursor-pointer"
              >
                {window.desktopRuntime?.printSilentReceipt ? 'إعادة المحاولة' : 'إعادة الطباعة'}
              </button>
            )}
            <button type="button" onClick={() => setPrintAlert(null)} className="text-red-300 hover:text-white cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {statusNotice && (
        <div className="shrink-0 px-4 py-2 rounded-xl bg-emerald-950/60 border border-emerald-700/70 text-emerald-200 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{statusNotice}</span>
          </div>
          <button type="button" onClick={() => setStatusNotice(null)} className="text-emerald-300 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Workspace Split honoring Manual Window Position & Size Settings (invoice always visible) */}
      <div
        dir={showManualProductsInPOS ? layoutClasses.containerDir : 'rtl'}
        className={`flex-1 min-h-0 overflow-y-auto lg:overflow-hidden ${
          showManualProductsInPOS ? layoutClasses.containerClass : 'flex flex-col gap-3'
        }`}
      >
      {/* 1. Large Invoice Table (always visible, never hidden) */}
      <section
        dir="rtl"
        className={`${
          !showManualProductsInPOS ? 'flex-1 w-full min-h-[260px]' : layoutClasses.invoiceSectionClass
        } min-w-0 bg-[#111827] border border-slate-800 rounded-xl flex flex-col overflow-hidden`}
      >
        <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between shrink-0">
          <h2 className="font-bold text-white text-sm">جدول الفاتورة الحالية</h2>
          <span className="text-xs text-slate-400 font-mono-num tabular-nums">
            {cart.length} أصناف · {formatReceiptQty(totalUnitsCount)} قطعة
          </span>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto scroll-clean bg-[#0B1120]">
          <table className="w-full text-sm text-right border-separate border-spacing-0 table-fixed">
            <thead className="bg-[#0F172A] text-slate-300 text-xs sticky top-0 z-20">
              <tr>
                <th className="w-[44%] py-2.5 px-4 font-semibold border-b border-slate-700">اسم المنتج</th>
                <th className="w-[22%] py-2.5 px-3 font-semibold text-center border-b border-slate-700">العدد</th>
                <th className="w-[16%] py-2.5 px-3 font-semibold text-center border-b border-slate-700">تاريخ الانتهاء</th>
                <th className="w-[18%] py-2.5 px-4 font-semibold text-left border-b border-slate-700">الإجمالي</th>
              </tr>
            </thead>
            <tbody>
              {cart.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-16 px-6 text-center text-sm text-slate-400">
                    {showManualProductsInPOS && manualProducts.length > 0
                      ? 'امسح باركود المنتج عبر قارئ USB أو اضغط على مربعات المنتجات بدون باركود بالأسفل لإضافتها إلى الفاتورة'
                      : 'امسح باركود المنتج عبر قارئ USB مباشرة لإضافته إلى الفاتورة'}
                  </td>
                </tr>
              ) : (
                cart.map((item) => {
                  const isSelected = selectedItem?.product.id === item.product.id;
                  const lineTotal = item.product.sale_price * item.quantity;
                  const expiryText = item.product.expiry_date?.trim() || '-';
                  return (
                    <tr
                      key={item.product.id}
                      onClick={() => setSelectedProductId(item.product.id)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-blue-950/50' : 'hover:bg-slate-800/35'
                      }`}
                    >
                      <td className="py-2 px-4 font-semibold text-white border-b border-slate-800/80">
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <span className="truncate">{item.product.name}</span>
                          <span className="text-[11px] font-normal text-slate-400 font-mono-num shrink-0">
                            {formatReceiptAmount(item.product.sale_price)} {currency}
                          </span>
                        </div>
                      </td>
                      <td className="py-2 px-3 border-b border-slate-800/80" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.currentTarget.blur();
                              updateItemQuantity(item.product.id, 1);
                            }}
                            className="w-7 h-7 rounded bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center cursor-pointer"
                            title="زيادة"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min={0.1}
                            step="any"
                            value={item.quantity}
                            onChange={(e) => setItemQuantityExact(item.product.id, Number(e.target.value))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                (e.currentTarget as HTMLInputElement).blur();
                              }
                            }}
                            className="w-14 h-7 rounded bg-[#111827] border border-slate-700 text-center text-xs font-bold text-white font-mono-num tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.currentTarget.blur();
                              updateItemQuantity(item.product.id, -1);
                            }}
                            className="w-7 h-7 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center cursor-pointer"
                            title="إنقاص"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="py-2 px-3 text-center font-mono-num tabular-nums text-xs text-slate-300 whitespace-nowrap border-b border-slate-800/80">
                        {expiryText}
                      </td>
                      <td
                        className="py-2 px-4 border-b border-slate-800/80"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-end gap-2">
                          <span className="font-bold text-emerald-400 font-mono-num tabular-nums whitespace-nowrap">
                            {formatReceiptAmount(lineTotal)} {currency}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.currentTarget.blur();
                              removeItem(item.product.id);
                            }}
                            className="p-1 rounded text-slate-400 hover:text-red-400 hover:bg-red-950/50 cursor-pointer shrink-0"
                            title="حذف المنتج"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. No-Barcode Product Boxes (configurable position & size, never overlaps or hides invoice) */}
      {showManualProductsInPOS && (
      <section
        dir="rtl"
        className={`${layoutClasses.productsSectionClass} min-w-0 bg-[#111827] border border-slate-800 rounded-xl p-3 flex flex-col overflow-hidden`}
      >
        <div className="flex items-center justify-between mb-2 shrink-0 gap-3">
          <h2 className="text-xs font-bold text-slate-200 shrink-0">مربعات المنتجات (بدون باركود)</h2>
          <span className="text-[11px] text-slate-400 truncate">
            تظهر هنا المنتجات التي بدون باركود للاختيار باللمس أو الماوس، وتُضاف منتجات الباركود للجدول عبر القارئ
          </span>
        </div>

        <div
          ref={productsGridRef}
          onClick={() => kbNav.setFocusZone('products')}
          className={`flex-1 min-h-0 overflow-y-auto scroll-clean grid gap-2 content-start ${layoutClasses.productsGridClass}`}
        >
          {/* Manual (No-Barcode) Product Boxes for Mouse / Touch Selection */}
          {visibleManualProducts.map((mp) => {
            const cartEntry = cart.find((c) => c.product.id === mp.id);
            const isSelected = selectedItem?.product.id === mp.id;
            const isNavFocused = kbNav.isItemFocused(mp.id);
            const isNavHighlighted = kbNav.isItemHighlighted(mp.id);
            const bgImageUrl =
              visualConfig.tileBgMode === 'product_image' && mp.image_url
                ? mp.image_url
                : visualConfig.tileBgMode === 'custom_image' && visualConfig.tileBgImageUrl
                ? visualConfig.tileBgImageUrl
                : '';
            const useBgImage = Boolean(bgImageUrl);

            return (
              <div
                key={`manual-${mp.id}`}
                {...kbNav.getItemNavProps(mp.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  kbNav.setFocusedItemId(mp.id);
                  addProductToInvoice(mp);
                }}
                className={`relative overflow-hidden h-20 rounded-lg border p-2 flex flex-col justify-between transition-colors cursor-pointer ${
                  isNavHighlighted
                    ? 'ring-2 ring-amber-400 border-amber-400 bg-amber-950/25'
                    : isNavFocused
                    ? 'ring-2 ring-blue-400 border-blue-400 bg-blue-900/35'
                    : isSelected
                    ? 'bg-blue-600/20 border-blue-500'
                    : cartEntry
                    ? 'bg-emerald-950/35 border-emerald-600/70 hover:border-emerald-500'
                    : 'bg-[#0F172A] border-slate-700 hover:border-blue-500/70'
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
                <div className="relative z-10 flex items-start justify-between gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {mp.image_url && visualConfig.tileBgMode !== 'product_image' ? (
                      <img
                        src={mp.image_url}
                        alt={mp.name}
                        className="w-6 h-6 rounded object-cover border border-slate-600 shrink-0"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display = 'none';
                        }}
                      />
                    ) : (
                      <Package className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                    )}
                    <span className={`text-[11px] font-bold text-white truncate ${useBgImage ? 'drop-shadow' : ''}`} title={mp.name}>
                      {mp.name}
                    </span>
                  </div>
                  {cartEntry ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.currentTarget.blur();
                        removeItem(mp.id);
                      }}
                      className="text-slate-300 hover:text-red-400 cursor-pointer shrink-0"
                      title="حذف من الفاتورة"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  ) : null}
                </div>

                {cartEntry ? (
                  <div
                    className="flex items-center justify-between pt-1 border-t border-slate-800/80"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.currentTarget.blur();
                        updateItemQuantity(mp.id, 1);
                      }}
                      className="w-5 h-5 rounded bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center cursor-pointer"
                      title="زيادة"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <span className="text-xs font-bold text-emerald-300 font-mono-num tabular-nums">
                      {formatReceiptQty(cartEntry.quantity)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        e.currentTarget.blur();
                        updateItemQuantity(mp.id, -1);
                      }}
                      className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center cursor-pointer"
                      title="إنقاص"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
                    <span className="text-[11px] font-bold text-emerald-400 font-mono-num tabular-nums">
                      {formatReceiptAmount(mp.sale_price)} {currency}
                    </span>
                    <span className="text-[10px] text-slate-400">اضغط للإضافة</span>
                  </div>
                )}
              </div>
            );
          })}

          {/* Empty Grid Slots */}
          {Array.from({ length: emptySlotsCount }, (_, idx) => {
            const slotNumber = filledBoxesCount + idx + 1;
            return (
              <div
                key={`empty-slot-${slotNumber}`}
                className="h-20 rounded-lg border border-dashed border-slate-800 bg-[#0B1120]/70 flex items-center justify-center"
              >
                <span className="text-[11px] text-slate-600 font-mono-num">{slotNumber}</span>
              </div>
            );
          })}
        </div>
      </section>
      )}
      </div>

      {/* 3. Fixed Single Horizontal Row Bottom Bar */}
      <div className="shrink-0 bg-[#111827] border border-slate-800 rounded-xl px-4 py-3 min-h-[68px] flex items-center justify-between gap-4 flex-nowrap overflow-x-auto">
        <div className="flex items-center gap-3 shrink-0 whitespace-nowrap">
          <span className="text-xs text-slate-400 font-medium">إجمالي الفاتورة النهائي:</span>
          <span className="text-2xl xl:text-3xl font-extrabold text-emerald-400 font-mono-num tabular-nums leading-none">
            {invoiceTotal.toFixed(2)}{' '}
            <span className="text-sm font-bold text-slate-300">{currency}</span>
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0 flex-nowrap whitespace-nowrap">
          <div className="flex items-center gap-2 shrink-0 whitespace-nowrap">
            <div className="flex items-center p-1 rounded-xl bg-[#0B1120] border border-slate-800 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setPaymentMethod('نقدي');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                  paymentMethod === 'نقدي'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                نقدي
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setPaymentMethod('خدمات مصرفية');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap cursor-pointer ${
                  paymentMethod === 'خدمات مصرفية'
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                خدمات مصرفية
              </button>
            </div>
            <span className="text-xs text-slate-400 font-mono-num whitespace-nowrap">
              دفع: F6 · تعليق: F4
            </span>
          </div>

          <button
            type="button"
            data-complete-sale-btn="true"
            disabled={cart.length === 0 || submittingSale}
            onClick={executeCompleteSale}
            className="py-2.5 px-7 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white font-extrabold text-base transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {submittingSale ? 'جاري الحفظ...' : 'إتمام البيع (Enter)'}
          </button>
        </div>
      </div>

      {/* Held Invoices Recall Modal (F9) */}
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
                  <div
                    key={h.id}
                    className="p-3 rounded-xl bg-[#0B1120] border border-slate-800 flex items-center justify-between gap-3"
                  >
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
                        if (res.ok) {
                          setBarcodeAlert(null);
                          setStatusNotice(res.message);
                        } else {
                          setBarcodeAlert(res.message);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                    >
                      استرجاع للفاتورة
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2-Step Enter Sale Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#111827] border border-blue-500/60 rounded-2xl p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h3 className="text-base font-bold text-white">تأكيد إتمام البيع</h3>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-56 overflow-y-auto scroll-clean space-y-1.5">
              {cart.map((it) => (
                <div
                  key={it.product.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-800 text-xs"
                >
                  <div className="font-semibold text-white truncate">{it.product.name}</div>
                  <div className="text-left shrink-0 font-mono-num">
                    <span className="text-slate-400">×{formatReceiptQty(it.quantity)}</span>
                    <span className="text-amber-300 font-bold mr-2">
                      {formatReceiptAmount(it.product.sale_price * it.quantity)} {currency}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <div className="bg-[#0B1120] border border-slate-800 rounded-xl p-3 space-y-1.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">طريقة الدفع:</span>
                <span className="font-bold text-blue-300">{paymentMethod}</span>
              </div>
              <div className="flex items-center justify-between border-t border-slate-800 pt-1.5">
                <span className="text-slate-300 font-semibold">الإجمالي النهائي:</span>
                <span className="text-lg font-black text-emerald-400 font-mono-num">
                  {formatReceiptAmount(invoiceTotal)} {currency}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={submittingSale || cart.length === 0}
                onClick={executeCompleteSale}
                className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-bold cursor-pointer"
              >
                {submittingSale ? 'جارٍ الحفظ...' : 'تأكيد البيع (Enter)'}
              </button>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-sm font-medium cursor-pointer"
              >
                إلغاء (Esc)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Reprint Modal (F2 or printAlert fallback) */}
      {receiptSale && (
        <ReceiptModal sale={receiptSale} settings={settings} onClose={() => setReceiptSale(null)} />
      )}
    </div>
  );
};
