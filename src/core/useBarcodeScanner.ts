import { useEffect, useRef } from 'react';

export interface UseBarcodeScannerOptions {
  enabled: boolean;
  onScan: (code: string) => void;
  /** Fired when rapid HID burst input (>=2 chars within 65ms) is detected so numeric qty shortcuts can roll back */
  onBurstDetected?: () => void;
  /** Optional input element dedicated to barcode capture (e.g. inside product form modal) */
  primaryInputRef?: React.RefObject<HTMLInputElement | null>;
  /** Optional prefix configured in StoreSettings */
  barcodePrefix?: string;
  /** When true, skips capturing inside INPUT/TEXTAREA/SELECT elements */
  ignoreOtherInputs?: boolean;
}

/**
 * Normalizes a scanned barcode string against an optional configured store prefix.
 */
export function resolveBarcodeCandidates(rawCode: string, barcodePrefix?: string): string[] {
  const raw = rawCode.trim();
  if (!raw) return [];
  const prefix = (barcodePrefix || '').trim();
  if (prefix && raw.startsWith(prefix) && raw.length > prefix.length) {
    return [raw, raw.slice(prefix.length)];
  }
  return [raw];
}

/**
 * Shared USB HID Keyboard Wedge barcode reader hook for both FoodSystem & Pharmacy System.
 * Listens in the capture phase so barcode bursts anywhere on the Cashier screen commit cleanly
 * without requiring a visible input box and without leaking the trailing Enter key to checkout.
 */
export function useBarcodeScanner({
  enabled,
  onScan,
  onBurstDetected,
  primaryInputRef,
  ignoreOtherInputs = true,
}: UseBarcodeScannerOptions): void {
  const bufferRef = useRef<{ value: string; lastKeyAt: number }>({ value: '', lastKeyAt: 0 });
  const onScanRef = useRef(onScan);
  const onBurstRef = useRef(onBurstDetected);
  onScanRef.current = onScan;
  onBurstRef.current = onBurstDetected;

  useEffect(() => {
    if (!enabled) {
      bufferRef.current = { value: '', lastKeyAt: 0 };
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isPrimaryInput = Boolean(primaryInputRef?.current && target === primaryInputRef.current);
      const isInputElement = Boolean(
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      );

      // If focus is inside a dedicated form input, let that input's onKeyDown/form handle it
      if (isPrimaryInput) {
        return;
      }

      if (ignoreOtherInputs && isInputElement) {
        return;
      }

      const now = Date.now();
      const gap = now - bufferRef.current.lastKeyAt;
      // USB HID scanners transmit bursts with minimal gap; >180ms clears stale buffer
      if (gap > 180) {
        bufferRef.current.value = '';
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const nextVal = bufferRef.current.value + e.key;
        if (nextVal.length >= 2 && gap <= 65) {
          onBurstRef.current?.();
        }
        bufferRef.current = {
          value: nextVal,
          lastKeyAt: now,
        };
        return;
      }

      if (e.key === 'Enter' || e.key === 'Tab') {
        if (bufferRef.current.value.length >= 2) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          const code = bufferRef.current.value.trim();
          bufferRef.current = { value: '', lastKeyAt: 0 };
          if (code) {
            onScanRef.current(code);
          }
        } else {
          bufferRef.current = { value: '', lastKeyAt: 0 };
        }
      }
    };

    // Capture phase ensures scanner Enter is consumed before focused buttons or checkout shortcuts
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [enabled, primaryInputRef, ignoreOtherInputs]);
}
