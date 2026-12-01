import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { CLUB_CONTACT, validateHumanName, validatePhone, type GearProduct } from './src/utils/storeLogic';
import { getFirebaseAdmin } from './src/server/firebaseAdmin';
import { FileCatalogStore, FirestoreCatalogStore, type CatalogStore } from './src/server/catalogStore';
import { FileDocStore, FirestoreDocStore, type DocStore } from './src/server/docStore';
import { AuthService, RateLimiter, type BlockRecord, type CustomerSession } from './src/server/authService';
import { OrderService, type StoredOrder } from './src/server/orderService';
import {
  TelegramBotEngine,
  parseOwnerIds,
  type TelegramReplyMarkup,
  type TelegramUpdate,
} from './src/server/telegramBotEngine';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const APP_URL = (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL' ? process.env.APP_URL : '').replace(/\/+$/, '');
const OWNER_IDS = parseOwnerIds(process.env.OWNER_TELEGRAM_IDS || process.env.TELEGRAM_CHAT_ID);

// ============================================================================
// SERVICES
// ============================================================================

const firebase = getFirebaseAdmin();

function readSeedCatalog(): GearProduct[] | undefined {
  try {
    const file = path.join(process.cwd(), 'data', 'catalog.json');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const catalogStore: CatalogStore = firebase
  ? new FirestoreCatalogStore(firebase, { publicBaseUrl: APP_URL, seedProducts: readSeedCatalog() })
  : new FileCatalogStore({ publicBaseUrl: APP_URL });

const blocklist: DocStore<BlockRecord> = firebase
  ? new FirestoreDocStore<BlockRecord>(firebase.db, 'blocklist')
  : new FileDocStore<BlockRecord>(path.join(process.cwd(), 'data', 'blocklist.json'));

const orderDocs: DocStore<StoredOrder> = firebase
  ? new FirestoreDocStore<StoredOrder>(firebase.db, 'shop_orders')
  : new FileDocStore<StoredOrder>(path.join(process.cwd(), 'data', 'orders.json'));

const authService = new AuthService(blocklist);
const orderService = new OrderService(catalogStore, orderDocs, authService);

let botEngine: TelegramBotEngine | null = null;
let botUsername = (process.env.TELEGRAM_BOT_USERNAME || CLUB_CONTACT.botUsername).replace(/^@/, '');

console.log(
  firebase
    ? `Firebase подключён (проект ${firebase.projectId}) — каталог и заказы хранятся в Firestore.`
    : 'FIREBASE_SERVICE_ACCOUNT не задан — каталог хранится в data/catalog.json (режим разработки).'
);

// ============================================================================
// HTTP APP
// ============================================================================

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === 'false' ? false : 1);
app.use(express.json({ limit: '32kb' }));

// Basic security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// CORS: website itself + native apps (Capacitor) + extra origins from env
const allowedOrigins = new Set(
  [
    APP_URL,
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

// Global API rate limit per IP
const apiLimiter = new RateLimiter(240, 60_000);
app.use('/api', (req, res, next) => {
  if (!apiLimiter.hit(req.ip || 'unknown')) {
    res.status(429).json({ ok: false, error: 'Слишком много запросов. Попробуйте через минуту.' });
    return;
  }
  next();
});

app.use(
  '/uploads/products',
  express.static(catalogStore.getUploadsDir(), { maxAge: '7d', fallthrough: false })
);

type AuthedRequest = Request & { session?: CustomerSession };

function requireSession(req: AuthedRequest, res: Response, next: NextFunction) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const session = authService.verifySession(token);
  if (!session) {
    res.status(401).json({ ok: false, error: 'Войдите по номеру телефона, чтобы продолжить.' });
    return;
  }
  req.session = session;
  next();
}

function publicUser(s: CustomerSession) {
  return { name: s.name, phone: s.phone, via: s.via, telegramLinked: Boolean(s.tg) };
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, backend: catalogStore.backend, bot: Boolean(botEngine) });
});

app.get('/api/config', (_req, res) => {
  res.json({
    ok: true,
    smsEnabled: Boolean(firebase) && process.env.AUTH_SMS_ENABLED === 'true',
    telegramEnabled: Boolean(botEngine),
    botUsername: `@${botUsername}`,
    backend: catalogStore.backend,
  });
});

// ------------------------------------------------------------------ catalog

app.get('/api/products', (_req, res) => {
  res.json({ ok: true, products: catalogStore.listProducts(), updatedAt: catalogStore.getUpdatedAt() });
});

