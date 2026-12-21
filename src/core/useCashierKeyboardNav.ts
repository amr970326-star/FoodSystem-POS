import { useCallback, useEffect, useRef, useState } from 'react';

export type CashierFocusZone = 'products' | 'invoice';

interface UseCashierKeyboardNavOptions {
  enabled: boolean;
  itemIds: number[];
  containerRef: React.RefObject<HTMLElement | null>;
  /** Optional guard returning true while a USB barcode scanner burst is active. */
  isBurstActive?: () => boolean;
  /** Start focus zone when enabled (default: 'invoice'). */
  initialZone?: CashierFocusZone;
}

export interface CashierKeyboardNavResult {
  focusZone: CashierFocusZone;
  setFocusZone: React.Dispatch<React.SetStateAction<CashierFocusZone>>;
  focusedItemId: number | null;
  selectedItemId: number | null;
  setFocusedItemId: React.Dispatch<React.SetStateAction<number | null>>;
  getItemNavProps: (id: number) => {
    'data-pos-nav-id': number;
    tabIndex: number;
  };
  isItemFocused: (id: number) => boolean;
  isItemHighlighted: (id: number) => boolean;
}

/**
 * Shared keyboard navigation hook across POS screens:
 * - Tab toggles between 'products' and 'invoice' areas (never hijacking typing in form inputs).
 * - ArrowRight/ArrowLeft/ArrowUp/ArrowDown navigate the rendered DOM grid visually matching physical screen coordinates (works cleanly in both RTL & LTR).
 * - Arrows NEVER add items or change quantities.
 * - Solo Shift tap highlights/selects the focused product with a clear border ring.
 * - Enter NEVER adds products or changes quantities — it is reserved exclusively for 2-step sale confirmation.
 */
export function useCashierKeyboardNav({
  enabled,
  itemIds,
  containerRef,
  isBurstActive,
  initialZone = 'invoice',
}: UseCashierKeyboardNavOptions): CashierKeyboardNavResult {
  const [focusZone, setFocusZone] = useState<CashierFocusZone>(initialZone);
  const [focusedItemId, setFocusedItemId] = useState<number | null>(null);
  const [selectedItemId, setSelectedItemId] = useState<number | null>(null);

  const shiftSoloRef = useRef(false);

  // Keep focused/selected item valid when the filtered product list changes
  useEffect(() => {
    if (itemIds.length === 0) {
      setFocusedItemId(null);
      setSelectedItemId(null);
      return;
    }
    if (focusedItemId !== null && !itemIds.includes(focusedItemId)) {
      setFocusedItemId(itemIds[0]);
    }
    if (selectedItemId !== null && !itemIds.includes(selectedItemId)) {
      setSelectedItemId(null);
    }
  }, [itemIds, focusedItemId, selectedItemId]);

  const scrollItemIntoView = useCallback(
    (id: number) => {
      const container = containerRef.current;
      if (!container) return;
      const el = container.querySelector<HTMLElement>(`[data-pos-nav-id="${id}"]`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    },
    [containerRef]
  );

  const findVisualNeighbor = useCallback(
    (currentId: number, key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown'): number | null => {
      const container = containerRef.current;
      if (!container) return null;
      const els = Array.from(container.querySelectorAll<HTMLElement>('[data-pos-nav-id]'));
      if (els.length === 0) return null;

      const entries = els
        .map((el) => {
          const id = Number(el.getAttribute('data-pos-nav-id'));
          const rect = el.getBoundingClientRect();
          return {
            id,
            cx: rect.left + rect.width / 2,
            cy: rect.top + rect.height / 2,
            width: rect.width,
            height: rect.height,
          };
        })
        .filter((item) => Number.isFinite(item.id) && item.width > 0 && item.height > 0);

      const current = entries.find((e) => e.id === currentId);
      if (!current) return entries[0]?.id ?? null;

      const candidates = entries.filter((e) => {
        if (e.id === current.id) return false;
        const dx = e.cx - current.cx;
        const dy = e.cy - current.cy;
        const sameRow = Math.abs(dy) < current.height * 0.6;
        if (key === 'ArrowRight') return sameRow && dx > 4;
        if (key === 'ArrowLeft') return sameRow && dx < -4;
        if (key === 'ArrowDown') return dy > current.height * 0.45;
        if (key === 'ArrowUp') return dy < -current.height * 0.45;
        return false;
      });

      if (candidates.length === 0) return currentId;

      let best = candidates[0];
      let bestScore = Number.POSITIVE_INFINITY;
      for (const c of candidates) {
        const dx = Math.abs(c.cx - current.cx);
        const dy = Math.abs(c.cy - current.cy);
        const score =
          key === 'ArrowLeft' || key === 'ArrowRight'
            ? dx + dy * 2.5
            : dy + dx * 1.8;
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best.id;
    },
    [containerRef]
  );

  useEffect(() => {
    if (!enabled) return;

    const isFormInput = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey) {
        shiftSoloRef.current = true;
      } else if (e.key !== 'Shift') {
        shiftSoloRef.current = false;
      }

      if (isBurstActive && isBurstActive()) return;
      if (isFormInput(e.target)) return;

      // Tab toggles between products area and invoice area
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault();
        setFocusZone((prev) => {
          const next: CashierFocusZone = prev === 'products' ? 'invoice' : 'products';
          if (next === 'products' && itemIds.length > 0) {
            const nextId = focusedItemId && itemIds.includes(focusedItemId) ? focusedItemId : itemIds[0];
            setFocusedItemId(nextId);
            scrollItemIntoView(nextId);
          }
          return next;
        });
        return;
      }

      // Arrow keys move focus ONLY in products zone and NEVER modify quantities or add items
      if (
        focusZone === 'products' &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
      ) {
        if (itemIds.length === 0) return;
        e.preventDefault();
        e.stopPropagation();
        const current = focusedItemId && itemIds.includes(focusedItemId) ? focusedItemId : itemIds[0];
        const nextId = findVisualNeighbor(current, e.key);
        if (nextId !== null) {
          setFocusedItemId(nextId);
          scrollItemIntoView(nextId);
        }
        return;
      }
      // NOTE: Enter is intentionally NOT handled here so it NEVER adds products or increments quantities.
      // It bubbles to each POS screen's 2-step sale confirmation modal handler.
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && shiftSoloRef.current) {
        shiftSoloRef.current = false;
        if (isFormInput(e.target)) return;
        if (focusZone === 'products' && focusedItemId !== null && itemIds.includes(focusedItemId)) {
          setSelectedItemId(focusedItemId);
        }
      } else {
        shiftSoloRef.current = false;
      }
    };

    const resetShift = () => {
      shiftSoloRef.current = false;
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', resetShift);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', resetShift);
    };
  }, [enabled, focusZone, focusedItemId, itemIds, isBurstActive, findVisualNeighbor, scrollItemIntoView]);

  const getItemNavProps = useCallback(
    (id: number) => ({
      'data-pos-nav-id': id,
      tabIndex: focusZone === 'products' && focusedItemId === id ? 0 : -1,
    }),
    [focusZone, focusedItemId]
  );

  const isItemFocused = useCallback(
    (id: number) => focusZone === 'products' && focusedItemId === id,
    [focusZone, focusedItemId]
  );

  const isItemHighlighted = useCallback(
    (id: number) => selectedItemId === id,
    [selectedItemId]
  );

  return {
    focusZone,
    setFocusZone,
    focusedItemId,
    selectedItemId,
    setFocusedItemId,
    getItemNavProps,
    isItemFocused,
    isItemHighlighted,
  };
}
