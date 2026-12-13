import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileCatalogStore, resolveSafeChildPath } from './catalogStore.js';
import {
  TelegramBotEngine,
  isOwnerTelegramId,
  parseOwnerIds,
  validateClientTelegramPhone,
  type TelegramReplyMarkup,
  type TelegramUpdate,
} from './telegramBotEngine.js';
import { AuthService, type LoginRequest } from './authService.js';
import { MemoryDocStore } from './docStore.js';
import { OrderService, type StoredOrder } from './orderService.js';
import { INITIAL_PRODUCTS } from '../data/seedData.js';
import type { BlockRecord } from './authService.js';

const OWNER = 979409624;
const CLIENT = 555000111;

interface SentEvent {
  type: 'send' | 'edit' | 'answer' | 'photo';
  chatId?: number | string;
  text?: string;
  replyMarkup?: TelegramReplyMarkup;
}

/** Telegram rejects the whole message if any callback_data exceeds 64 bytes. */
function assertCallbackDataFits(markup?: TelegramReplyMarkup) {
  if (!markup || !('inline_keyboard' in markup)) return;
  for (const row of markup.inline_keyboard) {
    for (const b of row) {
      if (b.callback_data !== undefined) {
        assert.ok(Buffer.byteLength(b.callback_data) <= 64, `callback_data too long: ${b.callback_data}`);
      }
    }
  }
}

function harness() {
  const undeliverable = new Set<string>();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usmonov-bot-test-'));
  const store = new FileCatalogStore({
    dataFilePath: path.join(tempDir, 'catalog.json'),
    uploadsDir: path.join(tempDir, 'uploads'),
    initialProducts: INITIAL_PRODUCTS.slice(0, 3).map((p) => ({ ...p, stock: 5 })),
  });
  const blocklist = new MemoryDocStore<BlockRecord>();
  const orderDocs = new MemoryDocStore<StoredOrder>();
  const auth = new AuthService(blocklist, new MemoryDocStore<LoginRequest>(), { secret: 'x'.repeat(40) });
  const orders = new OrderService(store, orderDocs, auth);
  const events: SentEvent[] = [];
  const engine = new TelegramBotEngine({
    store,
    auth,
    orders,
    ownerIds: [String(OWNER)],
    appUrl: 'https://usmonov.example',
    transport: {
      sendMessage: async (chatId, text, replyMarkup) => {
        assertCallbackDataFits(replyMarkup);
        events.push({ type: 'send', chatId, text, replyMarkup });
        return !undeliverable.has(String(chatId));
      },
      editMessageText: async (chatId, _m, text, replyMarkup) => {
        assertCallbackDataFits(replyMarkup);
        events.push({ type: 'edit', chatId, text, replyMarkup });
      },
      answerCallbackQuery: async (_id, text) => {
        events.push({ type: 'answer', text });
      },
      downloadPhoto: async (fileId) => ({ buffer: Buffer.from(`jpeg-${fileId}`), extension: '.jpg' }),
    },
  });
  orders.setNotifier(engine);

  let updateId = 1;
  const text = (from: number, t: string) =>
    engine.handleUpdate({
      update_id: updateId++,
      message: { message_id: updateId, from: { id: from, first_name: 'Test' }, chat: { id: from, type: 'private' }, text: t },
    });
  const contact = (from: number, phone: string, userId = from) =>
    engine.handleUpdate({
      update_id: updateId++,
      message: {
        message_id: updateId,
        from: { id: from },
        chat: { id: from, type: 'private' },
        contact: { phone_number: phone, user_id: userId, first_name: 'Рустам', last_name: 'Каримов' },
      },
    });
  const callback = (from: number, data: string) =>
    engine.handleUpdate({
      update_id: updateId++,
      callback_query: { id: `cb${updateId}`, from: { id: from }, data, message: { message_id: 1, chat: { id: from, type: 'private' } } },
    } as TelegramUpdate);
  const last = (chatId?: number) =>
    [...events].reverse().find((e) => (chatId ? String(e.chatId) === String(chatId) : true));

  return {
    undeliverable,
    store,
    engine,
    auth,
    orders,
    orderDocs,
    events,
    text,
    contact,
    callback,
    last,
    cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }),
  };
}