let sseClients = 0;
app.get('/api/products/stream', (req, res) => {
  if (sseClients > 2000) {
    res.status(503).end();
    return;
  }
  sseClients++;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (reason: string) => {
    const payload = JSON.stringify({ reason, products: catalogStore.listProducts(), updatedAt: catalogStore.getUpdatedAt() });
    res.write(`event: catalog\ndata: ${payload}\n\n`);
  };
  send('init');
  const unsubscribe = catalogStore.subscribe((event) => send(event.reason));
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => {
    sseClients--;
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// --------------------------------------------------------------------- auth

const loginStartLimiter = new RateLimiter(8, 10 * 60_000);
const smsVerifyLimiter = new RateLimiter(10, 60 * 60_000);

const phoneLoginLimiter = new RateLimiter(5, 10 * 60_000);

app.post('/api/auth/phone', async (req, res) => {
  if (!phoneLoginLimiter.hit(req.ip || 'unknown')) {
    res.status(429).json({ ok: false, error: 'Слишком много попыток входа. Подождите 10 минут.' });
    return;
  }
  if (req.body?.website) {
    res.status(400).json({ ok: false, error: 'Не удалось войти.' });
    return;
  }
  const result = await authService.simplePhoneLogin(String(req.body?.name || ''), String(req.body?.phone || ''));
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({ ok: true, session: result.session, user: publicUser(authService.verifySession(result.session)!) });
});

app.post('/api/auth/telegram/start', (req, res) => {
  if (!botEngine) {
    res.status(503).json({ ok: false, error: 'Telegram-бот сейчас недоступен.' });
    return;
  }
  if (!loginStartLimiter.hit(req.ip || 'unknown')) {
    res.status(429).json({ ok: false, error: 'Слишком много попыток входа. Подождите 10 минут.' });
    return;
  }
  const result = authService.startTelegramLogin(String(req.body?.name || ''));
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json({
    ok: true,
    token: result.token,
    deepLink: `https://t.me/${botUsername}?start=login_${result.token}`,
    expiresInSec: 600,
  });
});

app.get('/api/auth/telegram/status', (req, res) => {
  const token = String(req.query.token || '');
  const login = authService.getTelegramLogin(token);
  if (!login) {
    res.json({ ok: true, status: 'expired' });
    return;
  }
  if (login.status === 'pending') {
    res.json({ ok: true, status: 'pending' });
    return;
  }
  const consumed = authService.consumeTelegramLogin(token);
  if (!consumed || consumed.status === 'rejected' || !consumed.session) {
    res.json({ ok: true, status: 'rejected', error: consumed?.error || 'Номер не подтверждён.' });
    return;
  }
  const session = authService.verifySession(consumed.session)!;
  res.json({ ok: true, status: 'verified', session: consumed.session, user: publicUser(session) });
});

// Firebase Phone Auth (SMS): the client sends a Firebase ID token, we trust only its phone_number claim
app.post('/api/auth/sms', async (req, res) => {
  if (!firebase) {
    res.status(503).json({ ok: false, error: 'Вход по SMS не настроен. Используйте вход через Telegram.' });
    return;
  }
  if (!smsVerifyLimiter.hit(req.ip || 'unknown')) {
    res.status(429).json({ ok: false, error: 'Слишком много попыток. Попробуйте позже.' });
    return;
  }
  const nameCheck = validateHumanName(String(req.body?.name || ''));
  if (!nameCheck.valid || !nameCheck.normalized) {
    res.status(400).json({ ok: false, error: nameCheck.error });
    return;
  }
  try {
    const decoded = await firebase.auth.verifyIdToken(String(req.body?.idToken || ''), true);
    const phone = validatePhone(String(decoded.phone_number || ''));
    if (!phone.valid || !phone.formatted || !phone.digits) {
      res.status(400).json({ ok: false, error: 'Номер телефона не подтверждён.' });
      return;
    }
    if (await authService.isBlocked(phone.digits)) {
      res.status(403).json({ ok: false, error: 'Этот номер заблокирован владельцем магазина.' });
      return;
    }
    const session = authService.issueSession({ sub: phone.digits, phone: phone.formatted, name: nameCheck.normalized, via: 'sms' });
    res.json({ ok: true, session, user: publicUser(authService.verifySession(session)!) });
  } catch {
    res.status(401).json({ ok: false, error: 'Код подтверждения недействителен или устарел.' });
  }
});

app.get('/api/me', requireSession, async (req: AuthedRequest, res) => {
  const s = req.session!;
  if (await authService.isBlocked(s.sub, s.tg)) {
    res.status(403).json({ ok: false, error: 'Номер заблокирован.' });
    return;
  }
  res.json({ ok: true, user: publicUser(s) });
});

// ------------------------------------------------------------------- orders

app.post('/api/orders', requireSession, async (req: AuthedRequest, res) => {
  const result = await orderService.placeOrder(req.session!, req.body || {}, req.ip || 'unknown');
  if (!result.ok) {
    res.status(result.status).json({ ok: false, error: result.error });
    return;
  }
  const o = result.order;
  res.json({
    ok: true,
    order: { id: result.id, number: o.number, total: o.total, status: o.status, createdAt: o.createdAt },
    notifiedOwner: Boolean(botEngine),
  });
});

app.get('/api/orders', requireSession, async (req: AuthedRequest, res) => {
  const list = await orderService.listForCustomer(req.session!.sub);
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

const messageLimiter = new RateLimiter(1, 30_000);
const messageDailyLimiter = new RateLimiter(15, 24 * 60 * 60_000);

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
  if (await authService.isBlocked(s.sub, s.tg)) {
    res.status(403).json({ ok: false, error: 'Отправка сообщений ограничена владельцем.' });
    return;
  }
  if (!messageLimiter.hit(s.sub) || !messageDailyLimiter.hit(s.sub)) {
    res.status(429).json({ ok: false, error: 'Подождите немного перед следующим сообщением.' });
    return;
  }
  if (!botEngine) {
    res.status(503).json({ ok: false, error: 'Бот временно недоступен. Позвоните: ' + CLUB_CONTACT.phoneFormatted });
    return;
  }
  await botEngine.forwardWebsiteMessage({ name: s.name, phone: s.phone, topic, body, telegramId: s.tg });
  res.json({ ok: true });
});

app.use('/api', (_req, res) => {
  res.status(404).json({ ok: false, error: 'Not found' });
});

// ============================================================================
// TELEGRAM BOT (long polling)
// ============================================================================

async function callTelegramApi<T = unknown>(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ ok: boolean; result?: T; description?: string }> {
  const resp = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  return (await resp.json().catch(() => ({ ok: false }))) as { ok: boolean; result?: T; description?: string };
}

function getBotToken(): string | null {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  return token && token !== 'MY_TELEGRAM_BOT_TOKEN' ? token : null;
}

function createBotEngine(botToken: string): TelegramBotEngine {
  return new TelegramBotEngine({
    store: catalogStore,
    auth: authService,
    orders: orderService,
    ownerIds: OWNER_IDS,
    appUrl: APP_URL,
    transport: {
      sendMessage: async (chatId, text, replyMarkup?: TelegramReplyMarkup) => {
        const res = await callTelegramApi(botToken, 'sendMessage', {
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        if (!res.ok) console.warn('sendMessage failed:', res.description);
      },
      sendPhoto: async (chatId, photoUrl, caption, replyMarkup) => {
        const res = await callTelegramApi(botToken, 'sendPhoto', {
          chat_id: chatId,
          photo: photoUrl,
          caption,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        return res.ok;
      },
      editMessageText: async (chatId, messageId, text, replyMarkup) => {
        const res = await callTelegramApi(botToken, 'editMessageText', {
          chat_id: chatId,
          message_id: messageId,
          text,
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        if (!res.ok && res.description && !res.description.includes('message is not modified')) {
          await callTelegramApi(botToken, 'sendMessage', {
            chat_id: chatId,
            text,
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          });
        }
      },
      answerCallbackQuery: async (callbackQueryId, text) => {
        await callTelegramApi(botToken, 'answerCallbackQuery', {
          callback_query_id: callbackQueryId,
          ...(text ? { text, show_alert: true } : {}),
        });
      },
      downloadPhoto: async (fileId) => {
        const meta = await callTelegramApi<{ file_path?: string }>(botToken, 'getFile', { file_id: fileId });
        const filePath = meta.result?.file_path;
        if (!meta.ok || !filePath) throw new Error('Telegram не вернул путь к файлу.');
        if (filePath.includes('..') || !/^[a-zA-Z0-9_\-/.]+$/.test(filePath)) {
          throw new Error('Некорректный путь файла Telegram.');
        }
        const fileResp = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`);
        if (!fileResp.ok) throw new Error(`Ошибка загрузки фото (HTTP ${fileResp.status}).`);
        return { buffer: Buffer.from(await fileResp.arrayBuffer()), extension: path.extname(filePath) || '.jpg' };
      },
    },
  });
}

/** Configures the bot profile: commands for clients and owners, menu button (Mini App) and descriptions. */
async function configureBotProfile(botToken: string): Promise<void> {
  const me = await callTelegramApi<{ username?: string }>(botToken, 'getMe', {});
  if (me.ok && me.result?.username) botUsername = me.result.username;

  await callTelegramApi(botToken, 'deleteWebhook', { drop_pending_updates: false });
  await callTelegramApi(botToken, 'setMyCommands', {
    commands: [
      { command: 'start', description: 'Главное меню' },
      { command: 'catalog', description: 'Каталог экипировки' },
      { command: 'message', description: 'Написать владельцу' },
      { command: 'myorders', description: 'Мои заказы' },
      { command: 'contacts', description: 'Контакты и график' },
      { command: 'cancel', description: 'Отменить действие' },
    ],
  });
  for (const ownerId of OWNER_IDS) {
    await callTelegramApi(botToken, 'setMyCommands', {
      scope: { type: 'chat', chat_id: Number(ownerId) },
      commands: [
        { command: 'admin', description: 'Панель владельца' },
        { command: 'list', description: 'Товары и остатки' },
        { command: 'add', description: 'Добавить товар' },
        { command: 'orders', description: 'Активные заказы' },
        { command: 'block', description: 'Заблокировать номер: /block +992…' },
        { command: 'unblock', description: 'Разблокировать номер' },
        { command: 'cancel', description: 'Отменить действие' },
      ],
    });
  }
  if (/^https:\/\//.test(APP_URL)) {
    await callTelegramApi(botToken, 'setChatMenuButton', {
      menu_button: { type: 'web_app', text: 'Магазин', web_app: { url: APP_URL } },
    });
  }
  await callTelegramApi(botToken, 'setMyShortDescription', {
    short_description: 'Зал вольной борьбы UsmonovTeam (Худжанд): экипировка, заказы, связь с тренером.',
  });
  await callTelegramApi(botToken, 'setMyDescription', {
    description:
      'Официальный бот UsmonovTeam.\n\n🛍 Каталог борцовской экипировки\n🌐 Магазин прямо в Telegram\n✉️ Сообщение владельцу и тренеру\n📦 Статусы ваших заказов',
  });
}

function startTelegramPollingLoop(botToken: string, engine: TelegramBotEngine): () => void {
  let stopped = false;
  let offset = 0;
  let activeController: AbortController | null = null;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const run = async () => {
    try {
      await configureBotProfile(botToken);
    } catch (err) {
      console.warn('Bot profile setup failed (non-fatal):', err instanceof Error ? err.message : err);
    }
    console.log(`Telegram-бот @${botUsername} запущен. Владельцы: ${OWNER_IDS.join(', ')}`);

    while (!stopped) {
      try {
        activeController = new AbortController();
        const updates = await callTelegramApi<TelegramUpdate[]>(
          botToken,
          'getUpdates',
          { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] },
          activeController.signal
        );
        if (!updates.ok || !Array.isArray(updates.result)) {
          await sleep(3000);
          continue;
        }
        for (const update of updates.result) {
          offset = Math.max(offset, update.update_id + 1);
          try {
            await engine.handleUpdate(update);
          } catch (err) {
            console.error('Telegram update handler error:', err instanceof Error ? err.message : err);
          }
        }
      } catch (err) {
        if (stopped) break;
        const msg = err instanceof Error ? err.message : 'polling error';
        if (!msg.includes('abort')) await sleep(3000);
      }
    }
  };
  void run();
  return () => {
    stopped = true;
    activeController?.abort();
  };
}

// ============================================================================
// START
// ============================================================================

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true, hmr: false }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, { maxAge: '1h', index: false }));
    app.get('*', (_req, res) => res.sendFile(path.join(distPath, 'index.html')));
  }

  await catalogStore.ready().catch((err) => console.error('Catalog init error:', err));

  let stopPolling: (() => void) | null = null;
  const botToken = getBotToken();
  if (botToken) {
    botEngine = createBotEngine(botToken);
    orderService.setNotifier(botEngine);
    stopPolling = startTelegramPollingLoop(botToken, botEngine);
  } else {
    console.log('TELEGRAM_BOT_TOKEN не задан — бот не запущен.');
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`UsmonovTeam server listening on http://localhost:${PORT}`);
  });

  const shutdown = () => {
    stopPolling?.();
    server.close();
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startServer();
