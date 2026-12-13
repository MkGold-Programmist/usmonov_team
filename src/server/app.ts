import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { CLUB_CONTACT, validateHumanName, validatePhone, type GearProduct } from '../utils/storeLogic.js';
import seedCatalog from '../../data/catalog.json' with { type: 'json' };
import { firebaseConfigError, getFirebaseAdmin, type FirebaseAdminContext } from './firebaseAdmin.js';
import { FileCatalogStore, FirestoreCatalogStore, type CatalogStore } from './catalogStore.js';
import { FileDocStore, FirestoreDocStore, MemoryDocStore, type DocStore } from './docStore.js';
import { AuthService, loadOrCreateSecret, type BlockRecord, type CustomerSession, type LoginRequest } from './authService.js';
import { OrderService, type StoredOrder } from './orderService.js';
import { TelegramBotEngine, parseOwnerIds, type SessionRecord, type TelegramUpdate } from './telegramBotEngine.js';
import { firestoreLimiterFactory, memoryLimiterFactory, MemoryRateLimiter, type LimiterFactory } from './rateLimiter.js';
import { botTokenLooksInvalid, createTelegramTransport, ensureWebhook, getBotToken, getTelegramFileUrl, webhookSecret } from './telegramApi.js';

export interface Services {
  serverless: boolean;
  firebase: FirebaseAdminContext | null;
  catalog: CatalogStore;
  auth: AuthService;
  orders: OrderService;
  limiter: LimiterFactory;
  bot: TelegramBotEngine | null;
  botToken: string | null;
  botUsername: string;
  ownerIds: string[];
  appUrl: string;
  /** Problems the owner should fix (shown in /api/health). */
  warnings: string[];
}

/** Public HTTPS address of the site. On Vercel it is detected automatically. */
export function resolveAppUrl(): string {
  const fromEnv = process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL' ? process.env.APP_URL : '';
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '';
  return (fromEnv || vercel).replace(/\/+$/, '');
}

/**
 * Builds all services.
 * - serverless (Vercel): Firestore for everything, state shared between instances, photos via Telegram.
 * - long-running (Render/VPS/Docker/local): realtime Firestore listener, or local files without Firebase.
 */
export function createServices(opts: { serverless: boolean }): Services {
  const { serverless } = opts;
  const warnings: string[] = [];
  const firebase = getFirebaseAdmin();
  const appUrl = resolveAppUrl();
  const ownerIds = parseOwnerIds(process.env.OWNER_TELEGRAM_IDS || process.env.TELEGRAM_CHAT_ID);
  const botToken = getBotToken();
  const tmp = (name: string) => path.join(serverless ? os.tmpdir() : path.join(process.cwd(), 'data'), name);

  if (firebaseConfigError) warnings.push(firebaseConfigError);
  if (!firebase) {
    warnings.push(
      serverless
        ? 'FIREBASE_SERVICE_ACCOUNT не задан: на Vercel товары, заказы и шаги бота не сохраняются между запросами.'
        : 'FIREBASE_SERVICE_ACCOUNT не задан: каталог и заказы хранятся в локальных файлах.'
    );
  }
  if (botTokenLooksInvalid()) {
    warnings.push('TELEGRAM_BOT_TOKEN задан, но не похож на токен бота (вид: 123456789:AAAbbb…). Вставьте токен из @BotFather целиком.');
  } else if (!botToken) {
    warnings.push('TELEGRAM_BOT_TOKEN не задан: бот не работает.');
  }
  if (!appUrl) warnings.push('APP_URL не задан: кнопка «Магазин» в боте и webhook недоступны.');

  const seed = Array.isArray(seedCatalog) ? (seedCatalog as GearProduct[]) : undefined;
  const catalog: CatalogStore = firebase
    ? new FirestoreCatalogStore(firebase, { publicBaseUrl: appUrl, seedProducts: seed, realtime: !serverless })
    : new FileCatalogStore({
        publicBaseUrl: appUrl,
        initialProducts: seed,
        ...(serverless ? { dataFilePath: tmp('catalog.json'), uploadsDir: tmp('uploads') } : {}),
      });

  const docStore = <T extends object>(collection: string, localFile: string | null): DocStore<T> => {
    if (firebase) return new FirestoreDocStore<T>(firebase.db, collection);
    if (localFile && !serverless) return new FileDocStore<T>(tmp(localFile));
    return new MemoryDocStore<T>();
  };

  // Short-lived state: shared via Firestore only where instances come and go (serverless)
  const ephemeral = <T extends object>(collection: string): DocStore<T> =>
    serverless && firebase ? new FirestoreDocStore<T>(firebase.db, collection) : new MemoryDocStore<T>();

  const limiter: LimiterFactory = serverless && firebase ? firestoreLimiterFactory(firebase.db) : memoryLimiterFactory;

  const auth = new AuthService(docStore<BlockRecord>('blocklist', 'blocklist.json'), ephemeral<LoginRequest>('auth_logins'), {
    secret: loadOrCreateSecret(serverless ? firebase?.secretMaterial || botToken || undefined : undefined),
  });
  const orders = new OrderService(catalog, docStore<StoredOrder>('shop_orders', 'orders.json'), auth, limiter);

  const bot = botToken
    ? new TelegramBotEngine({
        store: catalog,
        auth,
        orders,
        ownerIds,
        appUrl,
        transport: createTelegramTransport(botToken),
        sessions: ephemeral<SessionRecord>('bot_sessions'),
        limiter,
        photoMode: serverless ? 'telegram' : 'upload',
      })
    : null;
  orders.setNotifier(bot);

  return {
    serverless,
    firebase,
    catalog,
    auth,
    orders,
    limiter,
    bot,
    botToken,
    botUsername: (process.env.TELEGRAM_BOT_USERNAME || CLUB_CONTACT.botUsername).replace(/^@/, ''),
    ownerIds,
    appUrl,
    warnings,
  };
}

