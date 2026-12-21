import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  CheckCircle2,
  Maximize2,
  Minimize2,
  Minus,
  PauseCircle,
  Pill,
  PlayCircle,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, NetworkOfflineError } from '../../core/api';
import { isWithinOfflineGrace } from '../../core/offlineDb';
import {
  deleteOfflinePharmacyHeldInvoice,
  enqueueOfflinePharmacySale,
  getOfflinePharmacyHeldInvoices,
  pendingPharmacySaleToRecord,
  saveOfflinePharmacyHeldInvoice,
} from '../../core/pharmacyOfflineDb';
import type { HeldInvoice, LicenseInfo, PharmacyDrug, Sale, StoreSettings } from '../../core/types';
import { resolveBarcodeCandidates, useBarcodeScanner } from '../../core/useBarcodeScanner';
import { useCashierKeyboardNav } from '../../core/useCashierKeyboardNav';
import { ReceiptModal } from '../food/ReceiptModal';
import { buildThermalReceiptHtml, formatReceiptAmount, formatReceiptQty } from '../food/thermalReceipt';

export interface PharmacyCartItem {
  drug: PharmacyDrug;
  quantity: number;
}

export type PharmacyPaymentMethod = 'نقدي' | 'خدمات مصرفية';

interface PharmacyCashierPOSProps {
  storeId: number;
  drugs: PharmacyDrug[];
  settings: StoreSettings | null;
  license: LicenseInfo | null;
  isOnline: boolean;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onSaleCompleted: (items: Array<{ drugId: number; quantity: number }>, offlineQueued: boolean) => void;
  onReturnCompleted?: () => void;
}

const MIN_GRID_SLOTS = 16;

