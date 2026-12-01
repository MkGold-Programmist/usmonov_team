import { Capacitor } from '@capacitor/core';

/**
 * Base URL of the Node server (bot + orders API).
 * - Website served by the same server: empty string (same origin).
 * - Native apps (Capacitor) and static hosting: set VITE_API_BASE_URL at build time.
 */
export const API_BASE = String(import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
export const IS_NATIVE = Capacitor.isNativePlatform();

export interface SessionUser {
  name: string;
  phone: string;
  via: 'telegram' | 'sms' | 'phone';
  telegramLinked: boolean;
}

export interface StoredSession {
  token: string;
  user: SessionUser;
}

const SESSION_KEY = 'ut_session_v1';

export function loadSession(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.token && parsed?.user ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSession(session: StoredSession | null): void {
  try {
    if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // storage may be unavailable (private mode)
  }
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T = Record<string, unknown>>(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; token?: string | null; signal?: AbortSignal } = {}
): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(`${API_BASE}${path}`, {
      method: options.method || (options.body ? 'POST' : 'GET'),
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    });
  } catch {
    throw new ApiError('network', 0);
  }
  // No API server (static hosting / app without VITE_API_BASE_URL): the SPA fallback returns HTML
  if (!(resp.headers.get('content-type') || '').includes('application/json')) {
    throw new ApiError('network', 0);
  }
  const data = (await resp.json().catch(() => ({}))) as T & { ok?: boolean; error?: string };
  if (!resp.ok || data.ok === false) {
    throw new ApiError(data.error || `HTTP ${resp.status}`, resp.status);
  }
  return data;
}

/** Turns relative upload paths into absolute URLs when the app is not served by the API server. */
export function resolveImageUrl(imageKey: string): string {
  if (imageKey.startsWith('/uploads/') && API_BASE) return `${API_BASE}${imageKey}`;
  return imageKey;
}

export function openExternal(url: string): void {
  const tg = (window as unknown as { Telegram?: { WebApp?: { openTelegramLink?: (u: string) => void; initData?: string } } })
    .Telegram?.WebApp;
  if (tg?.initData && tg.openTelegramLink && url.startsWith('https://t.me/')) {
    tg.openTelegramLink(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
