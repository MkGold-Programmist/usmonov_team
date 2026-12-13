import crypto from 'node:crypto';
import {
  calculateCartTotals,
  formatCurrency,
  validateAddress,
  validateHumanName,
  type CartItem,
} from '../utils/storeLogic.js';
import type { CatalogStore } from './catalogStore.js';
import type { AuthService, CustomerSession } from './authService.js';
import { memoryLimiterFactory, type LimiterFactory, type RateLimit } from './rateLimiter.js';
import type { DocStore } from './docStore.js';

export type OrderStatus = 'new' | 'confirmed' | 'shipped' | 'completed' | 'cancelled';

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  new: '🆕 Новый',
  confirmed: '✅ Подтверждён',
  shipped: '🚚 Передан в доставку',
  completed: '🏁 Выполнен',
  cancelled: '❌ Отменён',
};

export interface OrderLineRecord {
  productId: string;
  name: string;
  size: string;
  quantity: number;
  price: number;
}

export interface StoredOrder {
  number: string;
  customerSub: string;
  customerName: string;
  phone: string;
  address: string;
  comment: string;
  telegramId?: number;
  verifiedVia: 'telegram' | 'sms' | 'phone';
  lines: OrderLineRecord[];
  itemCount: number;
  subtotal: number;
  shippingFee: number;
  total: number;
  status: OrderStatus;
  ipHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrderNotifier {
  /** Resolves true when at least one owner received the notification. */
  notifyOwnerNewOrder(id: string, order: StoredOrder): Promise<boolean>;
  notifyCustomer(order: StoredOrder, text: string): Promise<void>;
}

export interface PlaceOrderInput {
  customerName: unknown;
  address: unknown;
  comment?: unknown;
  items: unknown;
  /** Honeypot: real users never fill this hidden field */
  website?: unknown;
}

export type PlaceOrderResult =
  | { ok: true; id: string; order: StoredOrder; ownerNotified: boolean }
  | { ok: false; status: number; error: string };

const MAX_LINES = 20;
const MAX_QTY_PER_LINE = 20;
const MAX_OPEN_ORDERS_PER_PHONE = 3;

export function formatOrderForOwner(id: string, o: StoredOrder): string {
  return [
    `🛒 Заказ ${o.number}  ·  ${ORDER_STATUS_LABELS[o.status]}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `👤 ${o.customerName}`,
    o.verifiedVia === 'phone'
      ? `📱 ${o.phone}  (введён на сайте — позвоните для подтверждения)`
      : `📱 ${o.phone}  ✓ подтверждён (${o.verifiedVia === 'telegram' ? 'Telegram' : 'SMS'})`,
    o.telegramId ? `💬 Telegram ID: ${o.telegramId}` : '',
    `📍 ${o.address}`,
    o.comment ? `📝 ${o.comment}` : '',
    ``,
    ...o.lines.map((l) => `• ${l.name} (${l.size}) × ${l.quantity} = ${formatCurrency(l.price * l.quantity)}`),
    ``,
    `Товары: ${formatCurrency(o.subtotal)}`,
    `Доставка: ${o.shippingFee === 0 ? 'бесплатно' : formatCurrency(o.shippingFee)}`,
    `💳 Итого: ${formatCurrency(o.total)}`,
    `🆔 ${id}`,
  ]
    .filter((l) => l !== '')
    .join('\n');
}

export class OrderService {
  private readonly perPhoneBurst: RateLimit;
  private readonly perPhoneDaily: RateLimit;
  private readonly perIpHourly: RateLimit;
  private notifier: OrderNotifier | null = null;

  constructor(
    private readonly catalog: CatalogStore,
    private readonly orders: DocStore<StoredOrder>,
    private readonly auth: AuthService,
    limiter: LimiterFactory = memoryLimiterFactory
  ) {
    this.perPhoneBurst = limiter('order_burst', 1, 60_000);
    this.perPhoneDaily = limiter('order_daily', 6, 24 * 60 * 60_000);
    this.perIpHourly = limiter('order_ip', 10, 60 * 60_000);
  }

  setNotifier(notifier: OrderNotifier | null): void {
    this.notifier = notifier;
  }

  async placeOrder(session: CustomerSession, input: PlaceOrderInput, ip: string): Promise<PlaceOrderResult> {
    await this.catalog.refresh(0);
    if (input.website) {
      // Honeypot triggered — pretend success-like failure without details
      return { ok: false, status: 400, error: 'Не удалось оформить заказ.' };
    }

    if (await this.auth.isBlocked(session.sub, session.tg)) {
      return { ok: false, status: 403, error: 'Оформление заказов для этого номера ограничено владельцем.' };
    }

    const nameCheck = validateHumanName(String(input.customerName || session.name || ''));
    if (!nameCheck.valid || !nameCheck.normalized) {
      return { ok: false, status: 400, error: nameCheck.error || 'Укажите настоящее имя.' };
    }

    const addressCheck = validateAddress(String(input.address || ''));
    if (!addressCheck.valid || !addressCheck.normalized) {
      return { ok: false, status: 400, error: addressCheck.error || 'Укажите адрес.' };
    }

    const comment = String(input.comment || '').replace(/\s+/g, ' ').trim().slice(0, 300);

    if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > MAX_LINES) {
      return { ok: false, status: 400, error: 'Корзина пуста или содержит слишком много позиций.' };
    }

    // Build lines with authoritative server prices (never trust client totals)
    const lines: OrderLineRecord[] = [];
    const cartForTotals: CartItem[] = [];
    for (const raw of input.items as Array<Record<string, unknown>>) {
      const productId = String(raw?.productId || '');
      const quantity = Math.floor(Number(raw?.quantity || 0));
      const product = this.catalog.getProductById(productId);
      if (!product) {
        return { ok: false, status: 409, error: 'Один из товаров больше не продаётся. Обновите корзину.' };
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY_PER_LINE) {
        return { ok: false, status: 400, error: `Некорректное количество для «${product.name}».` };
      }
      const sizes = product.sizes.split(',').map((s) => s.trim()).filter(Boolean);
      const size = String(raw?.size || '').trim().slice(0, 20) || sizes[0] || 'Standard';
      if (sizes.length > 0 && !sizes.includes(size)) {
        return { ok: false, status: 400, error: `Размер «${size}» недоступен для «${product.name}».` };
      }
      lines.push({ productId, name: product.name, size, quantity, price: product.price });
      cartForTotals.push({ product, selectedSize: size, selectedVariant: product.variants, quantity });
    }

    // Abuse limits
    const ipHash = crypto.createHash('sha256').update(ip || 'unknown').digest('hex').slice(0, 16);
    if (!(await this.perIpHourly.hit(ipHash))) {
      return { ok: false, status: 429, error: 'Слишком много заказов с этого устройства. Попробуйте позже.' };
    }
    if (!(await this.perPhoneBurst.hit(session.sub))) {
      return { ok: false, status: 429, error: 'Подождите минуту перед следующим заказом.' };
    }
    const existing = await this.orders.where('customerSub', session.sub);
    const open = existing.filter((o) => o.status === 'new').length;
    if (open >= MAX_OPEN_ORDERS_PER_PHONE) {
      return {
        ok: false,
        status: 429,
        error: 'У вас уже есть несколько неподтверждённых заказов. Дождитесь звонка владельца.',
      };
    }
    if (!(await this.perPhoneDaily.hit(session.sub))) {
      return { ok: false, status: 429, error: 'Достигнут дневной лимит заказов для этого номера.' };
    }

    const reserve = await this.catalog.reserveStock(lines.map((l) => ({ productId: l.productId, quantity: l.quantity })));
    if (!reserve.ok) {
      return { ok: false, status: 409, error: reserve.error };
    }

    const totals = calculateCartTotals(cartForTotals);
    const now = new Date();
    const id = `ord_${now.getTime().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const order: StoredOrder = {
      number: `#UT-${now.getTime().toString(36).slice(-6).toUpperCase()}`,
      customerSub: session.sub,
      customerName: nameCheck.normalized,
      phone: session.phone,
      address: addressCheck.normalized,
      comment,
      telegramId: session.tg,
      verifiedVia: session.via,
      lines,
      itemCount: totals.itemCount,
      subtotal: totals.subtotal,
      shippingFee: totals.shippingFee,
      total: totals.total,
      status: 'new',
      ipHash,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    try {
      await this.orders.set(id, order);
    } catch (err) {
      await this.catalog.releaseStock(lines).catch(() => {});
      return { ok: false, status: 500, error: 'Не удалось сохранить заказ. Попробуйте ещё раз.' };
    }

    const ownerNotified = this.notifier
      ? await this.notifier.notifyOwnerNewOrder(id, order).catch((err) => {
          console.error('Owner notification failed:', err instanceof Error ? err.message : err);
          return false;
        })
      : false;

    return { ok: true, id, order, ownerNotified };
  }

  async listForCustomer(sub: string): Promise<Array<StoredOrder & { id: string }>> {
    const list = await this.orders.where('customerSub', sub);
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50);
  }

  async listByTelegram(telegramId: number): Promise<Array<StoredOrder & { id: string }>> {
    const list = await this.orders.where('telegramId', telegramId);
    return list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async listByStatus(statuses: OrderStatus[]): Promise<Array<StoredOrder & { id: string }>> {
    const all = (await Promise.all(statuses.map((s) => this.orders.where('status', s)))).flat();
    return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getOrder(id: string): Promise<StoredOrder | null> {
    return this.orders.get(id);
  }

  /** Owner action from Telegram. Cancelling returns the reserved stock. */
  async setStatus(id: string, status: OrderStatus): Promise<StoredOrder | null> {
    const order = await this.orders.get(id);
    if (!order) return null;
    if (order.status === status) return order;
    if (order.status === 'cancelled') return order; // final
    if (status === 'cancelled') {
      await this.catalog.releaseStock(order.lines).catch(() => {});
    }
    const updated: StoredOrder = { ...order, status, updatedAt: new Date().toISOString() };
    await this.orders.set(id, updated);

    const customerText: Partial<Record<OrderStatus, string>> = {
      confirmed: `✅ Ваш заказ ${order.number} подтверждён! Владелец свяжется с вами по номеру ${order.phone}.`,
      shipped: `🚚 Ваш заказ ${order.number} передан в доставку: ${order.address}.`,
      completed: `🏁 Заказ ${order.number} выполнен. Спасибо, что выбрали UsmonovTeam!`,
      cancelled: `❌ Заказ ${order.number} отменён. Если это ошибка — напишите владельцу через бота.`,
    };
    if (customerText[status]) {
      await this.notifier?.notifyCustomer(updated, customerText[status]!).catch(() => {});
    }
    return updated;
  }
}