export const PharmacyCashierPOS: React.FC<PharmacyCashierPOSProps> = ({
  storeId,
  drugs,
  settings,
  license,
  isOnline,
  isFullscreen,
  onToggleFullscreen,
  onSaleCompleted,
  onReturnCompleted,
}) => {
  const [cart, setCart] = useState<PharmacyCartItem[]>([]);
  const [selectedDrugId, setSelectedDrugId] = useState<number | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PharmacyPaymentMethod>('نقدي');
  const [returnCondition, setReturnCondition] = useState<'valid' | 'damaged'>('valid');
  const [returningBusy, setReturningBusy] = useState(false);

  const [barcodeAlert, setBarcodeAlert] = useState<string | null>(null);
  const [expiryWarning, setExpiryWarning] = useState<string | null>(null);
  const [printAlert, setPrintAlert] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [submittingSale, setSubmittingSale] = useState(false);

  const [heldInvoices, setHeldInvoices] = useState<HeldInvoice[]>([]);
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [receiptSale, setReceiptSale] = useState<Sale | null>(null);
  const [lastCompletedSale, setLastCompletedSale] = useState<Sale | null>(null);

  const submittingRef = useRef<boolean>(false);
  const returningRef = useRef<boolean>(false);
  const ctrlSoloRef = useRef<boolean>(false);
  const activeCartTxIdRef = useRef<string>(crypto.randomUUID());
  const preBurstQtyRef = useRef<{ drugId: number; qty: number; at: number } | null>(null);
  const drugGridRef = useRef<HTMLDivElement>(null);

  const currency = settings?.currency || 'د.ل';
  const autoPrintEnabled = settings?.auto_print_enabled !== 0;

  const loadHeldInvoices = useCallback(async () => {
    const offlineHeld = await getOfflinePharmacyHeldInvoices(storeId);
    if (!isOnline) {
      setHeldInvoices(offlineHeld);
      return;
    }
    try {
      const remoteHeld = await apiRequest<HeldInvoice[]>('/api/pharmacy/held-invoices');
      setHeldInvoices([...remoteHeld, ...offlineHeld]);
    } catch {
      setHeldInvoices(offlineHeld);
    }
  }, [storeId, isOnline]);

  useEffect(() => {
    loadHeldInvoices();
  }, [loadHeldInvoices]);

  const reportPrintFailureEvent = useCallback(async (invoiceNumber: string, reason: string) => {
    try {
      await apiRequest('/api/pharmacy/notifications/event', {
        method: 'POST',
        body: JSON.stringify({
          category: 'print_failed',
          title: `تعذر طباعة فاتورة الصيدلية ${invoiceNumber}`,
          message: reason,
          severity: 'danger',
          targetTab: 'invoices',
        }),
      });
    } catch {
      // Ignore while offline
    }
  }, []);

  const addDrugToInvoice = useCallback(
    (drug: PharmacyDrug) => {
      setBarcodeAlert(null);
      setExpiryWarning(null);
      setStatusNotice(null);

      // Strictly block expired or empty valid stock
      if (drug.valid_stock_qty <= 0) {
        if (drug.expired_stock_qty > 0) {
          setBarcodeAlert(`يُمنع بيع الدواء (${drug.name}) لأن التشغيلات المتوفرة منتهية الصلاحية!`);
        } else {
          setBarcodeAlert(`الدواء (${drug.name}) غير متوفر حالياً في المخزون (الرصيد الصالح = 0).`);
        }
        return;
      }

      const existingInCart = cart.find((c) => c.drug.id === drug.id);
      const targetQty = Number(((existingInCart?.quantity || 0) + 1).toFixed(3));
      if (targetQty > drug.valid_stock_qty) {
        setBarcodeAlert(
          `الكمية الصالحة المتوفرة من الدواء (${drug.name}) هي (${drug.valid_stock_qty}) فقط ولا تكفي للكمية المطلوبة (${targetQty}).`
        );
        return;
      }

      if (drug.nearest_expiry_date) {
        const diffDays = Math.floor(
          (Date.parse(`${drug.nearest_expiry_date}T00:00:00Z`) - Date.now()) / 86_400_000
        );
        if (diffDays >= 0 && diffDays <= 30) {
          setExpiryWarning(
            `تنبيه صلاحية: أقرب تشغيلة للدواء (${drug.name}) تنتهي خلال ${diffDays} يوم (${drug.nearest_expiry_date}).`
          );
        }
      }

      setCart((prev) => {
        if (prev.length === 0) {
          activeCartTxIdRef.current = crypto.randomUUID();
        }
        const idx = prev.findIndex((item) => item.drug.id === drug.id);
        if (idx >= 0) {
          const updated = [...prev];
          updated[idx] = {
            ...updated[idx],
            quantity: Number((updated[idx].quantity + 1).toFixed(3)),
          };
          return updated;
        }
        return [...prev, { drug, quantity: 1 }];
      });
      setSelectedDrugId(drug.id);
    },
    [cart]
  );

  const processScannedCode = useCallback(
    (rawCode: string): boolean => {
      const raw = rawCode.trim();
      if (!raw) return false;

      const candidates = resolveBarcodeCandidates(raw, settings?.barcode_prefix);
      const exactBarcodeMatch = drugs.find((d) =>
        candidates.some(
          (code) => d.primary_barcode === code || d.barcodes.some((b) => b === code)
        )
      );

      if (exactBarcodeMatch) {
        addDrugToInvoice(exactBarcodeMatch);
        return true;
      }

      setBarcodeAlert(`الباركود (${raw}) غير مسجل في قائمة الأدوية.`);
      return false;
    },
    [drugs, settings?.barcode_prefix, addDrugToInvoice]
  );

  const handleScannerBurstDetected = useCallback(() => {
    const snap = preBurstQtyRef.current;
    if (!snap) return;
    if (Date.now() - snap.at <= 300) {
      setCart((prev) =>
        prev.map((item) => (item.drug.id === snap.drugId ? { ...item, quantity: snap.qty } : item))
      );
    }
    preBurstQtyRef.current = null;
  }, []);

  // Global headless USB HID barcode scanner
  useBarcodeScanner({
    enabled: !showHeldModal && !receiptSale,
    onScan: (code) => {
      preBurstQtyRef.current = null;
      processScannedCode(code);
    },
    onBurstDetected: handleScannerBurstDetected,
    barcodePrefix: settings?.barcode_prefix,
  });

  const updateItemQuantity = (drugId: number, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.drug.id !== drugId) return item;
          const nextQty = Number((item.quantity + delta).toFixed(3));
          if (delta > 0 && nextQty > item.drug.valid_stock_qty) {
            setBarcodeAlert(
              `الكمية الصالحة المتوفرة من (${item.drug.name}) هي (${item.drug.valid_stock_qty}) فقط.`
            );
            return item;
          }
          return { ...item, quantity: nextQty };
        })
        .filter((item) => item.quantity > 0)
    );
  };

  const setItemQuantityExact = (drugId: number, qty: number) => {
    if (!Number.isFinite(qty) || qty <= 0) return;
    setCart((prev) =>
      prev.map((item) => {
        if (item.drug.id !== drugId) return item;
        if (qty > item.drug.valid_stock_qty) {
          setBarcodeAlert(
            `الكمية الصالحة المتوفرة من (${item.drug.name}) هي (${item.drug.valid_stock_qty}) فقط.`
          );
          return item;
        }
        return { ...item, quantity: qty };
      })
    );
  };

  const removeItem = (drugId: number) => {
    setCart((prev) => prev.filter((item) => item.drug.id !== drugId));
    if (selectedDrugId === drugId) {
      setSelectedDrugId(null);
    }
  };

  const invoiceTotal = useMemo(
    () => Number(cart.reduce((sum, item) => sum + item.drug.sale_price * item.quantity, 0).toFixed(2)),
    [cart]
  );

  const totalUnitsCount = useMemo(
    () => Number(cart.reduce((sum, item) => sum + item.quantity, 0).toFixed(3)),
    [cart]
  );

  const selectedItem = useMemo(
    () => cart.find((c) => c.drug.id === selectedDrugId) ?? cart[cart.length - 1] ?? null,
    [cart, selectedDrugId]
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

        setPrintAlert(
          `تم حفظ الفاتورة (${sale.invoice_number}) في قاعدة البيانات بنجاح، لكن الطابعة غير متصلة بالطباعة المباشرة في وضع المتصفح. يمكنك إعادة الطباعة من زر "إعادة طباعة آخر فاتورة" أو سجل الفواتير.`
        );
      } catch {
        const errMsg = `تم حفظ الفاتورة (${sale.invoice_number}) بنجاح، لكن حدث خطأ أثناء الطباعة أو الطابعة غير متصلة. يمكنك إعادة الطباعة لاحقاً.`;
        setPrintAlert(errMsg);
        reportPrintFailureEvent(sale.invoice_number, 'خطأ غير متوقع أثناء الطباعة المباشرة');
      }
    },
    [settings, reportPrintFailureEvent]
  );

  const resetCashierForNextSale = useCallback(() => {
    activeCartTxIdRef.current = crypto.randomUUID();
    setCart([]);
    setSelectedDrugId(null);
    setBarcodeAlert(null);
    setExpiryWarning(null);
  }, []);

  // Fast In-Cashier Return (triggered by solo Ctrl tap or manual button, no popup)
  const executeFastReturnSelectedItem = useCallback(async () => {
    if (!selectedItem || returningRef.current || submittingRef.current) return;
    if (!isOnline) {
      setBarcodeAlert('المرتجع السريع يتطلب الاتصال بالخادم المركزي للتحقق من الفواتير وصلاحية التشغيلات ورصيد الدرج.');
      return;
    }

    returningRef.current = true;
    setReturningBusy(true);
    setBarcodeAlert(null);
    setStatusNotice(null);

    try {
      const res = await apiRequest<{
        returnRecord: { return_number: string };
        totalRefund: number;
      }>('/api/pharmacy/returns', {
        method: 'POST',
        body: JSON.stringify({
          itemId: selectedItem.drug.id,
          quantity: selectedItem.quantity,
          itemCondition: returnCondition,
          clientTxId: crypto.randomUUID(),
        }),
      });

      const returnedDrugId = selectedItem.drug.id;
      const returnedName = selectedItem.drug.name;
      const returnedQty = selectedItem.quantity;

      setCart((prev) => prev.filter((item) => item.drug.id !== returnedDrugId));
      setSelectedDrugId(null);
      setStatusNotice(
        `تم تنفيذ مرتجع الصيدلية (${res.returnRecord?.return_number || ''}) للدواء ${returnedName} (${formatReceiptQty(returnedQty)}) واسترداد ${Number(res.totalRefund).toFixed(2)} ${currency} نقداً.`
      );
      onReturnCompleted?.();
    } catch (err) {
      setBarcodeAlert(err instanceof Error ? err.message : 'تعذر تنفيذ مرتجع الصيدلية.');
    } finally {
      returningRef.current = false;
      setReturningBusy(false);
    }
  }, [selectedItem, isOnline, returnCondition, currency, onReturnCompleted]);

  const executeCompleteSale = useCallback(async () => {
    if (cart.length === 0 || submittingRef.current) return;
    submittingRef.current = true;
    setSubmittingSale(true);
    setBarcodeAlert(null);
    setPrintAlert(null);

    const clientTxId = activeCartTxIdRef.current;
    const saleItemsPayload = cart.map((c) => ({
      drugId: c.drug.id,
      quantity: c.quantity,
    }));

    try {
      if (!isOnline) {
        throw new NetworkOfflineError();
      }
      const sale = await apiRequest<Sale>('/api/pharmacy/sales', {
        method: 'POST',
        body: JSON.stringify({
          clientTxId,
          items: saleItemsPayload,
          paymentMethod,
        }),
      });

      resetCashierForNextSale();
      setShowConfirmModal(false);
      setLastCompletedSale(sale);
      setStatusNotice(
        autoPrintEnabled
          ? `تم صرف وحفظ الفاتورة ${sale.invoice_number} (${paymentMethod}) بنظام FEFO وتحديث التشغيلات بنجاح.`
          : `تم صرف وحفظ الفاتورة ${sale.invoice_number} (${paymentMethod}) بنجاح — الطباعة التلقائية غير مفعّلة.`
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
        const offlineInvNo = `PH-OFF-${Date.now().toString().slice(-6)}`;
        const pending = {
          clientTxId,
          storeId,
          offlineInvoiceNumber: offlineInvNo,
          items: cart.map((c) => ({
            drugId: c.drug.id,
            drugName: c.drug.name,
            quantity: c.quantity,
            unitPrice: c.drug.sale_price,
            lineTotal: Number((c.drug.sale_price * c.quantity).toFixed(2)),
          })),
          totalAmount: invoiceTotal,
          paymentMethod,
          createdAt: new Date().toISOString(),
        };
        await enqueueOfflinePharmacySale(pending);
        const offlineSaleRecord = pendingPharmacySaleToRecord(pending);

        resetCashierForNextSale();
        setShowConfirmModal(false);
        setLastCompletedSale(offlineSaleRecord);
        setStatusNotice(
          autoPrintEnabled
            ? `تم حفظ فاتورة الصيدلية ${offlineInvNo} (${paymentMethod}) محلياً وستتم المزامنة تلقائياً عند عودة الإنترنت.`
            : `تم حفظ فاتورة الصيدلية ${offlineInvNo} (${paymentMethod}) محلياً دون طباعة تلقائية.`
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
    isOnline,
    paymentMethod,
    autoPrintEnabled,
    onSaleCompleted,
    printDirectToThermalPrinter,
    resetCashierForNextSale,
    license,
    storeId,
    invoiceTotal,
  ]);

  const handleHoldInvoice = async () => {
    if (cart.length === 0) return;
    const label = `فاتورة معلقة (${new Date().toLocaleTimeString('ar-LY', { hour: '2-digit', minute: '2-digit' })})`;
    const serialized = JSON.stringify(
      cart.map((c) => ({ drugId: c.drug.id, quantity: c.quantity }))
    );

    if (isOnline) {
      try {
        await apiRequest('/api/pharmacy/held-invoices', {
          method: 'POST',
          body: JSON.stringify({ label, items: JSON.parse(serialized), totalAmount: invoiceTotal }),
        });
      } catch {
        await saveOfflinePharmacyHeldInvoice(storeId, {
          id: `ph_held_${Date.now()}`,
          label,
          items_json: serialized,
          total_amount: invoiceTotal,
          created_at: new Date().toISOString(),
          isOffline: true,
        });
      }
    } else {
      await saveOfflinePharmacyHeldInvoice(storeId, {
        id: `ph_held_${Date.now()}`,
        label,
        items_json: serialized,
        total_amount: invoiceTotal,
        created_at: new Date().toISOString(),
        isOffline: true,
      });
    }

    activeCartTxIdRef.current = crypto.randomUUID();
    setCart([]);
    setSelectedDrugId(null);
    setStatusNotice('تم تعليق فاتورة الصيدلية بنجاح.');
    await loadHeldInvoices();
  };

  const handleRecallHeldInvoice = async (held: HeldInvoice) => {
    try {
      const parsed = JSON.parse(held.items_json) as Array<{ drugId: number; quantity: number }>;
      const restored: PharmacyCartItem[] = [];
      for (const line of parsed) {
        const dr = drugs.find((d) => d.id === line.drugId);
        if (dr && dr.valid_stock_qty >= line.quantity) {
          restored.push({ drug: dr, quantity: line.quantity });
        }
      }
      activeCartTxIdRef.current = crypto.randomUUID();
      setCart(restored);
      setSelectedDrugId(restored[0]?.drug.id ?? null);
      if (held.isOffline || typeof held.id === 'string') {
        await deleteOfflinePharmacyHeldInvoice(held.id);
      } else if (isOnline) {
        await apiRequest(`/api/pharmacy/held-invoices/${held.id}`, { method: 'DELETE' });
      }
      setShowHeldModal(false);
      await loadHeldInvoices();
    } catch {
      setBarcodeAlert('تعذر استرجاع الفاتورة المعلقة.');
    }
  };

  // Keyboard shortcuts: Backspace delete last item, 1-9 qty active item, F4 hold invoice, F6 payment toggle, F9 held list, F/ESC fullscreen, Enter complete sale, solo Ctrl tap fast return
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

      // Backspace: prevent browser back navigation & remove last added drug in current invoice only
      if (e.key === 'Backspace' && !isTypingInInput) {
        e.preventDefault();
        if (!receiptSale && !showHeldModal && cart.length > 0) {
          preBurstQtyRef.current = null;
          setCart((prev) => {
            if (prev.length === 0) return prev;
            const next = prev.slice(0, -1);
            setSelectedDrugId(next[next.length - 1]?.drug.id ?? null);
            return next;
          });
        }
        return;
      }

      // Digits 1-9: immediately update quantity of active drug (0 ignored; never exceed valid stock)
      if (!isTypingInInput && !receiptSale && !showHeldModal && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const digit = mapDigit(e.key);
        if (digit !== null) {
          if (digit >= 1 && selectedItem) {
            if (digit > selectedItem.drug.valid_stock_qty) {
              setBarcodeAlert(
                `الكمية الصالحة المتوفرة من (${selectedItem.drug.name}) هي (${selectedItem.drug.valid_stock_qty}) فقط.`
              );
              return;
            }
            preBurstQtyRef.current = {
              drugId: selectedItem.drug.id,
              qty: selectedItem.quantity,
              at: Date.now(),
            };
            setCart((prev) =>
              prev.map((item) =>
                item.drug.id === selectedItem.drug.id ? { ...item, quantity: digit } : item
              )
            );
          }
          return;
        }
      }

      // F4: Hold current invoice and open fresh empty invoice
      if (e.key === 'F4' && !receiptSale && !showHeldModal) {
        e.preventDefault();
        handleHoldInvoice();
        return;
      }

      // F6: Toggle payment method
      if (e.key === 'F6' && !receiptSale && !showHeldModal) {
        e.preventDefault();
        setPaymentMethod((prev) => (prev === 'نقدي' ? 'خدمات مصرفية' : 'نقدي'));
        return;
      }

      // F9: Toggle held invoices modal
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

      if (!isTypingInInput && !showHeldModal && !receiptSale && !showConfirmModal) {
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
        if (!isTypingInInput && !showHeldModal && !receiptSale && selectedItem) {
          e.preventDefault();
          executeFastReturnSelectedItem();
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
    showHeldModal,
    showConfirmModal,
    isFullscreen,
    onToggleFullscreen,
    cart.length,
    receiptSale,
    executeCompleteSale,
    selectedItem,
    executeFastReturnSelectedItem,
    handleHoldInvoice,
  ]);

  const navDrugIds = useMemo(() => cart.map((c) => c.drug.id), [cart]);
  const kbNav = useCashierKeyboardNav({
    enabled: !receiptSale && !showHeldModal && !showConfirmModal,
    itemIds: navDrugIds,
    containerRef: drugGridRef,
    initialZone: 'invoice',
  });

  const totalSlots = Math.max(MIN_GRID_SLOTS, Math.ceil(cart.length / 8) * 8);
  const gridSlots = useMemo(
    () => Array.from({ length: totalSlots }, (_, idx) => cart[idx] ?? null),
    [totalSlots, cart]
  );

  return (
    <div className="h-full min-h-0 flex flex-col gap-2.5 select-none">
      {/* Compact Top Utility Row */}
      <div className="shrink-0 bg-[#111827] border border-slate-800 rounded-xl px-4 py-2 flex items-center justify-between gap-3 flex-nowrap overflow-x-auto">
        <div className="flex items-center gap-2 shrink-0 flex-nowrap">
          <div className="flex items-center gap-1.5 text-xs text-slate-300 whitespace-nowrap pl-2">
            <Barcode className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>قارئ الباركود USB نشط تلقائياً (صرف FEFO)</span>
          </div>

          <button
            type="button"
            disabled={!lastCompletedSale || submittingSale}
            onClick={(e) => {
              e.currentTarget.blur();
              if (lastCompletedSale) {
                setReceiptSale(lastCompletedSale);
              }
            }}
            className="flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-blue-300 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>إعادة طباعة آخر فاتورة</span>
          </button>

          <button
            type="button"
            disabled={cart.length === 0}
            onClick={(e) => {
              e.currentTarget.blur();
              handleHoldInvoice();
            }}
            className="flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            <PauseCircle className="w-3.5 h-3.5 text-amber-400" />
            <span>تعليق الفاتورة</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              setShowHeldModal(true);
            }}
            className="flex items-center gap-1.5 py-1.5 px-3 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 text-xs whitespace-nowrap shrink-0 cursor-pointer"
          >
            <PlayCircle className="w-3.5 h-3.5 text-blue-400" />
            <span>المعلقة ({heldInvoices.length})</span>
          </button>

          {/* Fast In-Cashier Return (Solo Ctrl tap) */}
          <div className="flex items-center gap-1 bg-[#0B1120] border border-slate-700 rounded-lg p-0.5 shrink-0">
            <button
              type="button"
              disabled={!selectedItem || returningBusy}
              onClick={(e) => {
                e.currentTarget.blur();
                executeFastReturnSelectedItem();
              }}
              className="flex items-center gap-1 py-1 px-2 rounded bg-amber-600/20 hover:bg-amber-600/30 disabled:opacity-40 text-amber-300 text-[11px] font-semibold whitespace-nowrap cursor-pointer"
              title="حدد الدواء ثم اضغط Ctrl لتنفيذ مرتجع نقدي مباشر"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{returningBusy ? 'جاري...' : 'مرتجع (Ctrl)'}</span>
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                setReturnCondition((c) => (c === 'valid' ? 'damaged' : 'valid'));
              }}
              className={`px-2 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                returnCondition === 'damaged'
                  ? 'bg-red-950/70 text-red-300'
                  : 'text-emerald-300 hover:bg-slate-800'
              }`}
              title="تبديل حالة المرتجع: سليم / تالف"
            >
              {returnCondition === 'valid' ? 'سليم' : 'تالف'}
            </button>
          </div>

          {cart.length > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                resetCashierForNextSale();
              }}
              className="py-1.5 px-2.5 rounded-lg text-xs text-red-400 hover:bg-red-950/50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              تفريغ الفاتورة
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.currentTarget.blur();
            onToggleFullscreen();
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
          title="وضع الكاشير الكامل (F / ESC)"
        >
          {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          <span>{isFullscreen ? 'إنهاء الشاشة الكاملة (ESC)' : 'وضع الكاشير الكامل (F)'}</span>
        </button>
      </div>

      {/* Alerts */}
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

      {expiryWarning && (
        <div className="shrink-0 px-4 py-2 rounded-xl bg-amber-950/70 border border-amber-700/80 text-amber-200 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{expiryWarning}</span>
          </div>
          <button type="button" onClick={() => setExpiryWarning(null)} className="text-amber-300 hover:text-white cursor-pointer">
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
                className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold cursor-pointer"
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
        <div className="shrink-0 px-4 py-2 rounded-xl bg-emerald-950/60 border border-emerald-800 text-emerald-300 text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{statusNotice}</span>
          </div>
          <button type="button" onClick={() => setStatusNotice(null)} className="text-emerald-300 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 1. Full-Width Pharmacy Invoice Table with Sticky Header */}
      <section className="flex-[1.15] min-h-0 w-full bg-[#111827] border border-slate-800 rounded-xl flex flex-col overflow-hidden">
        <div className="px-4 py-2 border-b border-slate-800 flex items-center justify-between shrink-0">
          <h2 className="font-bold text-white text-sm">جدول الأدوية في الفاتورة</h2>
          <span className="text-xs text-slate-400 font-mono-num tabular-nums">
            {cart.length} أصناف · {formatReceiptQty(totalUnitsCount)} عبوة
          </span>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto scroll-clean bg-[#0B1120]">
          {cart.length === 0 ? (
            <div className="h-full min-h-[140px] flex items-center justify-center p-6 text-center text-sm text-slate-400">
              امسح باركود الدواء عبر قارئ USB مباشرة للصرف التلقائي بنظام FEFO
            </div>
          ) : (
            <table className="w-full text-sm text-right border-separate border-spacing-0">
              <thead className="bg-[#0F172A] text-slate-300 text-xs sticky top-0 z-20">
                <tr>
                  <th className="py-2.5 px-4 font-semibold border-b border-slate-700">اسم الدواء</th>
                  <th className="py-2.5 px-3 font-semibold text-center border-b border-slate-700">السعر</th>
                  <th className="py-2.5 px-3 font-semibold text-center border-b border-slate-700">العدد / الكمية</th>
                  <th className="py-2.5 px-3 font-semibold text-center border-b border-slate-700">تاريخ الانتهاء</th>
                  <th className="py-2.5 px-4 font-semibold text-left border-b border-slate-700">الإجمالي</th>
                  <th className="py-2.5 px-3 font-semibold text-center w-14 border-b border-slate-700">حذف</th>
                </tr>
              </thead>
              <tbody>
                {cart.map((item) => {
                  const isSelected = selectedItem?.drug.id === item.drug.id;
                  const lineTotal = item.drug.sale_price * item.quantity;
                  const expiryText = item.drug.nearest_expiry_date || '-';
                  return (
                    <tr
                      key={item.drug.id}
                      onClick={() => setSelectedDrugId(item.drug.id)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-blue-950/50' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="py-2 px-4 font-semibold text-white border-b border-slate-800/80">
                        {item.drug.name}
                        {item.drug.concentration && (
                          <span className="text-xs font-normal text-slate-400 mr-2">
                            ({item.drug.concentration})
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-center font-mono-num tabular-nums text-slate-200 whitespace-nowrap border-b border-slate-800/80">
                        {formatReceiptAmount(item.drug.sale_price)} {currency}
                      </td>
                      <td className="py-2 px-3 border-b border-slate-800/80" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.currentTarget.blur();
                              updateItemQuantity(item.drug.id, 1);
                            }}
                            className="w-7 h-7 rounded bg-blue-600 hover:bg-blue-500 text-white font-bold flex items-center justify-center cursor-pointer"
                            title="زيادة"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min={0.1}
                            step="any"
                            value={item.quantity}
                            onChange={(e) => setItemQuantityExact(item.drug.id, Number(e.target.value))}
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
                              updateItemQuantity(item.drug.id, -1);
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
                      <td className="py-2 px-4 text-left font-bold text-emerald-400 font-mono-num tabular-nums whitespace-nowrap border-b border-slate-800/80">
                        {formatReceiptAmount(lineTotal)} {currency}
                      </td>
                      <td className="py-2 px-3 text-center border-b border-slate-800/80" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.currentTarget.blur();
                            removeItem(item.drug.id);
                          }}
                          className="p-1.5 rounded text-slate-400 hover:text-red-400 hover:bg-red-950/50 cursor-pointer"
                          title="حذف الدواء"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* 2. Compact Narrower Drug Boxes Directly Below Table */}
      <section className="flex-[0.85] min-h-0 w-full bg-[#111827] border border-slate-800 rounded-xl p-3 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between mb-2 shrink-0">
          <h2 className="text-xs font-bold text-slate-300">مربعات الأدوية المصروفة</h2>
          <span className="text-[11px] text-slate-400">
            تمتلئ بالتتابع عند مسح الباركود وتزداد الكمية عند التكرار (FEFO)
          </span>
        </div>

        <div
          ref={drugGridRef}
          onClick={() => kbNav.setFocusZone('products')}
          className="flex-1 min-h-0 overflow-y-auto scroll-clean grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8 gap-2 content-start"
        >
          {gridSlots.map((slot, index) => {
            if (!slot) {
              return (
                <div
                  key={`empty-drug-slot-${index}`}
                  className="h-20 rounded-lg border border-dashed border-slate-800 bg-[#0B1120]/70 flex items-center justify-center"
                >
                  <span className="text-[11px] text-slate-600 font-mono-num">{index + 1}</span>
                </div>
              );
            }

            const isSelected = selectedItem?.drug.id === slot.drug.id;
            const isNavFocused = kbNav.isItemFocused(slot.drug.id);
            const isNavHighlighted = kbNav.isItemHighlighted(slot.drug.id);

            return (
              <div
                key={slot.drug.id}
                {...kbNav.getItemNavProps(slot.drug.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  kbNav.setFocusedItemId(slot.drug.id);
                  setSelectedDrugId(slot.drug.id);
                }}
                className={`h-20 rounded-lg border p-2 flex flex-col justify-between transition-colors cursor-pointer ${
                  isNavHighlighted
                    ? 'ring-2 ring-amber-400 border-amber-400 bg-amber-950/25'
                    : isNavFocused
                    ? 'ring-2 ring-blue-400 border-blue-400 bg-blue-950/70'
                    : isSelected
                    ? 'bg-blue-950/60 border-blue-500'
                    : 'bg-[#0F172A] border-slate-700 hover:border-blue-500/70'
                }`}
              >
                <div className="flex items-start justify-between gap-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Pill className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="text-[11px] font-bold text-white truncate" title={slot.drug.name}>
                      {slot.drug.name}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.currentTarget.blur();
                      removeItem(slot.drug.id);
                    }}
                    className="text-slate-500 hover:text-red-400 cursor-pointer shrink-0"
                    title="حذف"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>

                <div className="flex items-center justify-between pt-1 border-t border-slate-800">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.currentTarget.blur();
                      updateItemQuantity(slot.drug.id, 1);
                    }}
                    className="w-5 h-5 rounded bg-blue-600 hover:bg-blue-500 text-white flex items-center justify-center cursor-pointer"
                    title="زيادة"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <span className="text-xs font-bold text-white font-mono-num tabular-nums">
                    {formatReceiptQty(slot.quantity)}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.currentTarget.blur();
                      updateItemQuantity(slot.drug.id, -1);
                    }}
                    className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center justify-center cursor-pointer"
                    title="إنقاص"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Fixed Single Horizontal Row Bottom Bar */}
      <div className="shrink-0 bg-[#111827] border border-slate-800 rounded-xl px-4 py-2.5 flex items-center justify-between gap-4 flex-nowrap overflow-x-auto">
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
            {submittingSale ? 'جاري الصرف...' : 'إتمام البيع (Enter)'}
          </button>
        </div>
      </div>

      {/* Held Invoices Modal */}
      {showHeldModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-[#111827] border border-slate-700 rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white">فواتير الصيدلية المعلقة</h3>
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
                      onClick={() => handleRecallHeldInvoice(h)}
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
          <div className="w-full max-w-md bg-[#111827] border border-emerald-500/60 rounded-2xl p-5 space-y-4 shadow-2xl">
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
                  key={it.drug.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#0B1120] border border-slate-800 text-xs"
                >
                  <div className="font-semibold text-white truncate">{it.drug.name}</div>
                  <div className="text-left shrink-0 font-mono-num">
                    <span className="text-slate-400">×{formatReceiptQty(it.quantity)}</span>
                    <span className="text-emerald-300 font-bold mr-2">
                      {formatReceiptAmount(it.drug.sale_price * it.quantity)} {currency}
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

      {receiptSale && (
        <ReceiptModal sale={receiptSale} settings={settings} onClose={() => setReceiptSale(null)} />
      )}
    </div>
  );
};
