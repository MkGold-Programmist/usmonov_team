import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  BLUEPRINT_CONSTRAINTS,
  validateProductInput,
  type GearProduct,
  type ProductCategory,
  type ProductInput,
} from '../utils/storeLogic.js';
import { INITIAL_PRODUCTS } from '../data/seedData.js';
import { uploadToFirebaseStorage, type FirebaseAdminContext } from './firebaseAdmin.js';

export interface CatalogChangeEvent {
  reason: string;
  productId?: string;
  products: GearProduct[];
  updatedAt: string;
}

export type CatalogSubscriber = (event: CatalogChangeEvent) => void;
export type CatalogResult = { ok: true; product: GearProduct } | { ok: false; error: string };
export type OrderLine = { productId: string; quantity: number };

export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

export function resolveSafeChildPath(baseDir: string, unsafeFilename: string): string {
  const normalizedBase = path.resolve(baseDir);
  const cleanName = path.basename(String(unsafeFilename || '').replace(/\0/g, ''));
  if (!cleanName || cleanName === '.' || cleanName === '..') {
    throw new Error('Некорректное имя файла.');
  }
  const resolved = path.resolve(normalizedBase, cleanName);
  if (!resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Нарушение границ каталога при сохранении файла.');
  }
  return resolved;
}

export function sanitizeUploadExtension(rawExt: string): string {
  const lower = String(rawExt || '').toLowerCase();
  if (ALLOWED_IMAGE_EXTENSIONS.has(lower)) {
    return lower === '.jpeg' ? '.jpg' : lower;
  }
  return '.jpg';
}

function sanitizeActor(updatedBy: string): string {
  return updatedBy.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 64) || 'owner_telegram';
}

export function normalizeProductRecord(raw: Partial<GearProduct> & { id?: string }): GearProduct {
  const category = BLUEPRINT_CONSTRAINTS.CATEGORIES.includes(raw.category as ProductCategory)
    ? (raw.category as ProductCategory)
    : 'Accessories';
  const nowIso = new Date().toISOString();
  return {
    id: String(raw.id || `p_${Date.now().toString(36)}`).slice(0, 60),
    name: String(raw.name || 'Товар UsmonovTeam').slice(0, BLUEPRINT_CONSTRAINTS.PRODUCT_NAME_MAX),
    category,
    price: Math.max(0, Math.round(Number(raw.price || 0) * 100) / 100),
    stock: Math.max(0, Math.floor(Number(raw.stock ?? 0))),
    variants: String(raw.variants || 'Стандарт').slice(0, BLUEPRINT_CONSTRAINTS.PRODUCT_VARIANTS_MAX),
    sizes: String(raw.sizes || 'Standard').slice(0, BLUEPRINT_CONSTRAINTS.PRODUCT_SIZES_MAX),
    imageKey: String(raw.imageKey || 'studio_rashguard').slice(0, BLUEPRINT_CONSTRAINTS.PRODUCT_IMAGE_MAX),
    description: String(raw.description || 'Экипировка UsmonovTeam').slice(
      0,
      BLUEPRINT_CONSTRAINTS.PRODUCT_DESC_MAX
    ),
    featured: Boolean(raw.featured),
    updatedBy: String(raw.updatedBy || 'system').slice(0, 128),
    createdAt: String(raw.createdAt || nowIso),
    updatedAt: String(raw.updatedAt || nowIso),
  };
}

function mergePatch(existing: GearProduct, patch: Partial<ProductInput>): ProductInput {
  return {
    name: patch.name ?? existing.name,
    category: patch.category ?? existing.category,
    price: patch.price ?? existing.price,
    stock: patch.stock ?? existing.stock,
    variants: patch.variants ?? existing.variants,
    sizes: patch.sizes ?? existing.sizes,
    imageKey: patch.imageKey ?? existing.imageKey,
    description: patch.description ?? existing.description,
    featured: patch.featured ?? existing.featured,
  };
}

/**
 * Shared catalog logic. Reads are synchronous from an in-memory cache (kept in sync with the
 * backing store), writes are async. Two backends: Firestore (production) and a JSON file (local dev).
 */
export abstract class CatalogStore {
  protected products: GearProduct[] = [];
  protected updatedAt: string = new Date().toISOString();
  private subscribers = new Set<CatalogSubscriber>();
  protected readonly uploadsDir: string;
  /** Public base URL used to turn local upload paths into absolute URLs (for mobile apps). */
  protected readonly publicBaseUrl: string;

