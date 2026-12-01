import React, { useEffect, useState } from 'react';
import { Minus, Plus, Trash2, Loader2, CheckCircle2, ShieldCheck, Phone, Send } from 'lucide-react';
import {
  buildOrderText,
  CLUB_CONTACT,
  validatePhone,
  calculateCartTotals,
  formatCurrency,
  PICKUP_ADDRESS,
  validateAddress,
  validateHumanName,
  type CartItem,
} from '../utils/storeLogic';
import { fmt, type TranslationStrings } from '../utils/i18n';
import { api, ApiError, openExternal, type StoredSession } from '../lib/api';
import { Sheet } from './Sheet';
import { ProductVisual } from './ProductVisual';

interface CartSheetProps {
  open: boolean;
  items: CartItem[];
  t: TranslationStrings;
  session: StoredSession | null;
  onClose: () => void;
  onUpdateQuantity: (index: number, delta: number) => void;
  onRemove: (index: number) => void;
  onRequireLogin: () => void;
  onOrderPlaced: () => void;
  onSessionInvalid: () => void;
  onGoShopping: () => void;
  /** false when the API server is unreachable: the order is sent via WhatsApp/Telegram instead */
  serverOnline: boolean;
  onServerOffline: () => void;
  botUrl: string;
}

const ADDRESS_KEY = 'ut_last_address';