type AuthedRequest = Request & { session?: CustomerSession };

/** Constant-time string comparison (webhook secret). */
function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function publicUser(s: CustomerSession) {
  return { name: s.name, phone: s.phone, via: s.via, telegramLinked: Boolean(s.tg) };
}

/** Express app with every /api route. Static files are served by the caller (or by Vercel's CDN). */
export function createApp(svc: Services): Express {
  const { catalog, auth, orders, firebase } = svc;
  const app = express();
  // Express 4 does not catch rejected promises from async handlers: route them to the error handler
  for (const method of ['get', 'post'] as const) {
    const original = app[method].bind(app) as (...args: unknown[]) => unknown;
    (app as unknown as Record<string, unknown>)[method] = (...args: unknown[]) =>
      original(
        ...args.map((h) =>
          typeof h === 'function' && args.length > 1
            ? (req: Request, res: Response, next: NextFunction) => {
                try {
                  const out = (h as (...a: unknown[]) => unknown)(req, res, next);
                  if (out && typeof (out as Promise<unknown>).catch === 'function') (out as Promise<unknown>).catch(next);
                } catch (err) {
                  next(err);
                }
              }
            : h
        )
      );
  }
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === 'false' ? false : 1);
  // Vercel may already have parsed the JSON body (lazy req.body helper); otherwise parse it here
  const jsonParser = express.json({ limit: '32kb' });
  app.use((req, res, next) => {
    let preParsed: unknown;
    try {
      preParsed = (req as { body?: unknown }).body;
    } catch {
      preParsed = undefined; // invalid JSON in Vercel's lazy parser
    }
    if (preParsed && typeof preParsed === 'object' && !Buffer.isBuffer(preParsed)) return next();
    return jsonParser(req, res, next);
  });

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  // CORS: the site itself + native apps (Capacitor) + extra origins from env
  const allowedOrigins = new Set(
    [
      svc.appUrl,
      'capacitor://localhost',
      'https://localhost',
      'http://localhost',
      'ionic://localhost',
      ...(process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()),
    ].filter(Boolean)
  );
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowedOrigins.has(origin) || /^http:\/\/localhost:\d+$/.test(origin))) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  // Coarse per-IP limit (per instance)
  const apiLimiter = new MemoryRateLimiter(240, 60_000);
  app.use('/api', (req, res, next) => {
    if (req.path === '/telegram/webhook') return next();
    if (!apiLimiter.hitSync(req.ip || 'unknown')) {
      res.status(429).json({ ok: false, error: 'Слишком много запросов. Попробуйте через минуту.' });
      return;
    }
    next();
  });

  // Serverless: make sure the bot webhook points here (once per instance, production only)
  let webhookCheck: Promise<unknown> | null = null;
  const isProductionDeploy = !process.env.VERCEL_ENV || process.env.VERCEL_ENV === 'production';
  if (svc.serverless && svc.botToken && svc.appUrl && isProductionDeploy) {
    app.use('/api', async (req, _res, next) => {
      if (req.path !== '/telegram/webhook') {
        webhookCheck ??= Promise.race([
          ensureWebhook(svc.botToken!, { ownerIds: svc.ownerIds, appUrl: svc.appUrl }).catch(() => null),
          new Promise((r) => setTimeout(r, 4000)),
        ]);
        await webhookCheck;
      }
      next();
    });
  }

  // Fresh catalog for every request in serverless mode (cached for a few seconds)
  app.use('/api', async (_req, _res, next) => {
    await catalog.refresh().catch((err) => console.error('Catalog refresh failed:', err?.message || err));
    next();
  });

  const requireSession = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const header = String(req.headers.authorization || '');
    const session = auth.verifySession(header.startsWith('Bearer ') ? header.slice(7) : '');
    if (!session) {
      res.status(401).json({ ok: false, error: 'Войдите по номеру телефона, чтобы продолжить.' });
      return;
    }
    req.session = session;
    next();
  };

  const L = svc.limiter;
  const phoneLoginLimiter = L('login_phone', 5, 10 * 60_000);
  const tgLoginLimiter = L('login_tg', 8, 10 * 60_000);
  const smsLimiter = L('login_sms', 10, 60 * 60_000);
  const messageLimiter = L('site_msg_burst', 1, 30_000);
  const messageDailyLimiter = L('site_msg_daily', 15, 24 * 60 * 60_000);
  const setupLimiter = new MemoryRateLimiter(5, 60_000);

  // ------------------------------------------------------------------ info

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      mode: svc.serverless ? 'serverless' : 'server',
      backend: catalog.backend,
      firebase: Boolean(firebase),
      bot: Boolean(svc.bot),
      appUrl: svc.appUrl || null,
      products: catalog.listProducts().length,
      firebaseProject: firebase?.projectId || null,
      storageError: catalog.lastError,
      warnings: svc.warnings,
    });
  });

  app.get('/api/config', (_req, res) => {
    res.json({
      ok: true,
      smsEnabled: Boolean(firebase) && process.env.AUTH_SMS_ENABLED === 'true',
      telegramEnabled: Boolean(svc.bot),
      botUsername: `@${svc.botUsername}`,
      backend: catalog.backend,
    });
  });

  // ------------------------------------------------------------------ catalog

  app.get('/api/products', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      products: catalog.listProducts(),
      updatedAt: catalog.getUpdatedAt(),
      // Serverless cannot hold a live stream: clients subscribe to Firestore instead
      stream: !svc.serverless,
    });
  });

  let sseClients = 0;
  app.get('/api/products/stream', (req, res) => {
    if (svc.serverless || sseClients > 2000) {
      res.status(204).end();
      return;
    }
    sseClients++;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const send = (reason: string) => {
      res.write(
        `event: catalog\ndata: ${JSON.stringify({ reason, products: catalog.listProducts(), updatedAt: catalog.getUpdatedAt() })}\n\n`
      );
    };
    send('init');
    const unsubscribe = catalog.subscribe((event) => send(event.reason));
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
    req.on('close', () => {
      sseClients--;
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // Product photos uploaded through the bot stay in Telegram; the token never leaves the server
  app.get('/api/photo/:fileId', async (req, res) => {
    const fileId = String(req.params.fileId || '');
    // Only photos that belong to a product: other files sent to the bot stay private
    const isProductPhoto = catalog.listProducts().some((p) => p.imageKey === `/api/photo/${fileId}`);
    if (!svc.botToken || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId) || !isProductPhoto) {
      res.status(404).end();
      return;
    }
    try {
      const url = await getTelegramFileUrl(svc.botToken, fileId);
      const upstream = await fetch(url);
      if (!upstream.ok) throw new Error(String(upstream.status));
      const buf = Buffer.from(await upstream.arrayBuffer());
      const ext = path.extname(url).toLowerCase();
      res.setHeader('Content-Type', ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg');
      // Same file_id always means the same picture: cache on the CDN and in browsers for a year
      res.setHeader('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  // --------------------------------------------------------------------- auth

  app.post('/api/auth/phone', async (req, res) => {
    if (!(await phoneLoginLimiter.hit(req.ip || 'unknown'))) {
      res.status(429).json({ ok: false, error: 'Слишком много попыток входа. Подождите 10 минут.' });
      return;
    }
    if (req.body?.website) {
      res.status(400).json({ ok: false, error: 'Не удалось войти.' });
      return;
    }
    const result = await auth.simplePhoneLogin(String(req.body?.name || ''), String(req.body?.phone || ''));
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json({ ok: true, session: result.session, user: publicUser(auth.verifySession(result.session)!) });
  });

  app.post('/api/auth/telegram/start', async (req, res) => {
    if (!svc.bot) {
      res.status(503).json({ ok: false, error: 'Telegram-бот сейчас недоступен.' });
      return;
    }
    if (!(await tgLoginLimiter.hit(req.ip || 'unknown'))) {
      res.status(429).json({ ok: false, error: 'Слишком много попыток входа. Подождите 10 минут.' });
      return;
    }
    const result = await auth.startTelegramLogin(String(req.body?.name || ''));
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json({
      ok: true,
      token: result.token,
      deepLink: `https://t.me/${svc.botUsername}?start=login_${result.token}`,
      expiresInSec: 600,
    });
  });

  app.get('/api/auth/telegram/status', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = String(req.query.token || '');
    const login = await auth.getTelegramLogin(token);
    if (!login) {
      res.json({ ok: true, status: 'expired' });
      return;
    }
    if (login.status === 'pending') {
      res.json({ ok: true, status: 'pending' });
      return;
    }
    const consumed = await auth.consumeTelegramLogin(token);
    if (!consumed || consumed.status === 'rejected' || !consumed.session) {
      res.json({ ok: true, status: 'rejected', error: consumed?.error || 'Номер не подтверждён.' });
      return;
    }
    const session = auth.verifySession(consumed.session)!;
    res.json({ ok: true, status: 'verified', session: consumed.session, user: publicUser(session) });
  });

  app.post('/api/auth/sms', async (req, res) => {
    if (!firebase || process.env.AUTH_SMS_ENABLED !== 'true') {
      res.status(503).json({ ok: false, error: 'Вход по SMS не настроен. Используйте вход по номеру.' });
      return;
    }
    if (!(await smsLimiter.hit(req.ip || 'unknown'))) {
      res.status(429).json({ ok: false, error: 'Слишком много попыток. Попробуйте позже.' });
      return;
    }
    const nameCheck = validateHumanName(String(req.body?.name || ''));
    if (!nameCheck.valid || !nameCheck.normalized) {
      res.status(400).json({ ok: false, error: nameCheck.error });
      return;
    }
    try {
      const fbAuth = await firebase.getAuth();
      const decoded = await fbAuth.verifyIdToken(String(req.body?.idToken || ''), true);
      const phone = validatePhone(String(decoded.phone_number || ''));
      if (!phone.valid || !phone.formatted || !phone.digits) {
        res.status(400).json({ ok: false, error: 'Номер телефона не подтверждён.' });
        return;
      }
      if (await auth.isBlocked(phone.digits)) {
        res.status(403).json({ ok: false, error: 'Этот номер заблокирован владельцем магазина.' });
        return;
      }
      const session = auth.issueSession({ sub: phone.digits, phone: phone.formatted, name: nameCheck.normalized, via: 'sms' });
      res.json({ ok: true, session, user: publicUser(auth.verifySession(session)!) });
    } catch {
      res.status(401).json({ ok: false, error: 'Код подтверждения недействителен или устарел.' });
    }
  });

  app.get('/api/me', requireSession, async (req: AuthedRequest, res) => {
    const s = req.session!;
    if (await auth.isBlocked(s.sub, s.tg)) {
      res.status(403).json({ ok: false, error: 'Номер заблокирован.' });
      return;
    }
    res.json({ ok: true, user: publicUser(s) });
  });

  // ------------------------------------------------------------------- orders

  app.post('/api/orders', requireSession, async (req: AuthedRequest, res) => {
    const result = await orders.placeOrder(req.session!, req.body || {}, req.ip || 'unknown');
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }
    const o = result.order;
    res.json({
      ok: true,
      order: { id: result.id, number: o.number, total: o.total, status: o.status, createdAt: o.createdAt },
      // The order is saved either way; false means the owner's Telegram did not receive it yet
      notifiedOwner: result.ownerNotified,
    });
  });

  app.get('/api/orders', requireSession, async (req: AuthedRequest, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const list = await orders.listForCustomer(req.session!.sub);
    res.json({
      ok: true,
      orders: list.map((o) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        total: o.total,
        itemCount: o.itemCount,
        lines: o.lines.map((l) => ({ name: l.name, size: l.size, quantity: l.quantity, price: l.price })),
        address: o.address,
        createdAt: o.createdAt,
      })),
    });
  });

  // ----------------------------------------------------------- owner messages

  app.post('/api/messages', requireSession, async (req: AuthedRequest, res) => {
    const s = req.session!;
    const body = String(req.body?.body || '').trim();
    const topic = String(req.body?.topic || 'Вопрос').trim().slice(0, 80);
    if (req.body?.website) {
      res.status(400).json({ ok: false, error: 'Не удалось отправить.' });
      return;
    }
    if (body.length < 3 || body.length > 1000) {
      res.status(400).json({ ok: false, error: 'Сообщение — от 3 до 1000 символов.' });
      return;
    }
    if (await auth.isBlocked(s.sub, s.tg)) {
      res.status(403).json({ ok: false, error: 'Отправка сообщений ограничена владельцем.' });
      return;
    }
    if (!(await messageLimiter.hit(s.sub)) || !(await messageDailyLimiter.hit(s.sub))) {
      res.status(429).json({ ok: false, error: 'Подождите немного перед следующим сообщением.' });
      return;
    }
    if (!svc.bot) {
      res.status(503).json({ ok: false, error: 'Бот временно недоступен. Позвоните: ' + CLUB_CONTACT.phoneFormatted });
      return;
    }
    const delivered = await svc.bot.forwardWebsiteMessage({
      name: s.name,
      phone: s.phone,
      phoneVerified: s.via !== 'phone',
      topic,
      body,
      telegramId: s.tg,
    });
    if (!delivered) {
      res.status(502).json({ ok: false, error: 'Сообщение не дошло до владельца. Позвоните: ' + CLUB_CONTACT.phoneFormatted });
      return;
    }
    res.json({ ok: true });
  });

  // ----------------------------------------------------------- telegram webhook

  app.post('/api/telegram/webhook', async (req, res) => {
    if (!svc.bot || !svc.botToken) {
      res.status(503).end();
      return;
    }
    if (!safeEqual(req.get('x-telegram-bot-api-secret-token') || '', webhookSecret(svc.botToken))) {
      res.status(401).end();
      return;
    }
    try {
      await svc.bot.handleUpdate(req.body as TelegramUpdate);
    } catch (err) {
      // Always 200: otherwise Telegram re-sends the same update again and again
      console.error('Telegram update error:', err instanceof Error ? err.message : err);
    }
    res.json({ ok: true });
  });

  // Re-points the webhook at this site and refreshes the bot menu (safe: it can only target our own URL)
  app.get('/api/telegram/setup', async (req, res) => {
    if (!setupLimiter.hitSync(req.ip || 'unknown')) {
      res.status(429).json({ ok: false });
      return;
    }
    if (!svc.botToken) {
      res.status(503).json({ ok: false, error: 'TELEGRAM_BOT_TOKEN не задан.' });
      return;
    }
    if (!svc.serverless && process.env.TELEGRAM_MODE !== 'webhook') {
      res.json({ ok: true, mode: 'polling', note: 'Сервер получает сообщения сам (long polling), webhook не нужен.' });
      return;
    }
    const result = await ensureWebhook(svc.botToken, { ownerIds: svc.ownerIds, appUrl: svc.appUrl, force: true });
    res.status(result.ok ? 200 : 500).json(result);
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ ok: false, error: 'Not found' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('API error:', err instanceof Error ? err.message : err);
    if (res.headersSent) return;
    res.status(500).json({ ok: false, error: 'Временная ошибка сервера. Попробуйте ещё раз через минуту.' });
  });

  return app;
}
