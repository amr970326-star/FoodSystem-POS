import type { Response } from 'express';

interface StreamClient {
  id: string;
  storeId: number;
  userId: number;
  role: string;
  res: Response;
}

const clientsByStore = new Map<number, Set<StreamClient>>();

export function registerStoreStreamClient(
  storeId: number,
  userId: number,
  role: string,
  res: Response
): StreamClient {
  const client: StreamClient = {
    id: `${storeId}-${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    storeId,
    userId,
    role,
    res,
  };

  let set = clientsByStore.get(storeId);
  if (!set) {
    set = new Set();
    clientsByStore.set(storeId, set);
  }
  set.add(client);

  return client;
}

export function removeStoreStreamClient(client: StreamClient): void {
  const set = clientsByStore.get(client.storeId);
  if (!set) return;
  set.delete(client);
  if (set.size === 0) {
    clientsByStore.delete(client.storeId);
  }
}

export function getConnectedClientsCount(storeId: number): number {
  return clientsByStore.get(storeId)?.size ?? 0;
}

export function broadcastStoreEvent(
  storeId: number,
  event: string,
  payload: Record<string, unknown> = {}
): void {
  const set = clientsByStore.get(storeId);
  if (!set || set.size === 0) return;

  const message = `event: ${event}\ndata: ${JSON.stringify({
    ...payload,
    serverTime: new Date().toISOString(),
  })}\n\n`;

  for (const client of Array.from(set)) {
    try {
      client.res.write(message);
    } catch {
      removeStoreStreamClient(client);
    }
  }
}