test('owner ids: env parsing and strict recognition', () => {
  assert.deepEqual(parseOwnerIds('111, 222 abc'), ['111', '222']);
  assert.deepEqual(parseOwnerIds(''), ['979409624']);
  assert.equal(isOwnerTelegramId(OWNER), true);
  assert.equal(isOwnerTelegramId(CLIENT), false);
  assert.equal(isOwnerTelegramId(undefined), false);
});

test('owner gets admin panel, client gets client menu', async () => {
  const h = harness();
  await h.text(OWNER, '/start');
  assert.match(h.last(OWNER)!.text!, /Панель владельца/);
  await h.text(CLIENT, '/start');
  const clientMsgs = h.events.filter((e) => e.chatId === CLIENT).map((e) => e.text).join('\n');
  assert.match(clientMsgs, /Написать владельцу|написать владельцу/);
  assert.doesNotMatch(clientMsgs, /Панель владельца/);
  h.cleanup();
});

test('non-owner cannot trigger admin or order callbacks', async () => {
  const h = harness();
  const product = h.store.listProducts()[0];
  await h.callback(CLIENT, `a:d1:${product.id}`);
  assert.ok(h.store.getProductById(product.id), 'product must not be deleted');
  assert.match(h.last()!.text!, /только владельцу/);
  await h.callback(CLIENT, 'o:confirmed:anything');
  assert.match(h.last()!.text!, /только владельцу/);
  h.cleanup();
});

test('owner adds a product through the wizard with photo', async () => {
  const h = harness();
  const before = h.store.listProducts().length;
  await h.text(OWNER, '➕ Добавить товар');
  await h.callback(OWNER, 'a:c:0');
  await h.text(OWNER, 'Борцовки Тестовые Red');
  await h.text(OWNER, '990');
  await h.text(OWNER, '7');
  await h.text(OWNER, '40, 41, 42');
  await h.callback(OWNER, 'a:skip:var');
  await h.callback(OWNER, 'a:skip:desc');
  await h.engine.handleUpdate({
    update_id: 999,
    message: { message_id: 5, from: { id: OWNER }, chat: { id: OWNER, type: 'private' }, photo: [{ file_id: 'abc' }] },
  });
  const all = h.store.listProducts();
  assert.equal(all.length, before + 1);
  const created = all.find((p) => p.name === 'Борцовки Тестовые Red')!;
  assert.equal(created.price, 990);
  assert.equal(created.stock, 7);
  assert.match(created.imageKey, /\/uploads\/products\/tg_/);
  h.cleanup();
});

test('owner edits price, stock and deletes product', async () => {
  const h = harness();
  const p = h.store.listProducts()[0];
  await h.callback(OWNER, `a:e:p:${p.id}`);
  await h.text(OWNER, '1234');
  assert.equal(h.store.getProductById(p.id)!.price, 1234);
  await h.callback(OWNER, `a:s:${p.id}:5`);
  assert.equal(h.store.getProductById(p.id)!.stock, 10);
  await h.callback(OWNER, `a:d1:${p.id}`);
  assert.equal(h.store.getProductById(p.id), null);
  h.cleanup();
});

test('client message to owner requires own Telegram contact (anti-prank)', async () => {
  const h = harness();
  await h.text(CLIENT, '✉️ Написать владельцу');
  await h.text(CLIENT, 'рустам каримов');
  await h.text(CLIENT, '+992 92 777 45 67'); // typed phone is NOT accepted
  assert.match(h.last(CLIENT)!.text!, /только кнопкой/);
  await h.contact(CLIENT, '992927774567', 123); // someone else's contact
  assert.match(h.last(CLIENT)!.text!, /СВОЙ номер/);
  await h.contact(CLIENT, '992927774567');
  await h.text(CLIENT, 'Здравствуйте, хочу записать сына на борьбу');
  const ownerMsg = h.last(OWNER)!;
  assert.match(ownerMsg.text!, /Рустам Каримов/);
  assert.match(ownerMsg.text!, /\+992 92 777-45-67/);
  // owner replies
  await h.callback(OWNER, `r:${CLIENT}:Рустам`);
  await h.text(OWNER, 'Приходите в понедельник к 16:00');
  assert.match(h.last(CLIENT)!.text!, /понедельник/);
  h.cleanup();
});