export const CartSheet: React.FC<CartSheetProps> = ({
  open,
  items,
  t,
  session,
  onClose,
  onUpdateQuantity,
  onRemove,
  onRequireLogin,
  onOrderPlaced,
  onSessionInvalid,
  onGoShopping,
  serverOnline,
  onServerOffline,
  botUrl,
}) => {
  const [phone, setPhone] = useState(session?.user.phone || '+992 ');
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState(session?.user.name || '');
  const [mode, setMode] = useState<'delivery' | 'pickup'>('delivery');
  const [address, setAddress] = useState(() => {
    try {
      return localStorage.getItem(ADDRESS_KEY) || '';
    } catch {
      return '';
    }
  });
  const [comment, setComment] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState<{ number: string } | null>(null);

  useEffect(() => {
    if (session?.user.name) setName(session.user.name);
  }, [session?.user.name]);

  useEffect(() => {
    if (!open) {
      setPlaced(null);
      setError(null);
    }
  }, [open]);

  const totals = calculateCartTotals(items);
  const hasSoldOut = items.some((i) => i.product.stock <= 0 || i.quantity > i.product.stock);

  /** Offline fallback: validated order text sent straight to the owner. */
  const sendDirect = async (channel: 'whatsapp' | 'telegram') => {
    setError(null);
    setNotice(null);
    const nameCheck = validateHumanName(name);
    if (!nameCheck.valid) return setError(nameCheck.error || null);
    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.valid) return setError(phoneCheck.error || null);
    const addrCheck = validateAddress(mode === 'pickup' ? PICKUP_ADDRESS : address);
    if (!addrCheck.valid) return setError(addrCheck.error || null);
    const text = buildOrderText({
      items,
      name: nameCheck.normalized!,
      phone: phoneCheck.formatted!,
      address: addrCheck.normalized!,
      comment,
    });
    if (channel === 'whatsapp') {
      openExternal(`${CLUB_CONTACT.whatsappUrl}?text=${encodeURIComponent(text)}`);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setNotice(t.textCopied);
    } catch {
      // clipboard unavailable
    }
    // The bot asks the customer to paste the copied order and forwards it to the owner
    openExternal(`${botUrl}?start=order`);
  };

  const submit = async () => {
    setError(null);
    if (!session) {
      onRequireLogin();
      return;
    }
    const nameCheck = validateHumanName(name);
    if (!nameCheck.valid) {
      setError(nameCheck.error || null);
      return;
    }
    const finalAddress = mode === 'pickup' ? PICKUP_ADDRESS : address;
    const addrCheck = validateAddress(finalAddress);
    if (!addrCheck.valid) {
      setError(addrCheck.error || null);
      return;
    }
    setBusy(true);
    try {
      const data = await api<{ order: { number: string } }>('/api/orders', {
        token: session.token,
        body: {
          customerName: nameCheck.normalized,
          address: addrCheck.normalized,
          comment,
          website: honeypot,
          items: items.map((i) => ({ productId: i.product.id, size: i.selectedSize, quantity: i.quantity })),
        },
      });
      if (mode === 'delivery') {
        try {
          localStorage.setItem(ADDRESS_KEY, addrCheck.normalized!);
        } catch {
          // ignore
        }
      }
      setPlaced({ number: data.order.number });
      onOrderPlaced();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionInvalid();
        onRequireLogin();
        return;
      }
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) {
        // Server unreachable or failing: switch to sending the order through the Telegram bot
        onServerOffline();
        return;
      }
      setError(err instanceof ApiError ? err.message : t.errorNetwork);
    } finally {
      setBusy(false);
    }
  };

  if (placed) {
    return (
      <Sheet open={open} title={t.cart} onClose={onClose} closeLabel={t.close}>
        <div className="py-8 text-center space-y-4">
          <CheckCircle2 className="w-12 h-12 mx-auto text-ok" />
          <h3 className="text-xl font-semibold">{fmt(t.orderPlaced, { n: placed.number })}</h3>
          <p className="text-[15px] text-ink-soft leading-relaxed max-w-xs mx-auto">
            {fmt(t.orderPlacedHint, { p: session?.user.phone || '' })}
            {session?.user.telegramLinked ? ` ${t.orderPlacedTg}` : ''}
          </p>
          <div className="flex flex-col items-center gap-2.5 pt-2">
            <button type="button" onClick={() => openExternal(`${botUrl}?start=orders`)} className="btn btn-primary">
              <Send className="w-4 h-4" />
              {t.trackInTelegram}
            </button>
            <button type="button" onClick={onClose} className="btn btn-ghost">
              {t.continueShopping}
            </button>
          </div>
        </div>
      </Sheet>
    );
  }

  if (items.length === 0) {
    return (
      <Sheet open={open} title={t.cart} onClose={onClose} closeLabel={t.close}>
        <div className="py-12 text-center space-y-2">
          <p className="text-lg font-semibold">{t.cartEmpty}</p>
          <p className="text-muted">{t.cartEmptyHint}</p>
          <button type="button" onClick={onGoShopping} className="btn btn-primary mt-4">
            {t.goShopping}
          </button>
        </div>
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      title={`${t.cart} · ${totals.itemCount}`}
      onClose={onClose}
      closeLabel={t.close}
      footer={
        <div className="space-y-3">
          <dl className="space-y-1 text-[15px]">
            <div className="flex justify-between text-ink-soft">
              <dt>{t.subtotal}</dt>
              <dd className="tabular">{formatCurrency(totals.subtotal)}</dd>
            </div>
            <div className="flex justify-between text-ink-soft">
              <dt>
                {t.shipping} <span className="text-muted text-[13px]">· {t.shippingFreeFrom}</span>
              </dt>
              <dd className="tabular">{totals.shippingFee === 0 ? t.free : formatCurrency(totals.shippingFee)}</dd>
            </div>
            <div className="flex justify-between items-baseline pt-1">
              <dt className="font-semibold">{t.total}</dt>
              <dd className="font-display text-xl font-semibold tabular">{formatCurrency(totals.total)}</dd>
            </div>
          </dl>
          {hasSoldOut && <p className="text-sm text-red">{t.removeOutOfStock}</p>}
          {serverOnline ? (
            <>
              <button type="button" disabled={busy || hasSoldOut} onClick={submit} className="btn btn-red w-full">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {busy ? t.placing : session ? t.placeOrder : t.loginToOrder}
              </button>
              <p className="text-[12.5px] text-muted text-center">{t.orderGoesToBot}</p>
            </>
          ) : (
            <>
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <button type="button" disabled={hasSoldOut} onClick={() => sendDirect('telegram')} className="btn btn-red !px-4 min-w-0">
                  <Send className="w-4 h-4 shrink-0" />
                  <span className="truncate">{t.orderViaTelegram}</span>
                </button>
                <a href={CLUB_CONTACT.phoneHref} className="btn btn-ghost !px-0 w-12" aria-label={t.call}>
                  <Phone className="w-4 h-4" />
                </a>
              </div>
              <button
                type="button"
                disabled={hasSoldOut}
                onClick={() => sendDirect('whatsapp')}
                className="w-full text-center text-[13px] text-muted underline underline-offset-4 disabled:opacity-40"
              >
                {t.whatsappFallback}
              </button>
            </>
          )}
        </div>
      }
    >
      <ul className="space-y-3">
        {items.map((item, idx) => (
          <li key={`${item.product.id}-${item.selectedSize}`} className="flex gap-3 rounded-[22px] bg-surface p-3">
            <div className="w-20 h-20 shrink-0 rounded-[16px] overflow-hidden">
              <ProductVisual imageKey={item.product.imageKey} alt={item.product.name} />
            </div>
            <div className="flex-1 min-w-0 flex flex-col">
              <p className="text-[14px] font-medium leading-snug line-clamp-2">{item.product.name}</p>
              <p className="text-[13px] text-muted mt-0.5">
                {t.size}: {item.selectedSize}
                {item.product.stock <= 0 && <span className="text-red"> · {t.outOfStock}</span>}
              </p>
              <div className="mt-auto pt-2 flex items-center justify-between">
                <div className="flex items-center rounded-full bg-paper">
                  <button
                    type="button"
                    aria-label="−1"
                    onClick={() => onUpdateQuantity(idx, -1)}
                    className="w-9 h-9 flex items-center justify-center"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <span className="w-6 text-center text-sm font-semibold tabular">{item.quantity}</span>
                  <button
                    type="button"
                    aria-label="+1"
                    disabled={item.quantity >= item.product.stock}
                    onClick={() => onUpdateQuantity(idx, 1)}
                    className="w-9 h-9 flex items-center justify-center disabled:opacity-30"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
                <span className="font-semibold tabular">{formatCurrency(item.product.price * item.quantity)}</span>
              </div>
            </div>
            <button
              type="button"
              aria-label={`${t.remove}: ${item.product.name}`}
              onClick={() => onRemove(idx)}
              className="self-start -m-1 p-2 text-muted hover:text-red"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </li>
        ))}
      </ul>

      <section className="mt-6 space-y-3" aria-label={t.checkoutTitle}>
        <h3 className="text-base font-semibold">{t.checkoutTitle}</h3>

        {!serverOnline ? (
          <p className="text-sm text-ink-soft leading-relaxed">{t.offlineOrderHint}</p>
        ) : session ? (
          <p className="flex items-center gap-2 text-sm text-ok">
            <ShieldCheck className="w-4 h-4" />
            {t.verified}: <span className="tabular">{session.user.phone}</span>
          </p>
        ) : (
          <p className="text-sm text-muted">{t.loginToOrder}.</p>
        )}

        <input
          className="field"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t.yourName}
          aria-label={t.yourName}
          autoComplete="name"
        />

        {!serverOnline && (
          <input
            className="field tabular"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            aria-label={t.phone}
          />
        )}

        <div role="radiogroup" className="grid grid-cols-2 gap-2">
          {(['delivery', 'pickup'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className="chip justify-center"
            >
              {m === 'delivery' ? t.delivery : t.pickup}
            </button>
          ))}
        </div>

        {mode === 'delivery' ? (
          <input
            className="field"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder={t.address}
            aria-label={t.address}
            autoComplete="street-address"
          />
        ) : (
          <p className="text-sm text-muted px-1">{PICKUP_ADDRESS} · {CLUB_CONTACT.phoneFormatted}</p>
        )}

        <textarea
          className="field min-h-[80px] resize-none"
          value={comment}
          maxLength={300}
          onChange={(e) => setComment(e.target.value)}
          placeholder={t.comment}
          aria-label={t.comment}
        />

        {/* Honeypot for bots — hidden from people and screen readers */}
        <input
          type="text"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
          value={honeypot}
          onChange={(e) => setHoneypot(e.target.value)}
          className="absolute -left-[9999px] w-px h-px opacity-0"
          name="website"
        />

        {error && (
          <p role="alert" className="rounded-[14px] bg-red/8 text-red-dark px-4 py-3 text-sm">
            {error}
          </p>
        )}
        {notice && <p className="rounded-[14px] bg-ok/10 text-ok px-4 py-3 text-sm">{notice}</p>}
      </section>
    </Sheet>
  );
};
