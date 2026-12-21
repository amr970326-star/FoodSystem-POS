import { useEffect, useRef } from 'react';
import { getAuthToken } from './api';
import { isDemoModeActive } from './demoMode';

export interface RealtimeEventMessage {
  event: string;
  data: Record<string, unknown>;
}

const DEVICE_ID_STORAGE_KEY = 'pos_device_unique_id_v1';

export function getOrCreateDeviceId(): string {
  try {
    let existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (!existing) {
      existing = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem(DEVICE_ID_STORAGE_KEY, existing);
    }
    return existing;
  } catch {
    return `dev-session-${Math.random().toString(36).slice(2, 8)}`;
  }
}

/**
 * Authenticated fetch-based SSE subscriber so Bearer tokens stay strictly in Authorization headers
 * (never leaked in URL query strings). Automatically reconnects on network drop.
 */
export function useStoreRealtime(
  enabled: boolean,
  onEvent: (msg: RealtimeEventMessage) => void
): void {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!enabled || isDemoModeActive()) return;
    let cancelled = false;
    let controller: AbortController | null = null;
    let reconnectTimer: number | null = null;

    const connect = async (delayMs = 0) => {
      if (cancelled) return;
      if (delayMs > 0) {
        await new Promise((r) => {
          reconnectTimer = window.setTimeout(r, delayMs);
        });
        if (cancelled) return;
      }

      const token = getAuthToken();
      if (!token || !navigator.onLine) {
        reconnectTimer = window.setTimeout(() => connect(3000), 3000);
        return;
      }

      controller = new AbortController();
      try {
        const res = await fetch('/api/store/stream', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          throw new Error('SSE unavailable');
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let splitIdx = buffer.indexOf('\n\n');
          while (splitIdx !== -1) {
            const rawBlock = buffer.slice(0, splitIdx);
            buffer = buffer.slice(splitIdx + 2);

            let eventName = 'message';
            const dataLines: string[] = [];
            for (const line of rawBlock.split('\n')) {
              if (line.startsWith('event:')) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length > 0) {
              try {
                const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
                onEventRef.current({ event: eventName, data: parsed });
              } catch {
                // ignore malformed SSE chunk
              }
            }
            splitIdx = buffer.indexOf('\n\n');
          }
        }

        if (!cancelled) {
          connect(2000);
        }
      } catch {
        if (!cancelled) {
          connect(3500);
        }
      }
    };

    connect(0);

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      controller?.abort();
    };
  }, [enabled]);
}