test('website sign-in through Telegram contact issues a verified session', async () => {
  const h = harness();
  const start = await h.auth.startTelegramLogin('Рустам Каримов');
  assert.ok(start.ok);
  const token = (start as { token: string }).token;
  await h.text(CLIENT, `/start login_${token}`);
  assert.equal((await h.auth.getTelegramLogin(token))!.status, 'pending');
  await h.contact(CLIENT, '992927774567');
  const login = (await h.auth.consumeTelegramLogin(token))!;
  assert.equal(login.status, 'verified');
  const session = h.auth.verifySession(login.session)!;
  assert.equal(session.phone, '+992 92 777-45-67');
  assert.equal(session.tg, CLIENT);
  assert.equal(h.auth.verifySession(login.session + 'x'), null, 'tampered token rejected');
  h.cleanup();
});

test('orders: server prices, stock reservation, owner notification, fake blocking', async () => {
  const h = harness();
  const p = h.store.listProducts()[0];
  const size = p.sizes.split(',')[0].trim();
  const session = h.auth.verifySession(
    h.auth.issueSession({ sub: '992927774567', phone: '+992 92 777-45-67', name: 'Рустам Каримов', via: 'telegram', tg: CLIENT })
  )!;

  const missingAddress = await h.orders.placeOrder(session, { customerName: 'Рустам Каримов', address: '', items: [] }, '1.1.1.1');
  assert.equal(missingAddress.ok, false);

  const honeypot = await h.orders.placeOrder(
    session,
    { customerName: 'Рустам Каримов', address: 'Худжанд, ул. Ленина 42', items: [{ productId: p.id, quantity: 1, size }], website: 'spam' },
    '1.1.1.1'
  );
  assert.equal(honeypot.ok, false);

  const res = await h.orders.placeOrder(
    session,
    { customerName: 'Рустам Каримов', address: 'Худжанд, ул. Ленина 42', items: [{ productId: p.id, quantity: 2, size, price: 1 }] },
    '1.1.1.1'
  );
  assert.ok(res.ok);
  const order = (res as { order: StoredOrder; id: string }).order;
  const id = (res as { id: string }).id;
  assert.equal(order.subtotal, p.price * 2, 'client-sent price is ignored');
  assert.equal(h.store.getProductById(p.id)!.stock, 3);
  assert.match(h.last(OWNER)!.text!, /Худжанд, ул. Ленина 42/);

  // immediate second order is rate-limited
  const again = await h.orders.placeOrder(
    session,
    { customerName: 'Рустам Каримов', address: 'Худжанд, ул. Ленина 42', items: [{ productId: p.id, quantity: 1, size }] },
    '1.1.1.1'
  );
  assert.equal(again.ok, false);

  // owner marks it as fake -> cancelled, stock returned, phone blocked, client notified
  await h.callback(OWNER, `o:block:${id}`);
  assert.equal((await h.orders.getOrder(id))!.status, 'cancelled');
  assert.equal(h.store.getProductById(p.id)!.stock, 5);
  assert.equal(await h.auth.isBlocked('992927774567'), true);
  assert.match(h.events.filter((e) => e.chatId === CLIENT).map((e) => e.text).join('\n'), /отменён/);
  h.cleanup();
});

test('validateClientTelegramPhone and safe paths', () => {
  assert.equal(validateClientTelegramPhone('992927774567', true).formatted, '+992 92 777-45-67');
  assert.equal(validateClientTelegramPhone('79165551234', true).formatted, '+79165551234');
  assert.equal(validateClientTelegramPhone('12', true).valid, false);
  assert.throws(() => resolveSafeChildPath('/tmp/x', '..'));
  assert.match(resolveSafeChildPath('/tmp/x', '../../etc/passwd'), /^\/tmp\/x\/passwd$/);
});

