import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateHumanName, validatePhone } from '../utils/storeLogic';
import type { DocStore } from './docStore';

export interface CustomerSession {
  /** Phone digits in E.164 without "+", used as the customer id */
  sub: string;
  phone: string;
  name: string;
  via: 'telegram' | 'sms' | 'phone';
  tg?: number;
  iat: number;
  exp: number;
}

export interface BlockRecord {
  kind: 'phone' | 'telegram';
  reason: string;
  createdAt: string;
}

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const LOGIN_TTL_MS = 10 * 60 * 1000;

/** Sliding-window in-memory rate limiter. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}

  /** Returns true if the action is allowed (and records it). */
  hit(key: string, now = Date.now()): boolean {
    const arr = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (arr.length >= this.limit) {
      this.hits.set(key, arr);
      return false;
    }
    arr.push(now);
    this.hits.set(key, arr);
    if (this.hits.size > 50000) this.hits.clear();
    return true;
  }
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

export function loadOrCreateSecret(): string {
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 32) return fromEnv;
  const file = path.join(process.cwd(), 'data', '.session_secret');
  try {
    const existing = fs.readFileSync(file, 'utf-8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // create below
  }
  const generated = crypto.randomBytes(48).toString('hex');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, generated, { mode: 0o600 });
  return generated;
}

type LoginRequest = {
  createdAt: number;
  name: string;
  status: 'pending' | 'verified' | 'rejected';
  session?: string;
  error?: string;
};

export class AuthService {
  private readonly secret: string;
  private readonly loginRequests = new Map<string, LoginRequest>();

  constructor(
    private readonly blocklist: DocStore<BlockRecord>,
    options?: { secret?: string }
  ) {
    this.secret = options?.secret ?? loadOrCreateSecret();
  }

  // ---------------------------------------------------------------- sessions

  issueSession(data: Omit<CustomerSession, 'iat' | 'exp'>, now = Date.now()): string {
    const payload: CustomerSession = { ...data, iat: now, exp: now + SESSION_TTL_MS };
    const body = b64url(JSON.stringify(payload));
    const sig = b64url(crypto.createHmac('sha256', this.secret).update(body).digest());
    return `${body}.${sig}`;
  }