  abstract readonly backend: 'firestore' | 'file';

  constructor(options?: { uploadsDir?: string; publicBaseUrl?: string }) {
    this.uploadsDir = path.resolve(
      options?.uploadsDir ?? path.join(process.cwd(), 'uploads', 'products')
    );
    this.publicBaseUrl = (options?.publicBaseUrl || '').replace(/\/+$/, '');
    try {
      fs.mkdirSync(this.uploadsDir, { recursive: true });
    } catch {
      // read-only filesystem (serverless): local uploads are not used there
    }
  }

  /** Reloads the catalog if the cached copy is older than `maxAgeMs` (serverless mode). */
  async refresh(_maxAgeMs = 5000): Promise<void> {}

  /** Last storage error (shown in /api/health to help with setup). */
  lastError: string | null = null;

  /** Resolves when the first authoritative snapshot is loaded. */
  abstract ready(): Promise<void>;
  protected abstract writeProduct(product: GearProduct, isNew: boolean): Promise<void>;
  protected abstract removeProduct(id: string): Promise<void>;
  /** Atomically checks stock and decrements it. */
  abstract reserveStock(lines: OrderLine[]): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Returns reserved stock (e.g. when an order is cancelled). */
  abstract releaseStock(lines: OrderLine[]): Promise<void>;

  protected emit(reason: string, productId?: string): void {
    this.updatedAt = new Date().toISOString();
    const payload: CatalogChangeEvent = {
      reason,
      productId,
      products: this.listProducts(),
      updatedAt: this.updatedAt,
    };
    for (const listener of this.subscribers) {
      try {
        listener(payload);
      } catch {
        // Ignore broken listener
      }
    }
  }

  public subscribe(listener: CatalogSubscriber): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  public getUploadsDir(): string {
    return this.uploadsDir;
  }

  public getUpdatedAt(): string {
    return this.updatedAt;
  }

  public listProducts(): GearProduct[] {
    return this.products.map((p) => ({ ...p }));
  }

  public getProductById(id: string): GearProduct | null {
    const found = this.products.find((p) => p.id === id);
    return found ? { ...found } : null;
  }

  protected setLocal(product: GearProduct): void {
    const idx = this.products.findIndex((p) => p.id === product.id);
    if (idx >= 0) this.products[idx] = product;
    else this.products.unshift(product);
  }

  protected saveImageLocally(buffer: Buffer, ext: string): string {
    const filename = `tg_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const targetPath = resolveSafeChildPath(this.uploadsDir, filename);
    fs.writeFileSync(targetPath, buffer);
    return `${this.publicBaseUrl}/uploads/products/${filename}`;
  }

  public async saveUploadedImage(buffer: Buffer, extensionHint = '.jpg'): Promise<string> {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Пустой файл изображения.');
    }
    if (buffer.length > 10 * 1024 * 1024) {
      throw new Error('Размер изображения превышает 10 МБ.');
    }
    return this.saveImageLocally(buffer, sanitizeUploadExtension(extensionHint));
  }

  public async createProduct(input: ProductInput, updatedBy = 'owner_telegram'): Promise<CatalogResult> {
    const check = validateProductInput(input);
    if (!check.valid || !check.sanitized) {
      return { ok: false, error: check.error || 'Некорректные данные товара.' };
    }
    const nowIso = new Date().toISOString();
    const created: GearProduct = {
      id: `p_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      ...check.sanitized,
      updatedBy: sanitizeActor(updatedBy),
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    try {
      await this.writeProduct(created, true);
    } catch (err) {
      return { ok: false, error: `Ошибка базы данных: ${err instanceof Error ? err.message : err}` };
    }
    this.setLocal(created);
    this.emit('product:created', created.id);
    return { ok: true, product: { ...created } };
  }

  public async updateProduct(
    id: string,
    patch: Partial<ProductInput>,
    updatedBy = 'owner_telegram'
  ): Promise<CatalogResult> {
    const existing = this.getProductById(id);
    if (!existing) {
      return { ok: false, error: 'Товар не найден в каталоге.' };
    }
    const check = validateProductInput(mergePatch(existing, patch));
    if (!check.valid || !check.sanitized) {
      return { ok: false, error: check.error || 'Некорректные параметры товара.' };
    }
    const updated: GearProduct = {
      ...existing,
      ...check.sanitized,
      updatedBy: sanitizeActor(updatedBy),
      updatedAt: new Date().toISOString(),
    };
    try {
      await this.writeProduct(updated, false);
    } catch (err) {
      return { ok: false, error: `Ошибка базы данных: ${err instanceof Error ? err.message : err}` };
    }
    this.setLocal(updated);
    this.emit('product:updated', updated.id);
    return { ok: true, product: { ...updated } };
  }