test('simple phone sign-in: accepts real-looking data, rejects fakes and blocked numbers', async () => {
  const h = harness();
  const ok = await h.auth.simplePhoneLogin('рустам каримов', '+992 92 777 45 67');
  assert.ok(ok.ok);
  const s = h.auth.verifySession((ok as { session: string }).session)!;
  assert.equal(s.via, 'phone');
  assert.equal(s.phone, '+992 92 777-45-67');
  assert.equal((await h.auth.simplePhoneLogin('тест', '+992 92 777 45 67')).ok, false);
  assert.equal((await h.auth.simplePhoneLogin('Рустам Каримов', '+992 92 000 00 00')).ok, false);
  await h.auth.block({ phoneDigits: '992927774567' }, 'fake');
  assert.equal((await h.auth.simplePhoneLogin('Рустам Каримов', '927774567')).ok, false);
  h.cleanup();
});

test('serverless: every update handled by a fresh bot instance keeps dialog state (Vercel cold starts)', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usmonov-cold-'));
  const store = new FileCatalogStore({
    dataFilePath: path.join(tempDir, 'catalog.json'),
    uploadsDir: path.join(tempDir, 'uploads'),
    initialProducts: INITIAL_PRODUCTS.slice(0, 2),
  });
  const sharedSessions = new MemoryDocStore<{ data: never; updatedAt: number }>();
  const sent: Array<{ chatId: number | string; text: string }> = [];
  const freshEngine = () =>
    new TelegramBotEngine({
      store,
      ownerIds: [String(OWNER)],
      appUrl: 'https://usmonov.example',
      sessions: sharedSessions as never,
      photoMode: 'telegram',
      transport: { sendMessage: async (chatId, text) => void sent.push({ chatId, text }) },
    });
  let id = 1;
  const msg = (text: string) =>
    freshEngine().handleUpdate({ update_id: id++, message: { message_id: id, from: { id: OWNER }, chat: { id: OWNER, type: 'private' }, text } });
  const cb = (data: string) =>
    freshEngine().handleUpdate({
      update_id: id++,
      callback_query: { id: `c${id}`, from: { id: OWNER }, data, message: { message_id: 1, chat: { id: OWNER, type: 'private' } } },
    });

  await msg('➕ Добавить товар');
  await cb('a:c:1');
  await msg('Трико Новое Синее');
  await msg('700');
  await msg('4');
  await msg('S, M, L');
  await cb('a:skip:var');
  await cb('a:skip:desc');
  await freshEngine().handleUpdate({
    update_id: id++,
    message: { message_id: 9, from: { id: OWNER }, chat: { id: OWNER, type: 'private' }, photo: [{ file_id: 'AgACAgIAAxkBAAIBc2abcdef_-123' }] },
  });
  const created = store.listProducts().find((p) => p.name === 'Трико Новое Синее');
  assert.ok(created, 'product created across cold starts');
  assert.equal(created!.price, 700);
  assert.equal(created!.category, 'Apparel');
  assert.equal(created!.imageKey, '/api/photo/AgACAgIAAxkBAAIBc2abcdef_-123');
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Firestore connection errors never crash the process and are reported', async () => {
  const { FirestoreCatalogStore } = await import('./catalogStore.js');
  const failing = () => Promise.reject(new Error('16 UNAUTHENTICATED: Request had invalid authentication credentials.'));
  const fakeDb = { collection: () => ({ limit: () => ({ get: failing }), get: failing }) };
  const store = new FirestoreCatalogStore(
    { db: fakeDb, projectId: 'p', bucketName: 'b', secretMaterial: 's' } as never,
    { realtime: false, uploadsDir: path.join(os.tmpdir(), 'usmonov-fs-test'), seedProducts: INITIAL_PRODUCTS.slice(0, 2) }
  );
  await new Promise((r) => setTimeout(r, 50)); // nobody awaits yet: must not be an unhandled rejection
  await store.refresh();
  assert.equal(store.listProducts().length, 2, 'starter catalog shown while Firestore is unavailable');
  assert.match(store.lastError || '', /FIREBASE_SERVICE_ACCOUNT/);
});

test('bot token is read even with quotes/spaces around it', async () => {
  const { getBotToken, botTokenLooksInvalid } = await import('./telegramApi.js');
  const t = '123456789:AAFakeTokenForTests_abcdefghijklmnopq';
  assert.equal(getBotToken(`"${t}"`), t);
  assert.equal(getBotToken(` ${t}\n`), t);
  assert.equal(getBotToken(`'${t}'`), t);
  assert.equal(getBotToken('MY_TELEGRAM_BOT_TOKEN'), null);
  assert.equal(botTokenLooksInvalid('abc'), true);
  assert.equal(botTokenLooksInvalid(`"${t}"`), false);
});

