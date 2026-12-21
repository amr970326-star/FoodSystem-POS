import { handleDemoApiRequest, isDemoModeActive } from './demoMode';

let memoryAuthToken: string | null = null;
let memoryActiveModule: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export function setActiveModuleHeader(moduleCode: string | null): void {
  memoryActiveModule = moduleCode ? moduleCode.trim().toLowerCase() : null;
}

export function getActiveModuleHeader(): string | null {
  return memoryActiveModule;
}

export class NetworkOfflineError extends Error {
  constructor(message = 'تعذر الاتصال بالخادم — وضع العمل دون اتصال') {
    super(message);
    this.name = 'NetworkOfflineError';
  }
}

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (isDemoModeActive()) {
    return handleDemoApiRequest<T>(path, options, memoryActiveModule);
  }
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryAuthToken) {
    headers.set('Authorization', `Bearer ${memoryAuthToken}`);
  }
  if (memoryActiveModule && !headers.has('X-Active-Module')) {
    headers.set('X-Active-Module', memoryActiveModule);
  }

  let response: Response;
  try {
    response = await fetch(path, { ...options, headers });
  } catch {
    throw new NetworkOfflineError();
  }

  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = {};
  }

  if (!response.ok) {
    const err = new Error(String(data.error || `خطأ في الخادم (${response.status})`)) as Error & {
      status?: number;
      licenseInvalid?: boolean;
      code?: string;
      emailMasked?: string;
      retryAfterSeconds?: number;
      remainingAttempts?: number;
    };
    err.status = response.status;
    err.licenseInvalid = Boolean(data.licenseInvalid);
    if (typeof data.code === 'string') err.code = data.code;
    if (typeof data.emailMasked === 'string') err.emailMasked = data.emailMasked;
    if (typeof data.retryAfterSeconds === 'number') err.retryAfterSeconds = data.retryAfterSeconds;
    if (typeof data.remainingAttempts === 'number') err.remainingAttempts = data.remainingAttempts;
    throw err;
  }

  return data as T;
}