  public async adjustStock(
    id: string,
    deltaOrExact: { delta?: number; exact?: number },
    updatedBy = 'owner_telegram'
  ): Promise<CatalogResult> {
    const existing = this.getProductById(id);
    if (!existing) {
      return { ok: false, error: 'Товар не найден в каталоге.' };
    }
    const nextStock =
      deltaOrExact.exact !== undefined
        ? Math.floor(deltaOrExact.exact)
        : Math.floor(existing.stock + (deltaOrExact.delta ?? 0));
    if (!Number.isFinite(nextStock) || nextStock < 0 || nextStock > 100000) {
      return { ok: false, error: 'Количество должно быть целым числом от 0 до 100 000.' };
    }
    return this.updateProduct(id, { stock: nextStock }, updatedBy);
  }

  public async deleteProduct(
    id: string
  ): Promise<{ ok: true; deleted: GearProduct } | { ok: false; error: string }> {
    const existing = this.getProductById(id);
    if (!existing) {
      return { ok: false, error: 'Товар не найден или уже удалён.' };
    }
    try {
      await this.removeProduct(id);
    } catch (err) {
      return { ok: false, error: `Ошибка базы данных: ${err instanceof Error ? err.message : err}` };
    }
    this.products = this.products.filter((p) => p.id !== id);
    this.emit('product:deleted', id);
    return { ok: true, deleted: existing };
  }
}

// ============================================================================
// FILE BACKEND (local development / no Firebase credentials)
// ============================================================================

export class FileCatalogStore extends CatalogStore {
  readonly backend = 'file' as const;
  private readonly dataFilePath: string;

  constructor(options?: {
    dataFilePath?: string;
    uploadsDir?: string;
    initialProducts?: GearProduct[];
    publicBaseUrl?: string;
  }) {
    super(options);
    this.dataFilePath = path.resolve(
      options?.dataFilePath ?? path.join(process.cwd(), 'data', 'catalog.json')
    );
    fs.mkdirSync(path.dirname(this.dataFilePath), { recursive: true });
    this.loadOrSeed(options?.initialProducts ?? INITIAL_PRODUCTS);
  }

