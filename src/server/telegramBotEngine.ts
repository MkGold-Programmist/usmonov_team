import {
  CLUB_CONTACT,
  formatCurrency,
  validateHumanName,
  validatePhone,
  type GearProduct,
  type ProductCategory,
  type ProductInput,
} from '../utils/storeLogic.js';
import type { CatalogStore, CatalogResult } from './catalogStore.js';
import type { AuthService } from './authService.js';
import { memoryLimiterFactory, type LimiterFactory, type RateLimit } from './rateLimiter.js';
import { MemoryDocStore, type DocStore } from './docStore.js';
import {
  formatOrderForOwner,
  ORDER_STATUS_LABELS,
  type OrderNotifier,
  type OrderService,
  type OrderStatus,
  type StoredOrder,
} from './orderService.js';

export const CATEGORY_LABELS_RU: Record<ProductCategory, string> = {
  Accessories: 'Борцовки',
  Apparel: 'Трико',
  'Shin Guards': 'Наколенники',
  Headgear: 'Защита ушей',
  Gloves: 'Перчатки',
};

export const ORDERED_CATEGORIES: ProductCategory[] = [
  'Accessories',
  'Apparel',
  'Shin Guards',
  'Headgear',
  'Gloves',
];

// ---------------------------------------------------------------- Telegram types

export interface TelegramInlineButton {
  text: string;
  callback_data?: string;
  url?: string;
  web_app?: { url: string };
}

export interface TelegramKeyboardButton {
  text: string;
  request_contact?: boolean;
}

export type TelegramReplyMarkup =
  | { inline_keyboard: TelegramInlineButton[][] }
  | {
      keyboard: TelegramKeyboardButton[][];
      resize_keyboard?: boolean;
      one_time_keyboard?: boolean;
      is_persistent?: boolean;
    }
  | { remove_keyboard: true };

export interface TelegramPhotoSize {
  file_id: string;
  file_unique_id?: string;
  width?: number;
  height?: number;
  file_size?: number;
}

