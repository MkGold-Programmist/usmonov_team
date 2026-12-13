import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateHumanName, validatePhone } from '../utils/storeLogic.js';
import type { DocStore } from './docStore.js';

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

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

/**
 * Session signing secret:
 * 1) SESSION_SECRET env;
 * 2) derived from a stable server secret (Firebase private key / bot token) — needed on serverless
 *    hosting where every instance must sign and verify with the same key;
 * 3) a random secret persisted in data/.session_secret (long-running server).
 */
export function loadOrCreateSecret(stableMaterial?: string): string {
  const fromEnv = process.env.SESSION_SECRET?.trim();
  if (fromEnv && fromEnv.length >= 32) return fromEnv;
  if (stableMaterial) {
    return crypto.createHmac('sha256', 'usmonovteam-session-v1').update(stableMaterial).digest('hex');
  }
  const file = path.join(process.cwd(), 'data', '.session_secret');
  try {
    const existing = fs.readFileSync(file, 'utf-8').trim();
    if (existing.length >= 32) return existing;
  } catch {
    // create below
  }
  const generated = crypto.randomBytes(48).toString('hex');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, generated, { mode: 0o600 });
  } catch {
    // read-only filesystem: sessions last until restart
  }
  return generated;
}

export type LoginRequest = {
  createdAt: number;
  /** For a Firestore TTL policy on auth_logins */
  expiresAt?: Date;
  name: string;
  status: 'pending' | 'verified' | 'rejected';
  session?: string;
  error?: string;
};

export class AuthService {
  private readonly secret: string;

  constructor(
    private readonly blocklist: DocStore<BlockRecord>,
    private readonly logins: DocStore<LoginRequest>,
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
  async startTelegramLogin(
    rawName: string,
    now = Date.now()
  ): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
    const nameCheck = validateHumanName(String(rawName || ''));
    if (!nameCheck.valid || !nameCheck.normalized) {
      return { ok: false, error: nameCheck.error || 'Введите настоящее имя.' };
    }
    const token = crypto.randomBytes(12).toString('base64url');
    await this.logins.set(token, {
      createdAt: now,
      expiresAt: new Date(now + LOGIN_TTL_MS),
      name: nameCheck.normalized,
      status: 'pending',
    });
    return { ok: true, token };
  }

  async getTelegramLogin(token: string, now = Date.now()): Promise<LoginRequest | null> {
    const id = String(token || '');
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(id)) return null;
    const req = await this.logins.get(id);
    if (!req) return null;
    if (now - req.createdAt > LOGIN_TTL_MS) {
      await this.logins.delete(id).catch(() => {});
      return null;
    }
    return req;
  }

  /** Consumes a verified/rejected login (single use). Pending logins are returned untouched. */
  async consumeTelegramLogin(token: string): Promise<LoginRequest | null> {
    const req = await this.getTelegramLogin(token);
    if (!req || req.status === 'pending') return req;
    await this.logins.delete(token);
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
    const req = await this.getTelegramLogin(token);
    if (!req || req.status !== 'pending') {
      return { ok: false, error: 'Ссылка для входа устарела. Нажмите «Войти через Telegram» на сайте ещё раз.' };
    }
    if (!contact.user_id || contact.user_id !== fromId) {
      return { ok: false, error: 'Отправьте именно СВОЙ номер кнопкой «📱 Поделиться номером».' };
    }
    const raw = contact.phone_number.startsWith('+') ? contact.phone_number : `+${contact.phone_number}`;
    const phoneCheck = validatePhone(raw);
    if (!phoneCheck.valid || !phoneCheck.formatted || !phoneCheck.digits) {
      await this.logins.set(token, { ...req, status: 'rejected', error: phoneCheck.error });
      return { ok: false, error: phoneCheck.error || 'Некорректный номер.' };
    }
    if (await this.isBlocked(phoneCheck.digits, fromId)) {
      const error = 'Этот номер заблокирован владельцем магазина.';
      await this.logins.set(token, { ...req, status: 'rejected', error });
      return { ok: false, error };
    }
    await this.logins.set(token, {
      ...req,
      status: 'verified',
      session: this.issueSession({
        sub: phoneCheck.digits,
        phone: phoneCheck.formatted,
        name: req.name,
        via: 'telegram',
        tg: fromId,
      }),
    });
    return { ok: true, name: req.name, phone: phoneCheck.formatted };
  }
}
