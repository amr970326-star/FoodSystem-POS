import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  Search,
  Shirt,
  ShoppingCart,
  Tag,
  X,
} from 'lucide-react';
import { apiRequest, NetworkOfflineError } from '../../core/api';
import { getVisualConfigFromSettings } from '../../core/cashierVisualConfig';
import {
  enqueueOfflineSale,
  isWithinOfflineGrace,
  pendingSaleToSaleRecord,
} from '../../core/offlineDb';
import type {
  CartBoxItem,
  CashierPaymentMethod,
  ClothingAttributesMode,
  HeldInvoice,
  LicenseInfo,
  Product,
  Sale,
  StoreSettings,
} from '../../core/types';
import { getOrCreateDeviceId } from '../../core/useStoreRealtime';
import { resolveBarcodeCandidates, useBarcodeScanner } from '../../core/useBarcodeScanner';
import { useCashierKeyboardNav } from '../../core/useCashierKeyboardNav';
import { ReceiptModal } from '../food/ReceiptModal';
import { buildThermalReceiptHtml, formatReceiptAmount, formatReceiptQty } from '../food/thermalReceipt';

interface ClothingCashierPOSProps {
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

const DEFAULT_CLOTHING_CATEGORIES = [
  'كل الأقسام',
  'ملابس رجالية',
  'ملابس شتوية',
  'بنطلونات',
  'تيشيرتات',
  'أحذية',
  'إكسسوارات',
];

export const ClothingCashierPOS: React.FC<ClothingCashierPOSProps> = ({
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
  setLastCompletedSale,
  heldInvoices,
  onHoldInvoice,
  onRecallHeldInvoice,
  onFetchLatestSale,
  onExecuteFastReturn,
  onSaleCompleted,
}) => {
  const [activeCategory, setActiveCategory] = useState<string>('كل الأقسام');
  const [searchText, setSearchText] = useState('');
  const [barcodeAlert, setBarcodeAlert] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [submittingSale, setSubmittingSale] = useState(false);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  const submittingRef = useRef(false);
  const returningRef = useRef(false);
  const ctrlSoloRef = useRef(false);
  const preBurstQtyRef = useRef<{ productId: number; qty: number; at: number } | null>(null);
  const productsGridRef = useRef<HTMLDivElement>(null);

  const currency = settings?.currency || 'د.ل';
  const autoPrintEnabled = settings?.auto_print_enabled !== 0;
  const showManualProductsInPOS = settings?.show_manual_products_in_pos !== 0;
  const attrMode: ClothingAttributesMode = settings?.clothing_attributes_mode || 'both';
  const showColor = attrMode === 'both' || attrMode === 'color_only';
  const showSize = attrMode === 'both' || attrMode === 'size_only';

  const categories = useMemo(() => {
    const dyn = Array.from(new Set(products.map((p) => p.category).filter(Boolean)));
    return Array.from(new Set([...DEFAULT_CLOTHING_CATEGORIES, ...dyn]));
  }, [products]);

  // Quick-add boxes: strictly show no-barcode products by default per spec
  const quickBoxProducts = useMemo(() => {
    if (!showManualProductsInPOS) return [];
    return products.filter((p) => {
      const isNoBarcode = p.has_barcode === 0 || !p.primary_barcode;
      if (!isNoBarcode) return false;
      if (activeCategory !== 'كل الأقسام' && p.category !== activeCategory) return false;
      if (searchText.trim()) {
        const q = searchText.trim().toLowerCase();
        return (
          p.name.toLowerCase().includes(q) ||
          (p.color || '').toLowerCase().includes(q) ||
          (p.size || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [products, showManualProductsInPOS, activeCategory, searchText]);

  const addProductToInvoice = useCallback(
    (product: Product) => {
      setBarcodeAlert(null);
      setStatusNotice(null);
      setCart((prev) => {
        if (prev.length === 0) resetActiveCartTxId();
        const idx = prev.findIndex((i) => i.product.id === product.id);
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = {
            ...updated[idx],
            quantity: Number((updated[idx].quantity + 1).toFixed(3)),
          };
          return updated;
        }
        return [
          ...prev,
          {
            product,
            quantity: 1,
            color: product.color || '',
            size: product.size || '',
          },
        ];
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
      const match = products.find((p) =>
        candidates.some((code) => p.primary_barcode === code || p.barcodes.some((b) => b === code))
      );
      if (match) {
        addProductToInvoice(match);
        return true;
      }
      setBarcodeAlert(`الباركود (${raw}) غير مسجل في قائمة الملابس.`);
      return false;
    },
    [products, settings?.barcode_prefix, addProductToInvoice]
  );

  const burstActiveUntilRef = useRef<number>(0);

  const handleBurstDetected = useCallback(() => {
    burstActiveUntilRef.current = Date.now() + 250;
    const snap = preBurstQtyRef.current;
    if (!snap) return;
    if (Date.now() - snap.at <= 350) {
      setCart((prev) =>
        prev.map((item) => (item.product.id === snap.productId ? { ...item, quantity: snap.qty } : item))
      );
    }
    preBurstQtyRef.current = null;
  }, [setCart]);

  useBarcodeScanner({
    enabled: !receiptSale && !showHeldModal,
    onScan: (code) => {
      burstActiveUntilRef.current = 0;
      preBurstQtyRef.current = null;
      processScannedCode(code);
    },
    onBurstDetected: handleBurstDetected,
    barcodePrefix: settings?.barcode_prefix,
  });

  const navProductIds = useMemo(() => quickBoxProducts.map((p) => p.id), [quickBoxProducts]);

  const kbNav = useCashierKeyboardNav({
    enabled: !receiptSale && !showHeldModal && !showConfirmModal,
    itemIds: navProductIds,
    containerRef: productsGridRef,
    isBurstActive: () => Date.now() < burstActiveUntilRef.current,
    initialZone: 'invoice',
  });

  const removeItem = (productId: number) => {
    setCart((prev) => prev.filter((item) => item.product.id !== productId));
    if (selectedProductId === productId) setSelectedProductId(null);
  };

  const subtotal = useMemo(
    () => Number(cart.reduce((sum, item) => sum + item.product.sale_price * item.quantity, 0).toFixed(2)),
    [cart]
  );

  const selectedItem = useMemo(
    () => cart.find((c) => c.product.id === selectedProductId) ?? cart[cart.length - 1] ?? null,
    [cart, selectedProductId]
  );

  const executeCompleteSale = useCallback(async () => {
    if (cart.length === 0 || submittingRef.current) return;
    submittingRef.current = true;
    setSubmittingSale(true);
    setBarcodeAlert(null);
    setStatusNotice(null);

    const clientTxId = activeCartTxIdRef.current;
    const payloadItems = cart.map((c) => ({
      productId: c.product.id,
      quantity: c.quantity,
      color: c.color || c.product.color || '',
      size: c.size || c.product.size || '',
    }));

    try {
      if (!isOnline) throw new NetworkOfflineError();
      const sale = await apiRequest<Sale>('/api/store/sales', {
        method: 'POST',
        body: JSON.stringify({
          clientTxId,
          items: payloadItems,
          paymentMethod,
          deviceId: getOrCreateDeviceId(),
        }),
      });
      resetActiveCartTxId();
      setCart([]);
      setSelectedProductId(null);
      setShowConfirmModal(false);
      setLastCompletedSale(sale);
      setStatusNotice(`تم إتمام البيع بنجاح — فاتورة رقم ${sale.invoice_number} (${paymentMethod}).`);
      onSaleCompleted(payloadItems, false);

      if (autoPrintEnabled && window.desktopRuntime?.printSilentReceipt) {
        const html = buildThermalReceiptHtml(sale, settings);
        await window.desktopRuntime.printSilentReceipt({
          printerName: settings?.printer_name,
          receiptSize: settings?.receipt_size,
          receiptHtml: html,
        });
      }
    } catch (err) {
      if (err instanceof NetworkOfflineError || !navigator.onLine) {
        if (!isWithinOfflineGrace(license)) {
          setBarcodeAlert('انتهت فترة السماح للعمل دون اتصال.');
          return;
        }
        const offNo = `CL-OFF-${Date.now().toString().slice(-6)}`;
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
          totalAmount: subtotal,
          paymentMethod,
          createdAt: new Date().toISOString(),
        };
        await enqueueOfflineSale(pending);
        setLastCompletedSale(pendingSaleToSaleRecord(pending));
        resetActiveCartTxId();
        setCart([]);
        setSelectedProductId(null);
        setShowConfirmModal(false);
        setStatusNotice(`تم حفظ الفاتورة ${offNo} محلياً وستُزامَن تلقائياً عند عودة الاتصال.`);
        onSaleCompleted(payloadItems, true);
      } else {
        setBarcodeAlert(err instanceof Error ? err.message : 'تعذر إتمام البيع.');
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
    resetActiveCartTxId,
    setCart,
    setSelectedProductId,
    setLastCompletedSale,
    onSaleCompleted,
    autoPrintEnabled,
    settings,
    license,
    storeId,
    subtotal,
  ]);

  const triggerFastReturn = useCallback(async () => {
    if (!selectedItem || returningRef.current || submittingRef.current) return;
    returningRef.current = true;
    try {
      const res = await onExecuteFastReturn();
      if (res.ok) setStatusNotice(res.message);
      else setBarcodeAlert(res.message);
    } finally {
      returningRef.current = false;
    }
  }, [selectedItem, onExecuteFastReturn]);

  // Inherit ALL keyboard shortcuts: Backspace, 1-9, F4 hold, F6 payment toggle, F9 held modal, F2 reprint, F/ESC fullscreen, Enter checkout, solo Ctrl fast return
  useEffect(() => {
    const mapDigit = (key: string): number | null => {
      if (key >= '0' && key <= '9') return Number(key);
      const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
      const idx = arabicDigits.indexOf(key);
      return idx >= 0 ? idx : null;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Control' && !e.repeat) ctrlSoloRef.current = true;
      else if (e.key !== 'Control') ctrlSoloRef.current = false;

      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const isTyping = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

      if (e.key === 'Backspace' && !isTyping) {
        e.preventDefault();
        if (!receiptSale && !showHeldModal && cart.length > 0) {
          preBurstQtyRef.current = null;
          setCart((prev) => {
            const next = prev.slice(0, -1);
            setSelectedProductId(next[next.length - 1]?.product.id ?? null);
            return next;
          });
        }
        return;
      }

      if (!isTyping && !receiptSale && !showHeldModal && !e.ctrlKey && !e.altKey && !e.metaKey) {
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
        onFetchLatestSale().then((s) => {
          if (s) setReceiptSale(s);
          else setBarcodeAlert('لا توجد فاتورة مكتملة سابقة.');
        });
        return;
      }
      if ((e.key === 'F4' || e.key === 'F8') && !receiptSale && !showHeldModal) {
        e.preventDefault();
        if (cart.length > 0) {
          onHoldInvoice().then((res) => {
            if (res.ok) setStatusNotice(res.message);
            else setBarcodeAlert(res.message);
          });
        } else if (heldInvoices.length > 0) {
          const latestHeld = heldInvoices[0];
          onRecallHeldInvoice(latestHeld).then((res) => {
            if (res.ok) setStatusNotice(res.message);
            else setBarcodeAlert(res.message);
          });
        } else {
          setBarcodeAlert('لا توجد فاتورة حالية لتعليقها أو فاتورة معلقة لاسترجاعها.');
        }
        return;
      }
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
        if (isFullscreen) onToggleFullscreen();
        return;
      }
      if (!isTyping && !receiptSale && !showHeldModal && !showConfirmModal && (e.key === 'f' || e.key === 'F' || e.key === 'ب')) {
        e.preventDefault();
        onToggleFullscreen();
        return;
      }
      if (e.key === 'Enter' && !isTyping && !receiptSale && !showHeldModal && cart.length > 0) {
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
        const isTyping = Boolean(
          target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
        );
        if (!isTyping && !receiptSale && !showHeldModal && selectedItem) {
          e.preventDefault();
          triggerFastReturn();
        }
      } else {
        ctrlSoloRef.current = false;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [
    cart.length,
    heldInvoices,
    isFullscreen,
    kbNav.focusZone,
    onFetchLatestSale,
    onHoldInvoice,
    onRecallHeldInvoice,
    onToggleFullscreen,
    receiptSale,
    selectedItem,
    setCart,
    setPaymentMethod,
    setSelectedProductId,
    showConfirmModal,
    showHeldModal,
    triggerFastReturn,
    executeCompleteSale,
  ]);

  const visualConfig = useMemo(() => getVisualConfigFromSettings(settings), [settings]);
  const tileOverlayAlpha = Math.max(0.25, Math.min(0.9, visualConfig.tileBgOverlayOpacity / 100));

  return (
    <div className="flex-1 h-full min-h-0 flex flex-col gap-3 select-none relative">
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
      {/* Transient alerts only — no cluttered top toolbar per visual reference instructions */}
      {barcodeAlert && (
        <div className="shrink-0 px-4 py-2 rounded-xl bg-red-950/70 border border-red-700/80 text-red-200 text-xs flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-400" />
            {barcodeAlert}
          </span>
          <button type="button" onClick={() => setBarcodeAlert(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {statusNotice && (
        <div className="shrink-0 px-4 py-2 rounded-xl bg-emerald-950/60 border border-emerald-700/70 text-emerald-200 text-xs flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            {statusNotice}
          </span>
          <button type="button" onClick={() => setStatusNotice(null)} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Main Split: Invoice physically LEFT, Products & Categories expanded in CENTER/RIGHT (bottom product info bar removed) */}
      <div
        dir="ltr"
        className="flex-1 min-h-0 overflow-y-auto lg:overflow-hidden flex flex-col lg:flex-row gap-3"
      >
        {/* Invoice Panel ("فاتورة المبيعات") - physically on the LEFT */}
        <aside
          dir="rtl"
          onClick={() => kbNav.setFocusZone('invoice')}
          className={`lg:order-1 order-2 w-full lg:w-[350px] xl:w-[390px] lg:shrink-0 min-h-[300px] lg:min-h-0 bg-[#0d152a] border rounded-2xl flex flex-col overflow-hidden shadow-xl transition-colors ${
            kbNav.focusZone === 'invoice' ? 'border-blue-500/80' : 'border-blue-900/60'
          }`}
        >
          <div className="px-4 py-3 bg-gradient-to-l from-blue-600 to-blue-800 flex items-center justify-between shrink-0">
            <h2 className="text-base font-extrabold text-white flex items-center gap-2">
              <ShoppingCart className="w-5 h-5" />
              <span>فاتورة المبيعات</span>
            </h2>
            <span className="text-xs font-bold text-blue-100 font-mono-num">
              {cart.length} أصناف
            </span>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto scroll-clean">
            <table className="w-full text-xs text-right border-separate border-spacing-0">
              <thead className="sticky top-0 z-10 bg-[#131d38] text-slate-300">
                <tr>
                  <th className="py-2.5 px-2 font-semibold border-b border-slate-700/70 w-7">#</th>
                  <th className="py-2.5 px-2 font-semibold border-b border-slate-700/70">المنتج</th>
                  {showColor && <th className="py-2.5 px-1.5 font-semibold border-b border-slate-700/70 text-center">اللون</th>}
                  {showSize && <th className="py-2.5 px-1.5 font-semibold border-b border-slate-700/70 text-center">المقاس</th>}
                  <th className="py-2.5 px-1.5 font-semibold border-b border-slate-700/70 text-center">الكمية</th>
                  <th className="py-2.5 px-2 font-semibold border-b border-slate-700/70 text-left">السعر</th>
                  <th className="py-2.5 px-1.5 border-b border-slate-700/70 w-8" />
                </tr>
              </thead>
              <tbody>
                {cart.length === 0 ? (
                  <tr>
                    <td
                      colSpan={5 + (showColor ? 1 : 0) + (showSize ? 1 : 0)}
                      className="py-16 px-4 text-center text-slate-400"
                    >
                      امسح باركود القطعة أو اضغط على أحد مربعات المنتجات لإضافتها للفاتورة
                    </td>
                  </tr>
                ) : (
                  cart.map((item, idx) => {
                    const isSelected = selectedItem?.product.id === item.product.id;
                    const lineTotal = item.product.sale_price * item.quantity;
                    return (
                      <tr
                        key={item.product.id}
                        onClick={() => setSelectedProductId(item.product.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-600/25' : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-2.5 px-2 text-slate-400 font-mono-num border-b border-slate-800/70">
                          {idx + 1}
                        </td>
                        <td className="py-2.5 px-2 font-bold text-white border-b border-slate-800/70 truncate max-w-[110px]">
                          {item.product.name}
                        </td>
                        {showColor && (
                          <td className="py-2.5 px-1.5 text-center text-slate-300 border-b border-slate-800/70">
                            {item.color || item.product.color || '—'}
                          </td>
                        )}
                        {showSize && (
                          <td className="py-2.5 px-1.5 text-center text-slate-200 font-mono-num border-b border-slate-800/70">
                            {item.size || item.product.size || '—'}
                          </td>
                        )}
                        <td className="py-2.5 px-1.5 text-center font-bold text-white font-mono-num border-b border-slate-800/70">
                          {formatReceiptQty(item.quantity)}
                        </td>
                        <td className="py-2.5 px-2 text-left font-bold text-amber-400 font-mono-num border-b border-slate-800/70 whitespace-nowrap">
                          {formatReceiptAmount(lineTotal)} {currency}
                        </td>
                        <td
                          className="py-2.5 px-1.5 text-center border-b border-slate-800/70"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => removeItem(item.product.id)}
                            className="w-5 h-5 rounded-full bg-red-600/80 hover:bg-red-500 text-white flex items-center justify-center cursor-pointer"
                            title="حذف"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="p-3.5 border-t border-slate-800/80 space-y-2.5 bg-[#090f20] shrink-0">
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>المجموع الفرعي:</span>
              <span className="font-mono-num font-bold text-white">
                {subtotal.toFixed(2)} {currency}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs text-slate-300">
              <span>طريقة الدفع (F6):</span>
              <span className="font-bold text-emerald-400">{paymentMethod}</span>
            </div>
            {heldInvoices.length > 0 && (
              <button
                type="button"
                onClick={() => setShowHeldModal(true)}
                className="w-full py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-amber-300 text-xs font-semibold cursor-pointer"
              >
                الفواتير المعلقة ({heldInvoices.length}) — F4 للاسترجاع / F9 للقائمة
              </button>
            )}
            <div className="rounded-xl bg-gradient-to-l from-purple-700 via-indigo-700 to-blue-700 px-3.5 py-2.5 flex items-center justify-between shadow-lg">
              <span className="text-sm font-extrabold text-white">المجموع الكلي:</span>
              <span className="text-xl font-black text-amber-300 font-mono-num tabular-nums">
                {subtotal.toFixed(2)} {currency}
              </span>
            </div>
            <button
              type="button"
              data-complete-sale-btn="true"
              disabled={cart.length === 0 || submittingSale}
              onClick={executeCompleteSale}
              className="w-full py-3 rounded-xl bg-gradient-to-l from-emerald-500 to-emerald-700 hover:from-emerald-400 hover:to-emerald-600 disabled:opacity-40 text-white font-black text-base shadow-lg shadow-emerald-900/40 cursor-pointer flex items-center justify-center gap-2"
            >
              <CheckCircle2 className="w-5 h-5" />
              <span>{submittingSale ? 'جاري الحفظ...' : 'إتمام البيع (Enter)'}</span>
            </button>
          </div>
        </aside>

        {/* Categories Strip + Product Cards Grid — expanded in CENTER / RIGHT */}
        <section
          dir="rtl"
          onClick={() => kbNav.setFocusZone('products')}
          className={`lg:order-2 order-1 flex-1 min-w-0 min-h-[260px] lg:min-h-0 flex flex-col gap-3 bg-[#0e1529] border rounded-2xl p-3.5 overflow-hidden transition-colors ${
            kbNav.focusZone === 'products' ? 'border-blue-500/80' : 'border-slate-800/80'
          }`}
        >
          {/* Categories Strip + inline compact search */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1 shrink-0">
            {categories.map((cat) => {
              const active = activeCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setActiveCategory(cat)}
                  className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 flex flex-col items-center gap-1 transition-all cursor-pointer border ${
                    active
                      ? 'bg-gradient-to-b from-blue-500 to-blue-700 border-blue-400 text-white shadow-lg shadow-blue-900/40'
                      : 'bg-[#141e38] border-slate-700/70 text-slate-300 hover:border-blue-500/60 hover:text-white'
                  }`}
                >
                  {cat === 'كل الأقسام' ? <Tag className="w-4 h-4" /> : <Shirt className="w-4 h-4" />}
                  <span>{cat}</span>
                </button>
              );
            })}
            <div className="relative mr-auto min-w-[180px] shrink-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="بحث سريع..."
                className="w-full pr-8 pl-3 py-2 rounded-xl bg-[#090f20] border border-slate-700 text-xs text-white focus:border-blue-500 outline-none"
              />
            </div>
          </div>

          {/* Product Quick-Add Cards Grid (expands into reclaimed bottom space) */}
          <div
            ref={productsGridRef}
            className="flex-1 min-h-0 overflow-y-auto scroll-clean grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3 content-start p-0.5"
          >
            {!showManualProductsInPOS ? (
              <div className="col-span-full py-16 text-center text-sm text-slate-400">
                نافذة المنتجات بدون باركود مخفية من الإعدادات — مرّر باركود القطع عبر القارئ للإضافة للفاتورة.
              </div>
            ) : quickBoxProducts.length === 0 ? (
              <div className="col-span-full py-16 text-center text-sm text-slate-400 space-y-2">
                <Shirt className="w-10 h-10 text-slate-600 mx-auto" />
                <div>لا توجد منتجات بدون باركود في هذا القسم حالياً.</div>
                <div className="text-xs text-slate-500">أضف منتجات الملابس من قسم المنتجات أو امسح باركود القطعة مباشرة.</div>
              </div>
            ) : (
              quickBoxProducts.map((p) => {
                const inCart = cart.find((c) => c.product.id === p.id);
                const isSelected = selectedItem?.product.id === p.id;
                const isNavFocused = kbNav.isItemFocused(p.id);
                const isNavHighlighted = kbNav.isItemHighlighted(p.id);
                const bgImageUrl =
                  visualConfig.tileBgMode === 'product_image' && p.image_url
                    ? p.image_url
                    : visualConfig.tileBgMode === 'custom_image' && visualConfig.tileBgImageUrl
                    ? visualConfig.tileBgImageUrl
                    : '';
                const useBgImage = Boolean(bgImageUrl);
                return (
                  <button
                    key={p.id}
                    type="button"
                    {...kbNav.getItemNavProps(p.id)}
                    onClick={() => {
                      kbNav.setFocusedItemId(p.id);
                      addProductToInvoice(p);
                    }}
                    className={`relative overflow-hidden rounded-2xl border p-3 flex flex-col justify-between gap-2 text-right transition-all cursor-pointer min-h-[144px] ${
                      isNavHighlighted
                        ? 'ring-2 ring-amber-400 border-amber-400 bg-amber-950/25'
                        : isNavFocused
                        ? 'ring-2 ring-blue-400 border-blue-400 bg-blue-900/40'
                        : isSelected
                        ? 'bg-gradient-to-b from-blue-900/50 to-[#111b35] border-blue-400 shadow-lg shadow-blue-900/30'
                        : inCart
                        ? 'bg-emerald-950/35 border-emerald-500/70'
                        : 'bg-[#141e38] border-slate-700/70 hover:border-blue-500/80'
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
                    {visualConfig.tileBgMode !== 'product_image' ? (
                      <div className="relative z-10 w-full h-20 rounded-xl bg-[#0b1224] flex items-center justify-center overflow-hidden">
                        {p.image_url ? (
                          <img src={p.image_url} alt={p.name} className="w-full h-full object-cover" />
                        ) : (
                          <Shirt className="w-10 h-10 text-blue-300/80" />
                        )}
                        {inCart && (
                          <span className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold font-mono-num">
                            ×{formatReceiptQty(inCart.quantity)}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="relative z-10 flex items-start justify-end w-full">
                        {inCart && (
                          <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold font-mono-num shadow">
                            ×{formatReceiptQty(inCart.quantity)}
                          </span>
                        )}
                      </div>
                    )}
                    <div className="relative z-10 space-y-1 w-full">
                      <div className={`text-xs font-extrabold text-white truncate ${useBgImage ? 'drop-shadow' : ''}`}>{p.name}</div>
                      {(showColor || showSize) && (p.color || p.size) && (
                        <div className="flex items-center gap-1.5 text-[10px] text-slate-300 truncate">
                          {showColor && p.color && <span>{p.color}</span>}
                          {showColor && showSize && p.color && p.size && <span>·</span>}
                          {showSize && p.size && <span className="font-mono-num">{p.size}</span>}
                        </div>
                      )}
                      <div className="flex items-center justify-between pt-1">
                        <span className={`text-sm font-black text-amber-400 font-mono-num ${useBgImage ? 'drop-shadow' : ''}`}>
                          {formatReceiptAmount(p.sale_price)} {currency}
                        </span>
                        <Barcode className="w-3.5 h-3.5 text-slate-400" />
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>
      </div>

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
                        if (res.ok) setStatusNotice(res.message);
                        else setBarcodeAlert(res.message);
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
                  <div className="min-w-0">
                    <div className="font-semibold text-white truncate">{it.product.name}</div>
                    {(showColor || showSize) && (it.color || it.size) && (
                      <div className="text-[10px] text-slate-400">
                        {[showColor ? it.color : '', showSize ? it.size : ''].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </div>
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
                  {formatReceiptAmount(subtotal)} {currency}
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

      {receiptSale && (
        <ReceiptModal sale={receiptSale} settings={settings} onClose={() => setReceiptSale(null)} />
      )}
    </div>
  );
};
