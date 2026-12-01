import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';

/**
 * Minimal key-value document collection used for orders and the blocklist.
 * Firestore in production, a JSON file locally.
 */
export interface DocStore<T extends object> {
  get(id: string): Promise<T | null>;
  set(id: string, value: T): Promise<void>;
  delete(id: string): Promise<void>;
  /** Returns documents where `field == value` (simple equality filter). */
  where<K extends keyof T & string>(field: K, value: T[K]): Promise<Array<T & { id: string }>>;
}

export class FirestoreDocStore<T extends object> implements DocStore<T> {
  constructor(private readonly db: Firestore, private readonly collection: string) {}

  async get(id: string): Promise<T | null> {
    const snap = await this.db.collection(this.collection).doc(id).get();
    return snap.exists ? (snap.data() as T) : null;
  }

  async set(id: string, value: T): Promise<void> {
    await this.db.collection(this.collection).doc(id).set(value);
  }

  async delete(id: string): Promise<void> {
    await this.db.collection(this.collection).doc(id).delete();
  }

  async where<K extends keyof T & string>(field: K, value: T[K]): Promise<Array<T & { id: string }>> {
    const snap = await this.db.collection(this.collection).where(field, '==', value).limit(200).get();
    return snap.docs.map((d) => ({ ...(d.data() as T), id: d.id }));
  }
}

export class FileDocStore<T extends object> implements DocStore<T> {
  private data: Record<string, T> = {};
  private readonly file: string;

  constructor(file: string) {
    this.file = path.resolve(file);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    try {
      if (fs.existsSync(this.file)) this.data = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
    } catch {
      this.data = {};
    }
  }

  private persist(): void {
    const tmp = `${this.file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmp, this.file);
  }

  async get(id: string): Promise<T | null> {
    return this.data[id] ? { ...this.data[id] } : null;
  }

  async set(id: string, value: T): Promise<void> {
    this.data[id] = value;
    this.persist();
  }

  async delete(id: string): Promise<void> {
    delete this.data[id];
    this.persist();
  }

  async where<K extends keyof T & string>(field: K, value: T[K]): Promise<Array<T & { id: string }>> {
    return Object.entries(this.data)
      .filter(([, v]) => v[field] === value)
      .map(([id, v]) => ({ ...v, id }));
  }
}

/** In-memory store, used by tests. */
export class MemoryDocStore<T extends object> implements DocStore<T> {
  readonly data = new Map<string, T>();
  async get(id: string) {
    return this.data.get(id) ?? null;
  }
  async set(id: string, value: T) {
    this.data.set(id, value);
  }
  async delete(id: string) {
    this.data.delete(id);
  }
  async where<K extends keyof T & string>(field: K, value: T[K]) {
    return [...this.data.entries()].filter(([, v]) => v[field] === value).map(([id, v]) => ({ ...v, id }));
  }
}