  verifySession(token: string | undefined | null, now = Date.now()): CustomerSession | null {
    if (!token || typeof token !== 'string' || token.length > 2048) return null;
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expected = b64url(crypto.createHmac('sha256', this.secret).update(body).digest());
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
      const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf-8')) as CustomerSession;
      if (!payload.exp || payload.exp < now || !payload.sub || !payload.phone) return null;
      return payload;
    } catch {
      return null;
    }
  }

  // --------------------------------------------------------------- blocklist

  async isBlocked(phoneDigits?: string, telegramId?: number): Promise<boolean> {
    if (phoneDigits && (await this.blocklist.get(`phone_${phoneDigits}`))) return true;
    if (telegramId && (await this.blocklist.get(`tg_${telegramId}`))) return true;
    return false;
  }

  async block(target: { phoneDigits?: string; telegramId?: number }, reason: string): Promise<void> {
    const createdAt = new Date().toISOString();
    if (target.phoneDigits) {
      await this.blocklist.set(`phone_${target.phoneDigits}`, { kind: 'phone', reason, createdAt });
    }
    if (target.telegramId) {
      await this.blocklist.set(`tg_${target.telegramId}`, { kind: 'telegram', reason, createdAt });
    }
  }

  async unblock(target: { phoneDigits?: string; telegramId?: number }): Promise<void> {
    if (target.phoneDigits) await this.blocklist.delete(`phone_${target.phoneDigits}`);
    if (target.telegramId) await this.blocklist.delete(`tg_${target.telegramId}`);
  }

  // ------------------------------------------------- simple phone sign-in

  /**
   * Simple sign-in: real-looking name + phone format check, no SMS.
   * Fake patterns, blocked numbers and bursts are rejected; the owner sees that the number was typed manually.
   */
  async simplePhoneLogin(
    rawName: string,
    rawPhone: string
  ): Promise<{ ok: true; session: string } | { ok: false; error: string }> {
    const nameCheck = validateHumanName(String(rawName || ''));
    if (!nameCheck.valid || !nameCheck.normalized) {
      return { ok: false, error: nameCheck.error || 'Введите настоящее имя и фамилию.' };
    }
    const phoneCheck = validatePhone(String(rawPhone || ''));
    if (!phoneCheck.valid || !phoneCheck.formatted || !phoneCheck.digits) {
      return { ok: false, error: phoneCheck.error || 'Введите корректный номер телефона.' };
    }
    if (await this.isBlocked(phoneCheck.digits)) {
      return { ok: false, error: 'Этот номер заблокирован владельцем магазина.' };
    }
    return {
      ok: true,
      session: this.issueSession({
        sub: phoneCheck.digits,
        phone: phoneCheck.formatted,
        name: nameCheck.normalized,
        via: 'phone',
      }),
    };
  }

  // ------------------------------------------------- Telegram phone sign-in

  /** Starts a Telegram login: returns a one-time token for t.me/<bot>?start=login_<token>. */
  startTelegramLogin(rawName: string, now = Date.now()): { ok: true; token: string } | { ok: false; error: string } {
    const nameCheck = validateHumanName(String(rawName || ''));
    if (!nameCheck.valid || !nameCheck.normalized) {
      return { ok: false, error: nameCheck.error || 'Введите настоящее имя.' };
    }
    this.gcLogins(now);
    if (this.loginRequests.size > 5000) {
      return { ok: false, error: 'Сервер перегружен, попробуйте через минуту.' };
    }
    const token = crypto.randomBytes(12).toString('base64url');
    this.loginRequests.set(token, { createdAt: now, name: nameCheck.normalized, status: 'pending' });
    return { ok: true, token };
  }

  getTelegramLogin(token: string, now = Date.now()): LoginRequest | null {
    const req = this.loginRequests.get(String(token || ''));
    if (!req || now - req.createdAt > LOGIN_TTL_MS) return null;
    return req;
  }

  /** Consumes a verified login (single use) and returns the session token. */
  consumeTelegramLogin(token: string): LoginRequest | null {
    const req = this.getTelegramLogin(token);
    if (!req || req.status === 'pending') return req;
    this.loginRequests.delete(token);
    return req;
  }

  /**
   * Called by the bot when a user shares their own contact after opening the login link.
   * Telegram guarantees ownership only when contact.user_id === from.id.
   */
  async completeTelegramLogin(
    token: string,
    contact: { phone_number: string; user_id?: number },
    fromId: number
  ): Promise<{ ok: true; name: string; phone: string } | { ok: false; error: string }> {
    const req = this.getTelegramLogin(token);
    if (!req || req.status !== 'pending') {
      return { ok: false, error: 'Ссылка для входа устарела. Нажмите «Войти через Telegram» на сайте ещё раз.' };
    }
    if (!contact.user_id || contact.user_id !== fromId) {
      return { ok: false, error: 'Отправьте именно СВОЙ номер кнопкой «📱 Поделиться номером».' };
    }
    const raw = contact.phone_number.startsWith('+') ? contact.phone_number : `+${contact.phone_number}`;
    const phoneCheck = validatePhone(raw);
    if (!phoneCheck.valid || !phoneCheck.formatted || !phoneCheck.digits) {
      req.status = 'rejected';
      req.error = phoneCheck.error;
      return { ok: false, error: phoneCheck.error || 'Некорректный номер.' };
    }
    if (await this.isBlocked(phoneCheck.digits, fromId)) {
      req.status = 'rejected';
      req.error = 'Этот номер заблокирован владельцем магазина.';
      return { ok: false, error: req.error };
    }
    req.status = 'verified';
    req.session = this.issueSession({
      sub: phoneCheck.digits,
      phone: phoneCheck.formatted,
      name: req.name,
      via: 'telegram',
      tg: fromId,
    });
    return { ok: true, name: req.name, phone: phoneCheck.formatted };
  }

  private gcLogins(now: number): void {
    for (const [k, v] of this.loginRequests) {
      if (now - v.createdAt > LOGIN_TTL_MS) this.loginRequests.delete(k);
    }
  }
}