  private loadOrSeed(fallbackProducts: GearProduct[]): void {
    if (fs.existsSync(this.dataFilePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.dataFilePath, 'utf-8'));
        if (Array.isArray(parsed)) {
          this.products = parsed.map((p) => normalizeProductRecord(p));
          return;
        }
      } catch (err) {
        console.warn('Catalog file corrupted or unreadable, restoring defaults:', err);
      }
    }
    this.products = fallbackProducts.map((p) => ({ ...p }));
    this.persist();
  }

  private persist(): void {
    const tmpPath = `${this.dataFilePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.products, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.dataFilePath);
  }

  async ready(): Promise<void> {}

  protected async writeProduct(product: GearProduct): Promise<void> {
    this.setLocal(product);
    this.persist();
  }

  protected async removeProduct(id: string): Promise<void> {
    this.products = this.products.filter((p) => p.id !== id);
    this.persist();
  }

  async reserveStock(lines: OrderLine[]): Promise<{ ok: true } | { ok: false; error: string }> {
    for (const line of lines) {
      const p = this.products.find((x) => x.id === line.productId);
      if (!p) return { ok: false, error: 'Один из товаров больше не продаётся.' };
      if (p.stock < line.quantity) {
        return { ok: false, error: `«${p.name}»: в наличии только ${p.stock} шт.` };
      }
    }
    const nowIso = new Date().toISOString();
    this.products = this.products.map((p) => {
      const qty = lines.filter((l) => l.productId === p.id).reduce((s, l) => s + l.quantity, 0);
      return qty > 0 ? { ...p, stock: p.stock - qty, updatedBy: 'order_checkout', updatedAt: nowIso } : p;
    });
    this.persist();
    this.emit('order:stock_reserved');
    return { ok: true };
  }

  async releaseStock(lines: OrderLine[]): Promise<void> {
    let changed = false;
    this.products = this.products.map((p) => {
      const qty = lines.filter((l) => l.productId === p.id).reduce((s, l) => s + l.quantity, 0);
      if (qty <= 0) return p;
      changed = true;
      return { ...p, stock: p.stock + qty, updatedAt: new Date().toISOString() };
    });
    if (changed) {
      this.persist();
      this.emit('order:stock_released');
    }
  }
}

// ============================================================================
// FIRESTORE BACKEND (production — the website & apps read the same collection live)
// ============================================================================

const PRODUCTS_COLLECTION = 'products';

/** Turns gRPC/Firestore errors into a short hint for the owner. */
export function describeFirestoreError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/UNAUTHENTICATED|invalid_grant|invalid authentication/i.test(msg)) {
    return 'Ключ FIREBASE_SERVICE_ACCOUNT не принят Google (неверный или удалённый ключ). Создайте новый ключ.';
  }
  if (/PERMISSION_DENIED/i.test(msg)) {
    return 'У сервисного аккаунта нет доступа к Firestore (нужна роль Cloud Datastore User / Firebase Admin).';
  }
  if (/NOT_FOUND/i.test(msg)) {
    return 'База Firestore не найдена: проверьте проект ключа и FIRESTORE_DATABASE_ID.';
  }
  return msg.slice(0, 300);
}

function toFirestoreDoc(p: GearProduct) {
  const { id: _id, ...rest } = p;
  return {
    ...rest,
    createdAt: Timestamp.fromDate(new Date(p.createdAt)),
    updatedAt: Timestamp.fromDate(new Date(p.updatedAt)),
  };
}

function fromFirestoreDoc(id: string, data: Record<string, unknown>): GearProduct {
  const asIso = (v: unknown) =>
    v instanceof Timestamp ? v.toDate().toISOString() : typeof v === 'string' ? v : undefined;
  return normalizeProductRecord({
    ...(data as Partial<GearProduct>),
    id,
    createdAt: asIso(data.createdAt),
    updatedAt: asIso(data.updatedAt),
  });
}

export class FirestoreCatalogStore extends CatalogStore {
  readonly backend = 'firestore' as const;
  private readonly db: Firestore;
  private readonly ctx: FirebaseAdminContext;
  private readyPromise: Promise<void>;
  private storageAvailable = true;
  private readonly realtime: boolean;
  private readonly seedProducts: GearProduct[];
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  private initFailedAt = 0;

  /**
   * @param options.realtime true (long-running server): keep a live snapshot listener.
   *                         false (serverless): load on demand with a short cache.
   */
  constructor(
    ctx: FirebaseAdminContext,
    options?: { uploadsDir?: string; publicBaseUrl?: string; seedProducts?: GearProduct[]; realtime?: boolean }
  ) {
    super(options);
    this.ctx = ctx;
    this.db = ctx.db;
    this.realtime = options?.realtime ?? true;
    this.seedProducts = options?.seedProducts ?? INITIAL_PRODUCTS;
    // Show the starter catalog until Firestore answers, so the site never goes blank
    this.products = this.seedProducts.map((p) => normalizeProductRecord(p));
    this.readyPromise = this.safeInit();
  }

  /** Never rejects: a failed connection must not crash the process (fatal on serverless). */
  private safeInit(): Promise<void> {
    return this.init(this.seedProducts).then(
      () => {
        this.lastError = null;
        this.initFailedAt = 0;
      },
      (err) => {
        this.initFailedAt = Date.now();
        this.lastError = describeFirestoreError(err);
        console.error('Firestore недоступен:', this.lastError);
      }
    );
  }

  private async loadOnce(): Promise<void> {
    const snap = await this.db.collection(PRODUCTS_COLLECTION).get();
    this.products = snap.docs
      .map((d) => fromFirestoreDoc(d.id, d.data()))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    this.loadedAt = Date.now();
  }

  async refresh(maxAgeMs = 5000): Promise<void> {
    await this.readyPromise;
    // Retry a failed connection at most every 30 s
    if (this.initFailedAt && Date.now() - this.initFailedAt > 30_000) {
      this.readyPromise = this.safeInit();
      await this.readyPromise;
    }
    if (this.realtime || this.initFailedAt) return;
    if (Date.now() - this.loadedAt < maxAgeMs) return;
    if (!this.loading) {
      this.loading = this.loadOnce().finally(() => {
        this.loading = null;
      });
    }
    await this.loading;
  }

  private async init(seedProducts: GearProduct[]): Promise<void> {
    const col = this.db.collection(PRODUCTS_COLLECTION);
    const first = await col.limit(1).get();
    if (first.empty && process.env.SEED_FIRESTORE !== 'false' && seedProducts.length > 0) {
      const batch = this.db.batch();
      for (const p of seedProducts) {
        batch.set(col.doc(p.id), toFirestoreDoc(normalizeProductRecord(p)));
      }
      await batch.commit();
      console.log(`Firestore: каталог был пуст — загружено ${seedProducts.length} стартовых товаров.`);
    }

    if (!this.realtime) {
      await this.loadOnce();
      return;
    }

    await new Promise<void>((resolve) => {
      let resolved = false;
      col.onSnapshot(
        (snap) => {
          this.products = snap.docs
            .map((d) => fromFirestoreDoc(d.id, d.data()))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          this.emit('firestore:snapshot');
          if (!resolved) {
            resolved = true;
            resolve();
          }
        },
        (err) => {
          this.lastError = describeFirestoreError(err);
          console.error('Firestore products listener error:', err.message);
          if (!resolved) {
            resolved = true;
            resolve();
          }
        }
      );
    });
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  protected async writeProduct(product: GearProduct, isNew: boolean): Promise<void> {
    const ref = this.db.collection(PRODUCTS_COLLECTION).doc(product.id);
    if (isNew) await ref.create(toFirestoreDoc(product));
    else await ref.set(toFirestoreDoc(product));
  }

  protected async removeProduct(id: string): Promise<void> {
    await this.db.collection(PRODUCTS_COLLECTION).doc(id).delete();
  }

  async saveUploadedImage(buffer: Buffer, extensionHint = '.jpg'): Promise<string> {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Пустой файл изображения.');
    }
    if (buffer.length > 10 * 1024 * 1024) {
      throw new Error('Размер изображения превышает 10 МБ.');
    }
    const ext = sanitizeUploadExtension(extensionHint);
    if (this.storageAvailable) {
      try {
        const name = `products/${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}${ext}`;
        return await uploadToFirebaseStorage(
          this.ctx,
          name,
          buffer,
          MIME_BY_EXT[ext] || 'image/jpeg',
          crypto.randomUUID()
        );
      } catch (err) {
        this.storageAvailable = false;
        console.warn(
          'Firebase Storage недоступен, фото сохраняются на сервере:',
          err instanceof Error ? err.message : err
        );
      }
    }
    return this.saveImageLocally(buffer, ext);
  }

  async reserveStock(lines: OrderLine[]): Promise<{ ok: true } | { ok: false; error: string }> {
    const col = this.db.collection(PRODUCTS_COLLECTION);
    try {
      await this.db.runTransaction(async (tx) => {
        const ids = [...new Set(lines.map((l) => l.productId))];
        const snaps = await Promise.all(ids.map((id) => tx.get(col.doc(id))));
        const nowTs = Timestamp.now();
        snaps.forEach((snap, i) => {
          if (!snap.exists) throw new Error('Один из товаров больше не продаётся.');
          const data = snap.data() as { stock?: number; name?: string };
          const need = lines.filter((l) => l.productId === ids[i]).reduce((s, l) => s + l.quantity, 0);
          const stock = Number(data.stock || 0);
          if (stock < need) throw new Error(`«${data.name}»: в наличии только ${stock} шт.`);
          tx.update(snap.ref, { stock: stock - need, updatedBy: 'order_checkout', updatedAt: nowTs });
        });
      });
      this.loadedAt = 0; // stock changed: reload on next refresh
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Ошибка резерва товара.' };
    }
  }

  async releaseStock(lines: OrderLine[]): Promise<void> {
    const col = this.db.collection(PRODUCTS_COLLECTION);
    await this.db.runTransaction(async (tx) => {
      const ids = [...new Set(lines.map((l) => l.productId))];
      const snaps = await Promise.all(ids.map((id) => tx.get(col.doc(id))));
      snaps.forEach((snap, i) => {
        if (!snap.exists) return;
        const qty = lines.filter((l) => l.productId === ids[i]).reduce((s, l) => s + l.quantity, 0);
        const stock = Number((snap.data() as { stock?: number }).stock || 0);
        tx.update(snap.ref, { stock: stock + qty, updatedAt: Timestamp.now() });
      });
    });
    this.loadedAt = 0;
  }
}