test('pasted order text from the cart goes straight to the owner', async () => {
  const h = harness();
  await h.text(CLIENT, '/start order');
  assert.match(h.last(CLIENT)!.text!, /Вставьте/);
  await h.text(CLIENT, 'Заказ UsmonovTeam\n• Борцовки (42) × 1 = 1150 с.\nИтого: 1150 с.\n\nИмя: Рустам Каримов\nТелефон: +992 92 777-45-67');
  const owner = h.last(OWNER)!;
  assert.match(owner.text!, /Заказ через Telegram/);
  assert.match(owner.text!, /Рустам Каримов/);
  assert.match(h.last(CLIENT)!.text!, /Заказ передан владельцу/);
  h.cleanup();
});

test('updates from groups, foreign chats or other bots are ignored (chat identity)', async () => {
  const h = harness();
  const before = h.events.length;
  await h.engine.handleUpdate({
    update_id: 1,
    message: { message_id: 1, from: { id: OWNER }, chat: { id: -100123, type: 'supergroup' }, text: '/list' },
  });
  await h.engine.handleUpdate({
    update_id: 2,
    message: { message_id: 2, from: { id: OWNER }, chat: { id: CLIENT, type: 'private' }, text: '/list' },
  });
  await h.engine.handleUpdate({
    update_id: 3,
    message: { message_id: 3, from: { id: 42, is_bot: true }, chat: { id: 42, type: 'private' }, text: '/start' },
  });
  const p = h.store.listProducts()[0];
  await h.engine.handleUpdate({
    update_id: 4,
    callback_query: { id: 'q', from: { id: OWNER }, data: `a:d1:${p.id}`, message: { message_id: 9, chat: { id: -100123, type: 'supergroup' } } },
  } as TelegramUpdate);
  assert.ok(h.store.getProductById(p.id), 'admin button pressed in a group does nothing');
  assert.equal(h.events.filter((e) => e.type === 'send').length, h.events.slice(0, before).filter((e) => e.type === 'send').length);
  h.cleanup();
});

test('client is never told "sent" when the owner did not receive the message', async () => {
  const h = harness();
  h.undeliverable.add(String(OWNER));
  await h.text(CLIENT, '✉️ Написать владельцу');
  await h.text(CLIENT, 'Рустам Каримов');
  await h.contact(CLIENT, '992927774567');
  await h.text(CLIENT, 'Хочу записаться');
  assert.match(h.last(CLIENT)!.text!, /Не удалось доставить/);
  h.cleanup();

  const h2 = harness();
  h2.undeliverable.add(String(OWNER));
  await h2.text(CLIENT, '/start order');
  await h2.text(CLIENT, 'Заказ UsmonovTeam\nИтого: 100 с.');
  assert.match(h2.last(CLIENT)!.text!, /Не удалось доставить/);
  h2.cleanup();
});

test('reply buttons carry only the client id (fits Telegram limits for any name)', async () => {
  const h = harness();
  await h.engine.handleUpdate({
    update_id: 1,
    message: { message_id: 1, from: { id: CLIENT, first_name: '🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇🥇' }, chat: { id: CLIENT, type: 'private' }, text: 'Заказ UsmonovTeam\nИтого: 100 с.' },
  });
  const owner = h.last(OWNER)!;
  const markup = owner.replyMarkup as { inline_keyboard: Array<Array<{ callback_data?: string }>> };
  assert.equal(markup.inline_keyboard[0][0].callback_data, `r:${CLIENT}`);
  h.cleanup();
});

test('sign-up from the site: name + own contact, then the request reaches the owner', async () => {
  const h = harness();
  await h.text(CLIENT, '/start signup');
  assert.match(h.last(CLIENT)!.text!, /Запись на тренировку/);
  await h.text(CLIENT, 'Фирдавс Усмонов');
  await h.contact(CLIENT, '992927774567');
  const owner = h.last(OWNER)!;
  assert.match(owner.text!, /записаться на тренировку/);
  assert.match(owner.text!, /Фирдавс Усмонов/);
  assert.match(h.last(CLIENT)!.text!, /Отправлено владельцу/);
  h.cleanup();
});