export interface TelegramContact {
  phone_number: string;
  first_name?: string;
  last_name?: string;
  user_id?: number;
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: { id: number; type: string };
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  contact?: TelegramContact;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramTransport {
  /** Resolves false when Telegram refused the message (so callers never claim "sent" when it was not). */
  sendMessage: (chatId: number | string, text: string, replyMarkup?: TelegramReplyMarkup) => Promise<void | boolean>;
  sendPhoto?: (
    chatId: number | string,
    photoUrl: string,
    caption: string,
    replyMarkup?: TelegramReplyMarkup
  ) => Promise<boolean>;
  editMessageText?: (
    chatId: number | string,
    messageId: number,
    text: string,
    replyMarkup?: TelegramReplyMarkup
  ) => Promise<void>;
  answerCallbackQuery?: (callbackQueryId: string, text?: string) => Promise<void>;
  downloadPhoto?: (fileId: string) => Promise<{ buffer: Buffer; extension: string }>;
}

// ---------------------------------------------------------------- sessions

type EditableField = 'name' | 'price' | 'stock' | 'sizes' | 'variants' | 'description' | 'photo';

export type AdminSession =
  | { mode: 'idle' }
  | {
      mode: 'add';
      step: 'category' | 'name' | 'price' | 'stock' | 'sizes' | 'variants' | 'description' | 'photo';
      draft: Partial<ProductInput>;
    }
  | { mode: 'edit'; productId: string; field: EditableField }
  | { mode: 'reply'; clientId: number; clientName: string };

export type ClientSession = {
  step: 'idle' | 'name' | 'phone' | 'message' | 'login';
  name?: string;
  phoneFormatted?: string;
  draftMessage?: string;
  loginToken?: string;
};

/** Stored dialog state. `expiresAt` lets a Firestore TTL policy delete it (it holds a name and phone). */
export type SessionRecord = { data: AdminSession | ClientSession; updatedAt: number; expiresAt?: Date };
const SESSION_TTL_MS = 24 * 3600_000;

const ITEMS_PER_PAGE = 6;
const CLIENT_PAGE = 5;

// Labels of persistent reply keyboards
const OWNER_BTN = {
  products: '📦 Товары',
  add: '➕ Добавить товар',
  orders: '🛒 Заказы',
  stock: '📊 Склад',
  site: '🌐 Сайт',
  cancel: '❌ Отмена',
};
const CLIENT_BTN = {
  catalog: '🛍 Каталог',
  site: '🌐 Открыть сайт',
  message: '✉️ Написать владельцу',
  orders: '📦 Мои заказы',
  info: '📍 Контакты и график',
  cancel: '❌ Отмена',
};

export function parseOwnerIds(raw: string | undefined): string[] {
  const ids = String(raw || '')
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter((s) => /^\d{3,20}$/.test(s));
  return ids.length > 0 ? ids : [CLUB_CONTACT.ownerChatId];
}

export function isOwnerTelegramId(
  userId: number | string | undefined | null,
  ownerIds: string[] = [CLUB_CONTACT.ownerChatId]
): boolean {
  if (userId === undefined || userId === null) return false;
  return ownerIds.includes(String(userId).trim());
}

/** Validates a phone shared/typed in Telegram. */
export function validateClientTelegramPhone(
  rawPhone: string,
  fromTelegramContact = false
): { valid: boolean; formatted?: string; error?: string } {
  const clean = String(rawPhone || '').trim();
  const withPlus = fromTelegramContact && !clean.startsWith('+') ? `+${clean}` : clean;
  const check = validatePhone(withPlus);
  return check.valid
    ? { valid: true, formatted: check.formatted }
    : { valid: false, error: check.error };
}

function absoluteImageUrl(imageKey: string, appUrl: string): string | null {
  if (/^https:\/\//i.test(imageKey)) return imageKey;
  if (imageKey.startsWith('/') && /^https:\/\//i.test(appUrl)) return `${appUrl}${imageKey}`;
  return null;
}

export class TelegramBotEngine implements OrderNotifier {
  private readonly store: CatalogStore;
  private readonly transport: TelegramTransport;
  private readonly auth: AuthService | null;
  private readonly orders: OrderService | null;
  private readonly ownerIds: string[];
  private readonly appUrl: string;
  /** Dialog state lives in a store so it survives serverless cold starts. */
  private readonly sessions: DocStore<SessionRecord>;
  private readonly messageBurst: RateLimit;
  private readonly messageDaily: RateLimit;
  private readonly photoMode: 'upload' | 'telegram';

  constructor(options: {
    store: CatalogStore;
    transport: TelegramTransport;
    auth?: AuthService | null;
    orders?: OrderService | null;
    ownerIds?: string[];
    appUrl?: string;
    /** Dialog state store (Firestore on serverless; memory by default). */
    sessions?: DocStore<SessionRecord>;
    limiter?: LimiterFactory;
    /** 'upload': save photos to Storage/disk; 'telegram': keep them in Telegram and proxy via /api/photo */
    photoMode?: 'upload' | 'telegram';
  }) {
    this.store = options.store;
    this.transport = options.transport;
    this.auth = options.auth ?? null;
    this.orders = options.orders ?? null;
    this.ownerIds = options.ownerIds?.length ? options.ownerIds : [CLUB_CONTACT.ownerChatId];
    this.appUrl = (options.appUrl || '').replace(/\/+$/, '');
    this.sessions = options.sessions ?? new MemoryDocStore();
    const limiter = options.limiter ?? memoryLimiterFactory;
    this.messageBurst = limiter('bot_msg_burst', 1, 30_000);
    this.messageDaily = limiter('bot_msg_daily', 15, 24 * 60 * 60_000);
    this.photoMode = options.photoMode ?? 'upload';
  }

  // Dialog state helpers (expire after 24 h of inactivity)
  private async getAdmin(id: number): Promise<AdminSession> {
    const rec = await this.sessions.get(`admin_${id}`);
    if (rec && Date.now() - rec.updatedAt > SESSION_TTL_MS) await this.sessions.delete(`admin_${id}`);
    if (!rec || Date.now() - rec.updatedAt > SESSION_TTL_MS) return { mode: 'idle' };
    return rec.data as AdminSession;
  }

  private async setAdmin(id: number, data: AdminSession): Promise<void> {
    if (data.mode === 'idle') await this.sessions.delete(`admin_${id}`);
    else await this.sessions.set(`admin_${id}`, { data, updatedAt: Date.now(), expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
  }

  private async getClient(id: number): Promise<ClientSession | undefined> {
    const rec = await this.sessions.get(`client_${id}`);
    if (rec && Date.now() - rec.updatedAt > SESSION_TTL_MS) await this.sessions.delete(`client_${id}`);
    if (!rec || Date.now() - rec.updatedAt > SESSION_TTL_MS) return undefined;
    return rec.data as ClientSession;
  }

  private async setClient(id: number, data: ClientSession): Promise<void> {
    await this.sessions.set(`client_${id}`, { data, updatedAt: Date.now(), expiresAt: new Date(Date.now() + SESSION_TTL_MS) });
  }

  public isOwner(id: number | string | undefined): boolean {
    return isOwnerTelegramId(id, this.ownerIds);
  }

  public async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) {
      await this.handleCallbackQuery(update.callback_query);
      return;
    }
    if (update.message) {
      const msg = update.message;
      const fromId = msg.from?.id;
      // Only one-to-one chats where the chat is the sender (no groups, channels, business or bot chats)
      if (!fromId || msg.from?.is_bot || msg.chat.type !== 'private' || msg.chat.id !== fromId) return;
      if (this.isOwner(fromId)) await this.handleOwnerMessage(msg, fromId, msg.chat.id);
      else await this.handleClientMessage(msg, fromId, msg.chat.id);
    }
  }

  private async send(chatId: number | string, text: string, markup?: TelegramReplyMarkup): Promise<boolean> {
    const result = await this.transport.sendMessage(chatId, text, markup);
    return result !== false;
  }

  private async sendOrEdit(chatId: number, text: string, markup: TelegramReplyMarkup, editMessageId?: number) {
    if (editMessageId && this.transport.editMessageText) {
      await this.transport.editMessageText(chatId, editMessageId, text, markup);
    } else {
      await this.send(chatId, text, markup);
    }
  }

  /** Returns how many owners actually received the message. */
  private async sendToOwners(text: string, markup?: TelegramReplyMarkup): Promise<number> {
    let delivered = 0;
    for (const id of this.ownerIds) {
      if (await this.send(id, text, markup).catch(() => false)) delivered++;
    }
    return delivered;
  }

  /** Reply button for the owner. Only the numeric id: names can exceed Telegram's 64-byte callback limit. */
  private replyButton(clientId: number, label = '↩️ Ответить'): TelegramReplyMarkup {
    return { inline_keyboard: [[{ text: label, callback_data: `r:${clientId}` }]] };
  }

  private siteButton(label = '🌐 Открыть сайт', path = ''): TelegramInlineButton | null {
    if (!/^https:\/\//i.test(this.appUrl)) return null;
    return { text: label, web_app: { url: `${this.appUrl}${path}` } };
  }

  // ===========================================================================
  // ORDER NOTIFIER (called by OrderService)
  // ===========================================================================

  private orderActionMarkup(id: string, status: OrderStatus): TelegramReplyMarkup {
    const rows: TelegramInlineButton[][] = [];
    if (status === 'new') {
      rows.push([
        { text: '✅ Подтвердить', callback_data: `o:confirmed:${id}` },
        { text: '❌ Отменить', callback_data: `o:cancelled:${id}` },
      ]);
    }
    if (status === 'confirmed') {
      rows.push([
        { text: '🚚 В доставке', callback_data: `o:shipped:${id}` },
        { text: '🏁 Выполнен', callback_data: `o:completed:${id}` },
      ]);
      rows.push([{ text: '❌ Отменить', callback_data: `o:cancelled:${id}` }]);
    }
    if (status === 'shipped') {
      rows.push([{ text: '🏁 Выполнен', callback_data: `o:completed:${id}` }]);
    }
    if (status !== 'cancelled' && status !== 'completed') {
      rows.push([{ text: '🚫 Фейк — отменить и заблокировать номер', callback_data: `o:block:${id}` }]);
    }
    return { inline_keyboard: rows };
  }

  async notifyOwnerNewOrder(id: string, order: StoredOrder): Promise<boolean> {
    return (await this.sendToOwners(formatOrderForOwner(id, order), this.orderActionMarkup(id, order.status))) > 0;
  }

  async notifyCustomer(order: StoredOrder, text: string): Promise<void> {
    if (order.telegramId) await this.send(order.telegramId, text).catch(() => {});
  }

  // ===========================================================================
  // OWNER FLOW
  // ===========================================================================

  private getOwnerReplyKeyboard(): TelegramReplyMarkup {
    return {
      keyboard: [
        [{ text: OWNER_BTN.products }, { text: OWNER_BTN.add }],
        [{ text: OWNER_BTN.orders }, { text: OWNER_BTN.stock }],
        [{ text: OWNER_BTN.site }, { text: OWNER_BTN.cancel }],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }

  private async sendOwnerMainMenu(chatId: number, prefix?: string): Promise<void> {
    const all = this.store.listProducts();
    const outOfStock = all.filter((p) => p.stock <= 0).length;
    const totalUnits = all.reduce((sum, p) => sum + p.stock, 0);
    const lines = [
      prefix ? `${prefix}\n` : '',
      `👑 Панель владельца UsmonovTeam`,
      `Вы распознаны как владелец — вам доступно управление магазином.`,
      ``,
      `📦 Товаров: ${all.length} · на складе ${totalUnits} шт.`,
      outOfStock > 0 ? `⚠️ Закончились: ${outOfStock} поз.` : `✅ Все позиции в наличии`,
      `💾 База: ${this.store.backend === 'firestore' ? 'Firebase (Firestore)' : 'локальный файл'}`,
      ``,
      `Товары — изменить цену, остаток, фото или удалить`,
      `Добавить товар — пошагово, с фото`,
      `Заказы — подтвердить, отменить, заблокировать фейк`,
    ].filter((l, i) => l !== '' || i > 0);
    await this.send(chatId, lines.join('\n'), this.getOwnerReplyKeyboard());
  }

  private async sendOwnerProductList(chatId: number, page = 0, editMessageId?: number): Promise<void> {
    const products = this.store.listProducts();
    if (products.length === 0) {
      await this.sendOrEdit(
        chatId,
        '📦 Каталог пуст. Нажмите «➕ Добавить товар», чтобы добавить первую позицию.',
        { inline_keyboard: [[{ text: '➕ Добавить товар', callback_data: 'a:add' }]] },
        editMessageId
      );
      return;
    }

    const totalPages = Math.max(1, Math.ceil(products.length / ITEMS_PER_PAGE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const slice = products.slice(safePage * ITEMS_PER_PAGE, (safePage + 1) * ITEMS_PER_PAGE);

    const keyboard: TelegramInlineButton[][] = slice.map((p) => {
      const shortName = p.name.length > 26 ? `${p.name.slice(0, 25)}…` : p.name;
      const stockTag = p.stock > 0 ? `${p.stock}шт` : '0шт!';
      return [{ text: `${shortName} · ${p.price}с · ${stockTag}`, callback_data: `a:v:${p.id}:${safePage}` }];
    });

    const navRow: TelegramInlineButton[] = [];
    if (safePage > 0) navRow.push({ text: '⬅️', callback_data: `a:l:${safePage - 1}` });
    navRow.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `a:l:${safePage}` });
    if (safePage < totalPages - 1) navRow.push({ text: '➡️', callback_data: `a:l:${safePage + 1}` });
    keyboard.push(navRow);
    keyboard.push([{ text: '➕ Добавить новый товар', callback_data: 'a:add' }]);

    await this.sendOrEdit(
      chatId,
      `📦 Каталог (${products.length} поз.)\nНажмите на товар, чтобы изменить или удалить его:`,
      { inline_keyboard: keyboard },
      editMessageId
    );
  }

  private formatProductCardText(p: GearProduct): string {
    return [
      `🏷 ${p.name}`,
      `━━━━━━━━━━━━━━━━━━━━`,
      `📂 Категория: ${CATEGORY_LABELS_RU[p.category] || p.category}`,
      `💰 Цена: ${formatCurrency(p.price)}`,
      `📦 Остаток: ${p.stock} шт.${p.stock === 0 ? ' (НЕТ В НАЛИЧИИ)' : ''}`,
      `📏 Размеры: ${p.sizes}`,
      `🎨 Вариант: ${p.variants}`,
      `⭐ Хит на главной: ${p.featured ? 'да' : 'нет'}`,
      `📝 ${p.description}`,
    ].join('\n');
  }

  private getProductCardMarkup(p: GearProduct, backPage = 0): TelegramReplyMarkup {
    return {
      inline_keyboard: [
        [
          { text: '−5', callback_data: `a:s:${p.id}:-5` },
          { text: '−1', callback_data: `a:s:${p.id}:-1` },
          { text: '+1', callback_data: `a:s:${p.id}:1` },
          { text: '+5', callback_data: `a:s:${p.id}:5` },
        ],
        [
          { text: '🔢 Кол-во', callback_data: `a:e:k:${p.id}` },
          { text: '💰 Цена', callback_data: `a:e:p:${p.id}` },
        ],
        [
          { text: '✏️ Название', callback_data: `a:e:n:${p.id}` },
          { text: '📏 Размеры', callback_data: `a:e:z:${p.id}` },
        ],
        [
          { text: '🎨 Вариант', callback_data: `a:e:v:${p.id}` },
          { text: '📝 Описание', callback_data: `a:e:d:${p.id}` },
        ],
        [
          { text: '🖼 Фото', callback_data: `a:e:i:${p.id}` },
          { text: p.featured ? '⭐ Убрать из хитов' : '☆ В хиты', callback_data: `a:f:${p.id}` },
        ],
        [
          { text: '🗑 Удалить', callback_data: `a:d0:${p.id}` },
          { text: '⬅️ К списку', callback_data: `a:l:${backPage}` },
        ],
      ],
    };
  }

  private async sendProductCard(chatId: number, productId: string, backPage = 0, editMessageId?: number) {
    const product = this.store.getProductById(productId);
    if (!product) {
      await this.sendOrEdit(
        chatId,
        '⚠️ Товар не найден или уже удалён.',
        { inline_keyboard: [[{ text: '⬅️ К списку', callback_data: 'a:l:0' }]] },
        editMessageId
      );
      return;
    }
    await this.sendOrEdit(
      chatId,
      this.formatProductCardText(product),
      this.getProductCardMarkup(product, backPage),
      editMessageId
    );
  }

  private async startAddWizard(chatId: number, ownerId: number): Promise<void> {
    await this.setAdmin(ownerId, { mode: 'add', step: 'category', draft: { featured: false } });
    const catButtons: TelegramInlineButton[][] = ORDERED_CATEGORIES.map((cat, idx) => [
      { text: CATEGORY_LABELS_RU[cat], callback_data: `a:c:${idx}` },
    ]);
    catButtons.push([{ text: '❌ Отмена', callback_data: 'a:x' }]);
    await this.send(chatId, '➕ Новый товар\n\nШаг 1/7: выберите категорию:', { inline_keyboard: catButtons });
  }

  private async sendOwnerOrders(chatId: number): Promise<void> {
    if (!this.orders) {
      await this.send(chatId, 'Модуль заказов не подключён.');
      return;
    }
    const active = await this.orders.listByStatus(['new', 'confirmed', 'shipped']);
    if (active.length === 0) {
      await this.send(chatId, '🛒 Активных заказов нет. Новые заказы приходят сюда автоматически.');
      return;
    }
    await this.send(chatId, `🛒 Активные заказы: ${active.length}`);
    for (const o of active.slice(0, 10)) {
      await this.send(chatId, formatOrderForOwner(o.id, o), this.orderActionMarkup(o.id, o.status));
    }
  }

  private async handleOwnerMessage(msg: TelegramMessage, ownerId: number, chatId: number): Promise<void> {
    const text = (msg.text || '').trim();
    // The owner can sign in to the site through Telegram like anyone else
    if (text.startsWith('/start login_') || msg.contact) {
      await this.handleClientMessage(msg, ownerId, chatId);
      return;
    }
    const session = await this.getAdmin(ownerId);

    if (['/start', '/admin', '/menu', '/cancel', OWNER_BTN.cancel].includes(text)) {
      await this.setAdmin(ownerId, { mode: 'idle' });
      const prefix = text === '/cancel' || text === OWNER_BTN.cancel ? '↩️ Действие отменено.' : undefined;
      await this.sendOwnerMainMenu(chatId, prefix);
      return;
    }
    if (text === '/list' || text === OWNER_BTN.products) {
      await this.setAdmin(ownerId, { mode: 'idle' });
      await this.sendOwnerProductList(chatId, 0);
      return;
    }
    if (text === '/add' || text === OWNER_BTN.add) {
      await this.startAddWizard(chatId, ownerId);
      return;
    }
    if (text === '/orders' || text === OWNER_BTN.orders) {
      await this.setAdmin(ownerId, { mode: 'idle' });
      await this.sendOwnerOrders(chatId);
      return;
    }
    if (text === OWNER_BTN.site) {
      const btn = this.siteButton();
      await this.send(
        chatId,
        this.appUrl ? `🌐 Сайт магазина: ${this.appUrl}` : 'APP_URL не задан на сервере.',
        btn ? { inline_keyboard: [[btn]] } : undefined
      );
      return;
    }
    if (text === OWNER_BTN.stock) {
      await this.setAdmin(ownerId, { mode: 'idle' });
      const products = this.store.listProducts();
      const zero = products.filter((p) => p.stock === 0);
      const low = products.filter((p) => p.stock > 0 && p.stock <= 5);
      await this.send(
        chatId,
        [
          '📊 Склад',
          `━━━━━━━━━━━━━━━━━━━━`,
          `Позиций: ${products.length}`,
          `Всего единиц: ${products.reduce((s, p) => s + p.stock, 0)} шт.`,
          `Закончились: ${zero.length > 0 ? zero.map((p) => p.name).join(', ') : 'нет'}`,
          `Мало (1–5): ${low.length > 0 ? low.map((p) => `${p.name} (${p.stock})`).join(', ') : 'нет'}`,
        ].join('\n'),
        this.getOwnerReplyKeyboard()
      );
      return;
    }
    if (text.startsWith('/unblock')) {
      const arg = text.replace('/unblock', '').trim();
      const phone = validatePhone(arg);
      if (!this.auth || !phone.valid || !phone.digits) {
        await this.send(chatId, 'Использование: /unblock +992 92 777-45-67');
        return;
      }
      await this.auth.unblock({ phoneDigits: phone.digits });
      await this.send(chatId, `✅ Номер ${phone.formatted} разблокирован.`);
      return;
    }
    if (text.startsWith('/block')) {
      const arg = text.replace('/block', '').trim();
      const phone = validatePhone(arg);
      if (!this.auth || !phone.valid || !phone.digits) {
        await this.send(chatId, 'Использование: /block +992 92 777-45-67');
        return;
      }
      await this.auth.block({ phoneDigits: phone.digits }, 'Заблокирован владельцем вручную');
      await this.send(chatId, `🚫 Номер ${phone.formatted} заблокирован: заказы и сообщения с него не принимаются.`);
      return;
    }

    if (msg.photo && msg.photo.length > 0) {
      await this.handleOwnerPhotoMessage(msg, ownerId, chatId, session);
      return;
    }
    if (session.mode === 'add') {
      await this.handleOwnerAddTextStep(text, ownerId, chatId, session);
      return;
    }
    if (session.mode === 'edit') {
      await this.handleOwnerEditTextStep(text, ownerId, chatId, session);
      return;
    }
    if (session.mode === 'reply') {
      if (text.length < 1) return;
      const ok = await this.send(session.clientId, `💬 Ответ от владельца (${CLUB_CONTACT.ownerName}):\n\n${text.slice(0, 3500)}`);
      await this.setAdmin(ownerId, { mode: 'idle' });
      await this.send(
        chatId,
        ok
          ? '✅ Ответ отправлен клиенту.'
          : '⚠️ Не доставлено: клиент заблокировал бота или ещё ни разу ему не писал. Позвоните клиенту.',
        this.getOwnerReplyKeyboard()
      );
      return;
    }

    await this.sendOwnerMainMenu(chatId, 'Используйте кнопки меню ниже.');
  }

  private async handleOwnerPhotoMessage(
    msg: TelegramMessage,
    ownerId: number,
    chatId: number,
    session: AdminSession
  ): Promise<void> {
    if (!msg.photo || msg.photo.length === 0) return;
    const largest = msg.photo[msg.photo.length - 1];
    const wantsPhoto =
      (session.mode === 'add' && session.step === 'photo') || (session.mode === 'edit' && session.field === 'photo');
    if (!wantsPhoto) {
      await this.send(
        chatId,
        '📸 Чтобы прикрепить фото, нажмите «➕ Добавить товар» или откройте товар в «📦 Товары» → «🖼 Фото».'
      );
      return;
    }
    let savedPath = '';
    if (this.photoMode === 'telegram') {
      // Photo stays in Telegram; the site shows it through /api/photo/<file_id>
      if (!/^[A-Za-z0-9_-]{10,200}$/.test(largest.file_id)) {
        await this.send(chatId, '❌ Telegram прислал некорректный файл. Попробуйте другое фото.');
        return;
      }
      savedPath = `/api/photo/${largest.file_id}`;
    } else {
      if (!this.transport.downloadPhoto) {
        await this.send(chatId, '⚠️ Загрузка фото не настроена на сервере.');
        return;
      }
      try {
        const downloaded = await this.transport.downloadPhoto(largest.file_id);
        savedPath = await this.store.saveUploadedImage(downloaded.buffer, downloaded.extension);
      } catch (err) {
        await this.send(chatId, `❌ Не удалось сохранить фото: ${err instanceof Error ? err.message : 'ошибка'}`);
        return;
      }
    }

    if (session.mode === 'add') {
      await this.finalizeAddProduct(ownerId, chatId, session.draft, savedPath);
      return;
    }
    if (session.mode === 'edit') {
      const updated = await this.store.updateProduct(session.productId, { imageKey: savedPath }, `tg_${ownerId}`);
      await this.setAdmin(ownerId, { mode: 'idle' });
      if (!updated.ok) {
        await this.send(chatId, `❌ ${updated.error}`);
        return;
      }
      await this.send(chatId, `✅ Фото «${updated.product.name}» обновлено — уже на сайте и в приложении.`);
      await this.sendProductCard(chatId, updated.product.id, 0);
    }
  }

  private async finalizeAddProduct(
    ownerId: number,
    chatId: number,
    draft: Partial<ProductInput>,
    imageKey: string
  ): Promise<void> {
    const result = await this.store.createProduct(
      {
        name: draft.name || 'Новый товар',
        category: draft.category || 'Accessories',
        price: draft.price ?? 0,
        stock: draft.stock ?? 1,
        sizes: draft.sizes || 'Standard',
        variants: draft.variants || 'Стандарт',
        description: draft.description || 'Оригинальная экипировка UsmonovTeam.',
        imageKey,
        featured: Boolean(draft.featured),
      },
      `tg_${ownerId}`
    );
    await this.setAdmin(ownerId, { mode: 'idle' });
    if (!result.ok) {
      await this.send(chatId, `❌ Не удалось создать товар: ${result.error}`, this.getOwnerReplyKeyboard());
      return;
    }
    await this.send(
      chatId,
      `✅ Товар добавлен в базу и уже виден на сайте!\n\n${this.formatProductCardText(result.product)}`,
      this.getProductCardMarkup(result.product, 0)
    );
  }

  private async askNextAddStep(chatId: number, step: Extract<AdminSession, { mode: 'add' }>['step']) {
    const prompts: Record<string, [string, TelegramReplyMarkup | undefined]> = {
      price: ['Шаг 3/7: цена в сомони (число, например 950):', undefined],
      stock: ['Шаг 4/7: количество на складе (целое число, например 12):', undefined],
      sizes: [
        'Шаг 5/7: размеры через запятую (39, 40, 41 или S, M, L):',
        { inline_keyboard: [[{ text: '⏭ S, M, L, XL', callback_data: 'a:skip:sz' }]] },
      ],
      variants: [
        'Шаг 6/7: расцветка / особенность модели (например: Чёрный / Золото):',
        { inline_keyboard: [[{ text: '⏭ Пропустить', callback_data: 'a:skip:var' }]] },
      ],
      description: [
        'Шаг 7/7: короткое описание для покупателей (до 600 символов):',
        { inline_keyboard: [[{ text: '⏭ Стандартное описание', callback_data: 'a:skip:desc' }]] },
      ],
      photo: [
        '📸 Последний шаг: отправьте фото товара в этот чат.',
        { inline_keyboard: [[{ text: '⏭ Сохранить без фото', callback_data: 'a:skip:img' }]] },
      ],
    };
    const [text, markup] = prompts[step] || ['', undefined];
    if (text) await this.send(chatId, text, markup);
  }

  private async handleOwnerAddTextStep(
    text: string,
    ownerId: number,
    chatId: number,
    session: Extract<AdminSession, { mode: 'add' }>
  ): Promise<void> {
    if (!text) {
      await this.send(chatId, 'Отправьте текстовое значение (или /cancel).');
      return;
    }
    switch (session.step) {
      case 'category':
        await this.send(chatId, 'Выберите категорию кнопками выше или нажмите «❌ Отмена».');
        return;
      case 'name':
        if (text.length < 2 || text.length > 100) {
          await this.send(chatId, 'Название — от 2 до 100 символов. Попробуйте снова:');
          return;
        }
        session.draft.name = text;
        session.step = 'price';
        break;
      case 'price': {
        const price = Number(text.replace(',', '.').replace(/\s+/g, ''));
        if (!Number.isFinite(price) || price < 0 || price > 100000) {
          await this.send(chatId, 'Введите цену от 0 до 100000 (например: 850):');
          return;
        }
        session.draft.price = Math.round(price * 100) / 100;
        session.step = 'stock';
        break;
      }
      case 'stock': {
        const stock = Number(text.replace(/\s+/g, ''));
        if (!Number.isInteger(stock) || stock < 0 || stock > 100000) {
          await this.send(chatId, 'Введите целое количество от 0 до 100000:');
          return;
        }
        session.draft.stock = stock;
        session.step = 'sizes';
        break;
      }
      case 'sizes':
        if (text.length > 80) {
          await this.send(chatId, 'Слишком длинно (макс. 80 символов).');
          return;
        }
        session.draft.sizes = text;
        session.step = 'variants';
        break;
      case 'variants':
        if (text.length > 120) {
          await this.send(chatId, 'Слишком длинно (макс. 120 символов).');
          return;
        }
        session.draft.variants = text;
        session.step = 'description';
        break;
      case 'description':
        if (text.length < 2 || text.length > 600) {
          await this.send(chatId, 'Описание — от 2 до 600 символов.');
          return;
        }
        session.draft.description = text;
        session.step = 'photo';
        break;
      case 'photo':
        await this.send(chatId, '📸 Отправьте именно фото или нажмите «⏭ Сохранить без фото».', {
          inline_keyboard: [[{ text: '⏭ Сохранить без фото', callback_data: 'a:skip:img' }]],
        });
        return;
    }
    await this.setAdmin(ownerId, session);
    await this.askNextAddStep(chatId, session.step);
  }

  private async handleOwnerEditTextStep(
    text: string,
    ownerId: number,
    chatId: number,
    session: Extract<AdminSession, { mode: 'edit' }>
  ): Promise<void> {
    if (session.field === 'photo') {
      await this.send(chatId, '📸 Отправьте новое фото товара (или /cancel).');
      return;
    }
    const by = `tg_${ownerId}`;
    let result: CatalogResult;
    if (session.field === 'stock') {
      const exact = Number(text.replace(/\s+/g, ''));
      if (!Number.isInteger(exact) || exact < 0 || exact > 100000) {
        await this.send(chatId, 'Введите целое число от 0 до 100000:');
        return;
      }
      result = await this.store.adjustStock(session.productId, { exact }, by);
    } else if (session.field === 'price') {
      const price = Number(text.replace(',', '.').replace(/\s+/g, ''));
      if (!Number.isFinite(price) || price < 0 || price > 100000) {
        await this.send(chatId, 'Введите цену числом от 0 до 100000:');
        return;
      }
      result = await this.store.updateProduct(session.productId, { price }, by);
    } else {
      result = await this.store.updateProduct(session.productId, { [session.field]: text }, by);
    }

    if (!result.ok) {
      await this.send(chatId, `❌ ${result.error} Попробуйте ещё раз или /cancel.`);
      return;
    }
    await this.setAdmin(ownerId, { mode: 'idle' });
    await this.send(chatId, '✅ Сохранено — изменения уже на сайте и в приложении.');
    await this.sendProductCard(chatId, result.product.id, 0);
  }

  // ===========================================================================
  // CALLBACKS
  // ===========================================================================

  private async handleCallbackQuery(query: TelegramCallbackQuery): Promise<void> {
    const fromId = query.from.id;
    // Buttons only work in the private chat they were sent to
    if (query.message && (query.message.chat.type !== 'private' || query.message.chat.id !== fromId)) {
      await this.transport.answerCallbackQuery?.(query.id);
      return;
    }
    const chatId = query.message?.chat.id ?? fromId;
    const messageId = query.message?.message_id;
    const data = String(query.data || '');
    const isOwner = this.isOwner(fromId);

    // STRICT SECURITY GATE: admin/order/reply callbacks only for owners
    if (/^(a|o|r):/.test(data) && !isOwner) {
      await this.transport.answerCallbackQuery?.(query.id, 'Доступ запрещён: это действие доступно только владельцу.');
      return;
    }

    if (data.startsWith('o:')) {
      await this.handleOrderCallback(query, data, chatId, messageId);
      return;
    }

    await this.transport.answerCallbackQuery?.(query.id);

    if (data.startsWith('c:')) {
      await this.handleClientCallback(data, fromId, chatId, messageId);
      return;
    }
    if (data.startsWith('r:')) {
      const clientId = Number(data.split(':')[1]);
      if (!clientId) return;
      await this.setAdmin(fromId, { mode: 'reply', clientId, clientName: 'клиент' });
      await this.send(chatId, '✍️ Напишите ответ — он придёт клиенту от имени бота. /cancel — отмена.');
      return;
    }
    if (!data.startsWith('a:')) return;

    if (data === 'a:x') {
      await this.setAdmin(fromId, { mode: 'idle' });
      await this.sendOwnerMainMenu(chatId, '↩️ Отменено.');
      return;
    }
    if (data === 'a:add') {
      await this.startAddWizard(chatId, fromId);
      return;
    }
    if (data.startsWith('a:l:')) {
      await this.sendOwnerProductList(chatId, Number(data.slice(4)) || 0, messageId);
      return;
    }
    if (data.startsWith('a:v:')) {
      const [, , productId, page] = data.split(':');
      await this.sendProductCard(chatId, productId, Number(page) || 0, messageId);
      return;
    }
    if (data.startsWith('a:s:')) {
      const [, , productId, deltaRaw] = data.split(':');
      const existing = this.store.getProductById(productId);
      if (!existing) {
        await this.send(chatId, '⚠️ Товар не найден.');
        return;
      }
      const nextStock = Math.max(0, existing.stock + (Number(deltaRaw) || 0));
      const updated = await this.store.adjustStock(productId, { exact: nextStock }, `tg_${fromId}`);
      if (updated.ok) await this.sendProductCard(chatId, productId, 0, messageId);
      return;
    }
    if (data.startsWith('a:f:')) {
      const productId = data.slice(4);
      const existing = this.store.getProductById(productId);
      if (existing) {
        await this.store.updateProduct(productId, { featured: !existing.featured }, `tg_${fromId}`);
        await this.sendProductCard(chatId, productId, 0, messageId);
      }
      return;
    }
    if (data.startsWith('a:d0:')) {
      const productId = data.slice(5);
      const existing = this.store.getProductById(productId);
      if (!existing) {
        await this.sendOwnerProductList(chatId, 0, messageId);
        return;
      }
      await this.sendOrEdit(
        chatId,
        `🗑 Удалить «${existing.name}»?\nТовар сразу исчезнет с сайта и из приложения.`,
        {
          inline_keyboard: [
            [
              { text: '⚠️ Да, удалить', callback_data: `a:d1:${productId}` },
              { text: '↩️ Отмена', callback_data: `a:v:${productId}:0` },
            ],
          ],
        },
        messageId
      );
      return;
    }
    if (data.startsWith('a:d1:')) {
      const res = await this.store.deleteProduct(data.slice(5));
      const text = res.ok ? `✅ «${res.deleted.name}» удалён из базы и с сайта.` : `❌ ${res.error}`;
      await this.sendOrEdit(
        chatId,
        text,
        { inline_keyboard: [[{ text: '📦 К списку', callback_data: 'a:l:0' }]] },
        messageId
      );
      return;
    }
    if (data.startsWith('a:e:')) {
      const [, , code, productId] = data.split(':');
      const fieldMap: Record<string, { field: EditableField; prompt: string }> = {
        k: { field: 'stock', prompt: '🔢 Точное количество на складе:' },
        p: { field: 'price', prompt: '💰 Новая цена в сомони:' },
        n: { field: 'name', prompt: '✏️ Новое название (2–100 символов):' },
        z: { field: 'sizes', prompt: '📏 Размеры через запятую:' },
        v: { field: 'variants', prompt: '🎨 Расцветка / вариант:' },
        d: { field: 'description', prompt: '📝 Новое описание:' },
        i: { field: 'photo', prompt: '🖼 Отправьте новое фото товара:' },
      };
      const target = fieldMap[code];
      if (!target) return;
      await this.setAdmin(fromId, { mode: 'edit', productId, field: target.field });
      await this.send(chatId, `${target.prompt}\n(отмена — /cancel)`);
      return;
    }
    if (data.startsWith('a:c:')) {
      const category = ORDERED_CATEGORIES[Number(data.slice(4))];
      const session = await this.getAdmin(fromId);
      if (!category || !session || session.mode !== 'add') return;
      session.draft.category = category;
      session.step = 'name';
      await this.setAdmin(fromId, session);
      await this.send(chatId, `Категория: ${CATEGORY_LABELS_RU[category]}\n\nШаг 2/7: название товара:`);
      return;
    }
    if (data.startsWith('a:skip:')) {
      const kind = data.slice(7);
      const session = await this.getAdmin(fromId);
      if (!session || session.mode !== 'add') return;
      if (kind === 'sz' && session.step === 'sizes') {
        session.draft.sizes = 'S, M, L, XL';
        session.step = 'variants';
      } else if (kind === 'var' && session.step === 'variants') {
        session.draft.variants = 'Фирменная серия UsmonovTeam';
        session.step = 'description';
      } else if (kind === 'desc' && session.step === 'description') {
        session.draft.description =
          'Оригинальная борцовская экипировка UsmonovTeam для тренировок и соревнований.';
        session.step = 'photo';
      } else if (kind === 'img' && session.step === 'photo') {
        const visual = session.draft.category === 'Apparel' ? 'studio_rashguard' : 'studio_wraps';
        await this.finalizeAddProduct(fromId, chatId, session.draft, visual);
        return;
      } else {
        return;
      }
      await this.setAdmin(fromId, session);
      await this.askNextAddStep(chatId, session.step);
    }
  }

  private async handleOrderCallback(
    query: TelegramCallbackQuery,
    data: string,
    chatId: number,
    messageId?: number
  ): Promise<void> {
    if (!this.orders) {
      await this.transport.answerCallbackQuery?.(query.id, 'Модуль заказов не подключён.');
      return;
    }
    const [, action, id] = data.split(':');
    const order = await this.orders.getOrder(id);
    if (!order) {
      await this.transport.answerCallbackQuery?.(query.id, 'Заказ не найден.');
      return;
    }
    let updated: StoredOrder | null;
    if (action === 'block') {
      updated = await this.orders.setStatus(id, 'cancelled');
      await this.auth?.block(
        { phoneDigits: order.customerSub, telegramId: order.telegramId },
        `Фейковый заказ ${order.number}`
      );
    } else if (['confirmed', 'shipped', 'completed', 'cancelled'].includes(action)) {
      updated = await this.orders.setStatus(id, action as OrderStatus);
    } else {
      return;
    }
    await this.transport.answerCallbackQuery?.(
      query.id,
      action === 'block' ? '🚫 Заказ отменён, номер заблокирован.' : undefined
    );
    if (!updated) return;
    const suffix = action === 'block' ? '\n\n🚫 Номер заблокирован (разблокировать: /unblock номер)' : '';
    await this.sendOrEdit(
      chatId,
      formatOrderForOwner(id, updated) + suffix,
      this.orderActionMarkup(id, updated.status),
      messageId
    );
  }

  // ===========================================================================
  // CLIENT FLOW (everyone who is not the owner)
  // ===========================================================================

  private getClientReplyKeyboard(): TelegramReplyMarkup {
    return {
      keyboard: [
        [{ text: CLIENT_BTN.catalog }, { text: CLIENT_BTN.site }],
        [{ text: CLIENT_BTN.message }, { text: CLIENT_BTN.orders }],
        [{ text: CLIENT_BTN.info }],
      ],
      resize_keyboard: true,
      is_persistent: true,
    };
  }

  private getClientPhoneMarkup(): TelegramReplyMarkup {
    return {
      keyboard: [[{ text: '📱 Поделиться номером', request_contact: true }], [{ text: CLIENT_BTN.cancel }]],
      resize_keyboard: true,
      one_time_keyboard: true,
    };
  }

  private async sendClientWelcome(chatId: number, firstName?: string): Promise<void> {
    const site = this.siteButton('🌐 Открыть магазин');
    await this.send(
      chatId,
      [
        `🤼 Салом${firstName ? `, ${firstName}` : ''}! Это бот зала вольной борьбы UsmonovTeam (Худжанд).`,
        ``,
        `Здесь вы можете:`,
        `🛍 посмотреть экипировку и цены`,
        `🌐 открыть сайт и оформить заказ`,
        `✉️ написать владельцу — ${CLUB_CONTACT.ownerName}`,
        `📦 следить за своими заказами`,
      ].join('\n'),
      this.getClientReplyKeyboard()
    );
    if (site) {
      await this.send(chatId, 'Магазин открывается прямо внутри Telegram 👇', { inline_keyboard: [[site]] });
    }
  }

  private async sendClientCatalog(chatId: number, page = 0, editMessageId?: number): Promise<void> {
    const products = this.store.listProducts().filter((p) => p.stock > 0);
    if (products.length === 0) {
      await this.send(chatId, 'Сейчас каталог обновляется. Загляните чуть позже 🙏');
      return;
    }
    const totalPages = Math.max(1, Math.ceil(products.length / CLIENT_PAGE));
    const safePage = Math.max(0, Math.min(page, totalPages - 1));
    const rows: TelegramInlineButton[][] = products
      .slice(safePage * CLIENT_PAGE, (safePage + 1) * CLIENT_PAGE)
      .map((p) => [
        { text: `${p.name.length > 30 ? `${p.name.slice(0, 29)}…` : p.name} — ${p.price} с.`, callback_data: `c:p:${p.id}` },
      ]);
    const nav: TelegramInlineButton[] = [];
    if (safePage > 0) nav.push({ text: '⬅️', callback_data: `c:cat:${safePage - 1}` });
    nav.push({ text: `${safePage + 1}/${totalPages}`, callback_data: `c:cat:${safePage}` });
    if (safePage < totalPages - 1) nav.push({ text: '➡️', callback_data: `c:cat:${safePage + 1}` });
    rows.push(nav);
    await this.sendOrEdit(chatId, `🛍 Экипировка в наличии (${products.length}):`, { inline_keyboard: rows }, editMessageId);
  }

  private async sendClientProduct(chatId: number, productId: string): Promise<void> {
    const p = this.store.getProductById(productId);
    if (!p) {
      await this.send(chatId, 'Этот товар уже недоступен.');
      return;
    }
    const caption = [
      `${p.name}`,
      `💰 ${formatCurrency(p.price)}  ·  ${p.stock > 0 ? `в наличии ${p.stock} шт.` : 'нет в наличии'}`,
      `📏 Размеры: ${p.sizes}`,
      ``,
      p.description,
    ].join('\n');
    const orderBtn = this.siteButton('🛒 Заказать', `/?product=${encodeURIComponent(p.id)}`);
    const markup: TelegramReplyMarkup = {
      inline_keyboard: [
        ...(orderBtn ? [[orderBtn]] : []),
        [
          { text: '✉️ Спросить владельца', callback_data: 'c:msg' },
          { text: '⬅️ Каталог', callback_data: 'c:cat:0' },
        ],
      ],
    };
    const photo = p.imageKey.startsWith('/api/photo/')
      ? p.imageKey.slice('/api/photo/'.length) // Telegram file_id can be sent as is
      : absoluteImageUrl(p.imageKey, this.appUrl);
    if (photo && this.transport.sendPhoto) {
      const sent = await this.transport.sendPhoto(chatId, photo, caption.slice(0, 1000), markup).catch(() => false);
      if (sent) return;
    }
    await this.send(chatId, caption, markup);
  }

  private async sendClientOrders(chatId: number, clientId: number): Promise<void> {
    const list = this.orders ? await this.orders.listByTelegram(clientId) : [];
    if (list.length === 0) {
      const site = this.siteButton('🛍 Перейти в магазин');
      await this.send(
        chatId,
        'У вас пока нет заказов. Войдите на сайте «через Telegram», чтобы заказы и статусы появились здесь.',
        site ? { inline_keyboard: [[site]] } : undefined
      );
      return;
    }
    await this.send(
      chatId,
      [
        '📦 Ваши заказы:',
        '',
        ...list.slice(0, 10).map((o) => `${o.number} · ${formatCurrency(o.total)} · ${ORDER_STATUS_LABELS[o.status]}`),
      ].join('\n')
    );
  }

  private async sendClientInfo(chatId: number): Promise<void> {
    await this.send(
      chatId,
      [
        `🤼 UsmonovTeam — зал вольной борьбы, г. Худжанд`,
        `Тренер и владелец: ${CLUB_CONTACT.ownerName}`,
        `📞 ${CLUB_CONTACT.phoneFormatted}`,
        ``,
        `📅 Тренировки`,
        `Пн, Ср, Пт: 16:00–17:30 · 17:30–19:30 · 19:30–21:00`,
        `Суббота: кросс`,
        this.appUrl ? `\n🌐 ${this.appUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      this.getClientReplyKeyboard()
    );
  }

  private async startClientMessage(chatId: number, clientId: number): Promise<void> {
    const prev = await this.getClient(clientId);
    if (prev?.name && prev.phoneFormatted) {
      await this.setClient(clientId, { ...prev, step: 'message' });
      await this.send(chatId, `✍️ ${prev.name}, напишите ваше сообщение владельцу:`, this.getClientReplyKeyboard());
      return;
    }
    await this.setClient(clientId, { step: 'name', draftMessage: prev?.draftMessage });
    await this.send(chatId, 'Шаг 1/3: как вас зовут? (имя и фамилия)', { remove_keyboard: true });
  }

  private async handleClientCallback(data: string, clientId: number, chatId: number, messageId?: number) {
    if (data === 'c:msg') return this.startClientMessage(chatId, clientId);
    if (data.startsWith('c:cat:')) return this.sendClientCatalog(chatId, Number(data.slice(6)) || 0, messageId);
    if (data.startsWith('c:p:')) return this.sendClientProduct(chatId, data.slice(4));
  }

  private async handleClientMessage(msg: TelegramMessage, clientId: number, chatId: number): Promise<void> {
    const text = (msg.text || '').trim();
    const session: ClientSession = (await this.getClient(clientId)) || { step: 'idle' };

    // Phone sign-in for the website/app: /start login_<token>
    if (text.startsWith('/start login_')) {
      const token = text.slice('/start login_'.length).trim();
      if (!this.auth || !(await this.auth.getTelegramLogin(token))) {
        await this.send(chatId, '⏳ Ссылка для входа устарела. Нажмите «Войти через Telegram» на сайте ещё раз.', this.getClientReplyKeyboard());
        return;
      }
      await this.setClient(clientId, { ...session, step: 'login', loginToken: token });
      await this.send(
        chatId,
        '🔐 Подтверждение номера для сайта UsmonovTeam\n\nНажмите кнопку «📱 Поделиться номером» ниже — Telegram передаст ваш настоящий номер. Вводить вручную не нужно.',
        this.getClientPhoneMarkup()
      );
      return;
    }

    // Order sent from the site/app as text (fallback when the site could not submit it itself)
    if (text === '/start order') {
      await this.setClient(clientId, { ...session, step: 'idle' });
      await this.send(
        chatId,
        '🛒 Текст заказа уже скопирован. Вставьте его сюда (нажмите и удерживайте поле ввода → «Вставить») и отправьте — заказ сразу уйдёт владельцу.',
        this.getClientReplyKeyboard()
      );
      return;
    }
    if (text === '/start orders') return this.sendClientOrders(chatId, clientId);
    // «Записаться на тренировку» on the site
    if (text === '/start signup') {
      const request = '🤼 Хочу записаться на тренировку по вольной борьбе.';
      if (session.name && session.phoneFormatted) {
        await this.dispatchClientMessageToOwner(clientId, chatId, msg.from, session, request);
        return;
      }
      await this.setClient(clientId, { step: 'name', draftMessage: request });
      await this.send(
        chatId,
        `🤼 Запись на тренировку в зал UsmonovTeam\n\nКак зовут спортсмена? Напишите имя и фамилию.`,
        { remove_keyboard: true }
      );
      return;
    }
    if (/^Заказ UsmonovTeam/i.test(text)) {
      await this.forwardPastedOrder(clientId, chatId, msg.from, text);
      return;
    }

    if (msg.contact) {
      await this.handleClientContact(msg, clientId, chatId, session);
      return;
    }

    if (text === '/cancel' || text === CLIENT_BTN.cancel) {
      await this.setClient(clientId, { step: 'idle', name: session.name, phoneFormatted: session.phoneFormatted });
      await this.send(chatId, '↩️ Отменено.', this.getClientReplyKeyboard());
      return;
    }
    if (text === '/start' || text === '/help' || text === '/menu') {
      await this.setClient(clientId, { step: 'idle', name: session.name, phoneFormatted: session.phoneFormatted });
      await this.sendClientWelcome(chatId, msg.from?.first_name);
      return;
    }
    if (['/admin', '/add', '/list', '/orders_admin'].includes(text)) {
      await this.send(chatId, 'Управление магазином доступно только владельцу.', this.getClientReplyKeyboard());
      return;
    }
    if (text === CLIENT_BTN.catalog || text === '/catalog') return this.sendClientCatalog(chatId, 0);
    if (text === CLIENT_BTN.info || text === '/contacts') return this.sendClientInfo(chatId);
    if (text === CLIENT_BTN.orders || text === '/myorders') return this.sendClientOrders(chatId, clientId);
    if (text === CLIENT_BTN.site || text === '/site') {
      const btn = this.siteButton();
      await this.send(
        chatId,
        this.appUrl ? `🌐 ${this.appUrl}` : 'Сайт скоро будет доступен.',
        btn ? { inline_keyboard: [[btn]] } : this.getClientReplyKeyboard()
      );
      return;
    }
    if (text === CLIENT_BTN.message || text === '/message') return this.startClientMessage(chatId, clientId);

    if (session.step === 'login') {
      await this.send(chatId, 'Нажмите кнопку «📱 Поделиться номером» ниже 👇', this.getClientPhoneMarkup());
      return;
    }

    if (session.step === 'name') {
      const nameCheck = validateHumanName(text);
      if (!nameCheck.valid || !nameCheck.normalized) {
        await this.send(chatId, `⚠️ ${nameCheck.error || 'Введите настоящее имя.'}`);
        return;
      }
      await this.setClient(clientId, { ...session, name: nameCheck.normalized, step: 'phone' });
      await this.send(
        chatId,
        `Приятно познакомиться, ${nameCheck.normalized}!\n\nШаг 2/3: нажмите «📱 Поделиться номером» — так владелец сможет вам перезвонить.`,
        this.getClientPhoneMarkup()
      );
      return;
    }

    if (session.step === 'phone') {
      // Anti-prank: only a contact shared via the Telegram button is accepted (it proves ownership)
      await this.send(
        chatId,
        '🔒 Для защиты от фейков номер принимается только кнопкой «📱 Поделиться номером».',
        this.getClientPhoneMarkup()
      );
      return;
    }

    if (session.step === 'message') {
      if (text.length < 3 || text.length > 1000) {
        await this.send(chatId, 'Сообщение — от 3 до 1000 символов:');
        return;
      }
      await this.dispatchClientMessageToOwner(clientId, chatId, msg.from, session, text);
      return;
    }

    // Idle: user typed a question straight away — keep it as a draft and introduce themselves
    if (text.length >= 3 && !text.startsWith('/')) {
      if (session.name && session.phoneFormatted) {
        await this.dispatchClientMessageToOwner(clientId, chatId, msg.from, session, text.slice(0, 1000));
        return;
      }
      await this.setClient(clientId, { step: 'name', draftMessage: text.slice(0, 1000) });
      await this.send(
        chatId,
        `📝 Сообщение сохранено. Чтобы передать его владельцу, представьтесь.\n\nКак вас зовут? (имя и фамилия)`,
        { remove_keyboard: true }
      );
      return;
    }

    await this.sendClientWelcome(chatId, msg.from?.first_name);
  }

  private async handleClientContact(
    msg: TelegramMessage,
    clientId: number,
    chatId: number,
    session: ClientSession
  ): Promise<void> {
    const contact = msg.contact!;
    if (!contact.user_id || contact.user_id !== clientId) {
      await this.send(chatId, '⚠️ Отправьте СВОЙ номер кнопкой «📱 Поделиться номером», а не чужой контакт.', this.getClientPhoneMarkup());
      return;
    }

    if (session.step === 'login' && session.loginToken && this.auth) {
      const res = await this.auth.completeTelegramLogin(session.loginToken, contact, clientId);
      await this.setClient(clientId, {
        step: 'idle',
        name: res.ok ? res.name : session.name,
        phoneFormatted: res.ok ? res.phone : session.phoneFormatted,
      });
      if (!res.ok) {
        await this.send(chatId, `❌ ${res.error}`, this.getClientReplyKeyboard());
        return;
      }
      await this.send(
        chatId,
        `✅ Номер ${res.phone} подтверждён!\n\nВернитесь на сайт или в приложение — вход выполнится автоматически. Статусы заказов будут приходить сюда.`,
        this.getClientReplyKeyboard()
      );
      return;
    }

    const phoneCheck = validateClientTelegramPhone(contact.phone_number, true);
    if (!phoneCheck.valid || !phoneCheck.formatted) {
      await this.send(chatId, `⚠️ ${phoneCheck.error || 'Некорректный номер.'}`, this.getClientPhoneMarkup());
      return;
    }
    const name =
      session.name ||
      validateHumanName([contact.first_name, contact.last_name].filter(Boolean).join(' ')).normalized ||
      msg.from?.first_name ||
      'Клиент';
    const next: ClientSession = { ...session, name, phoneFormatted: phoneCheck.formatted, step: 'message' };
    await this.setClient(clientId, next);
    if (session.draftMessage) {
      await this.dispatchClientMessageToOwner(clientId, chatId, msg.from, next, session.draftMessage);
      return;
    }
    await this.send(
      chatId,
      `✅ Номер ${phoneCheck.formatted} подтверждён.\n\nШаг 3/3: напишите сообщение для владельца:`,
      this.getClientReplyKeyboard()
    );
  }

  private async dispatchClientMessageToOwner(
    clientId: number,
    clientChatId: number,
    fromUser: TelegramUser | undefined,
    session: ClientSession,
    messageText: string
  ): Promise<void> {
    const digits = (session.phoneFormatted || '').replace(/\D/g, '');
    if (this.auth && (await this.auth.isBlocked(digits, clientId))) {
      await this.send(clientChatId, 'Отправка сообщений ограничена владельцем.');
      return;
    }
    if (!(await this.messageBurst.hit(String(clientId))) || !(await this.messageDaily.hit(String(clientId)))) {
      await this.send(clientChatId, '⏳ Анти-спам: подождите немного перед следующим сообщением.');
      return;
    }

    const name = session.name || 'Клиент';
    const phone = session.phoneFormatted || 'не указан';
    const username = fromUser?.username ? `@${fromUser.username}` : '';
    const delivered = await this.sendToOwners(
      [
        `✉️ Сообщение от клиента`,
        `━━━━━━━━━━━━━━━━━━━━`,
        `👤 ${name} ${username}`.trim(),
        `📱 ${phone} ✓ (Telegram)`,
        ``,
        messageText,
      ].join('\n'),
      this.replyButton(clientId)
    );

    if (!delivered) {
      // Keep the draft so the customer can retry
      await this.setClient(clientId, { ...session, step: 'message', draftMessage: messageText });
      await this.send(clientChatId, '⚠️ Не удалось доставить владельцу. Пожалуйста, позвоните: ' + CLUB_CONTACT.phoneFormatted, this.getClientReplyKeyboard());
      return;
    }
    await this.setClient(clientId, { step: 'idle', name: session.name, phoneFormatted: session.phoneFormatted });
    await this.send(
      clientChatId,
      `✅ Отправлено владельцу (${CLUB_CONTACT.ownerName}). Ответ придёт сюда или на номер ${phone}.`,
      this.getClientReplyKeyboard()
    );
  }

  /** A complete order text pasted by a customer (sent from the cart via «Отправить через Telegram»). */
  private async forwardPastedOrder(clientId: number, chatId: number, from: TelegramUser | undefined, text: string): Promise<void> {
    if (this.auth && (await this.auth.isBlocked(undefined, clientId))) {
      await this.send(chatId, 'Оформление заказов для этого аккаунта ограничено владельцем.');
      return;
    }
    if (!(await this.messageBurst.hit(String(clientId))) || !(await this.messageDaily.hit(String(clientId)))) {
      await this.send(chatId, '⏳ Анти-спам: подождите немного перед следующим заказом.');
      return;
    }
    const who = [from?.first_name, from?.last_name].filter(Boolean).join(' ').slice(0, 80) || 'Клиент';
    const username = from?.username ? ` @${from.username}` : '';
    const delivered = await this.sendToOwners(
      [
        `🛒 Заказ через Telegram`,
        `━━━━━━━━━━━━━━━━━━━━`,
        `💬 ${who}${username} · ID ${clientId}`,
        ``,
        text.slice(0, 3000),
      ].join('\n'),
      this.replyButton(clientId, '↩️ Ответить клиенту')
    );
    if (!delivered) {
      await this.send(chatId, '⚠️ Не удалось доставить владельцу. Пожалуйста, позвоните: ' + CLUB_CONTACT.phoneFormatted, this.getClientReplyKeyboard());
      return;
    }
    await this.send(
      chatId,
      `✅ Заказ передан владельцу (${CLUB_CONTACT.ownerName}). Он свяжется с вами по указанному номеру или ответит здесь.`,
      this.getClientReplyKeyboard()
    );
  }

  /** Website/app messages (verified session) forwarded to the owner. */
  async forwardWebsiteMessage(params: {
    name: string;
    phone: string;
    phoneVerified: boolean;
    topic: string;
    body: string;
    telegramId?: number;
  }): Promise<boolean> {
    // Only the body is free text, and it comes last, so it cannot pose as the bot's own lines
    const topic = params.topic.replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 80);
    const delivered = await this.sendToOwners(
      [
        `✉️ Сообщение с сайта`,
        `━━━━━━━━━━━━━━━━━━━━`,
        `👤 ${params.name}`,
        params.phoneVerified ? `📱 ${params.phone} ✓ (Telegram)` : `📱 ${params.phone} (введён на сайте)`,
        `📌 ${topic}`,
        ``,
        params.body,
      ].join('\n'),
      params.telegramId
        ? this.replyButton(params.telegramId, '↩️ Ответить в Telegram')
        : undefined
    );
    return delivered > 0;
  }
}
