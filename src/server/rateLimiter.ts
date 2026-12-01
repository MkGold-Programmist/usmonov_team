import crypto from 'node:crypto';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';

/** Sliding-window limiter. `hit` records an attempt and says whether it is allowed. */
export interface RateLimit {
  hit(key: string, now?: number): Promise<boolean>;
}

export type LimiterFactory = (name: string, limit: number, windowMs: number) => RateLimit;

/** Per-process limiter (long-running server, tests). */
export class MemoryRateLimiter implements RateLimit {
  private hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}

  async hit(key: string, now = Date.now()): Promise<boolean> {
    return this.hitSync(key, now);
  }

  hitSync(key: string, now = Date.now()): boolean {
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

/**
 * Shared limiter stored in Firestore — required on serverless hosting (Vercel), where every
 * request may run in a fresh instance and in-memory counters would reset.
 */
export class FirestoreRateLimiter implements RateLimit {
  constructor(
    private readonly db: Firestore,
    private readonly name: string,
    private readonly limit: number,
    private readonly windowMs: number
  ) {}

  async hit(key: string, now = Date.now()): Promise<boolean> {
    const id = `${this.name}_${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
    const ref = this.db.collection('rate_limits').doc(id);
    try {
      return await this.db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prev = ((snap.data()?.hits as number[]) || []).filter((t) => now - t < this.windowMs);
        if (prev.length >= this.limit) return false;
        prev.push(now);
        tx.set(ref, { hits: prev.slice(-this.limit), expiresAt: Timestamp.fromMillis(now + this.windowMs) });
        return true;
      });
    } catch {
      // Never block real customers because of a storage hiccup
      return true;
    }
  }
}

export const memoryLimiterFactory: LimiterFactory = (_name, limit, windowMs) => new MemoryRateLimiter(limit, windowMs);

export const firestoreLimiterFactory =
  (db: Firestore): LimiterFactory =>
  (name, limit, windowMs) =>
    new FirestoreRateLimiter(db, name, limit, windowMs);
