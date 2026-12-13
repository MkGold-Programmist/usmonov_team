import React, { useEffect, useState } from 'react';
import {
  LogOut,
  ShieldCheck,
  ShieldAlert,
  User,
  Package,
  UserCheck,
  MessageCircle,
  Send,
  Phone,
  ShoppingBag,
  RotateCw,
} from 'lucide-react';
import { CLUB_CONTACT, formatCurrency } from '../utils/storeLogic';
import { fmt, type TranslationStrings } from '../utils/i18n';
import { api, ApiError, openExternal, type StoredSession } from '../lib/api';
import { PWAInstallButton } from './PWAInstallButton';
import { AppDownloadCard, showAppDownload } from './AppDownload';
import { Reveal } from './Reveal';

type OrderStatus = 'new' | 'confirmed' | 'shipped' | 'completed' | 'cancelled';

interface OrderSummary {
  id: string;
  number: string;
  status: OrderStatus;
  total: number;
  itemCount: number;
  lines: Array<{ name: string; size: string; quantity: number }>;
  createdAt: string;
}

interface ProfileViewProps {
  t: TranslationStrings;
  session: StoredSession | null;
  onRequireLogin: () => void;
  onLogout: () => void;
  onGoShopping: () => void;
  serverOnline: boolean;
  botUrl: string;
}

const STEPS: OrderStatus[] = ['new', 'confirmed', 'shipped', 'completed'];

const STATUS_PILL: Record<OrderStatus, string> = {
  new: 'bg-ink text-on-ink',
  confirmed: 'bg-ok/12 text-ok',
  shipped: 'bg-ok/12 text-ok',
  completed: 'bg-paper text-muted',
  cancelled: 'bg-red/10 text-red',
};

function formatDate(iso: string): string {
  const locale = document.documentElement.lang === 'en' ? 'en-GB' : 'ru-RU';
  return new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
}

/** Small card wrapper shared by the page */
const Card: React.FC<{ className?: string; children: React.ReactNode }> = ({ className = '', children }) => (
  <section className={`relative isolate overflow-hidden rounded-[24px] sm:rounded-[28px] bg-surface p-5 sm:p-7 ${className}`}>
    {children}
  </section>
);

/** Order progress: new → confirmed → shipped → completed (cancelled shown as a pill only). */
const OrderProgress: React.FC<{ status: OrderStatus; t: TranslationStrings }> = ({ status, t }) => {
  if (status === 'cancelled') return null;
  const current = STEPS.indexOf(status);
  return (
    <div className="mt-4">
      <div className="flex gap-1.5" aria-hidden="true">
        {STEPS.map((s, i) => (
          <span
            key={s}
            className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${i <= current ? 'bg-red' : 'bg-line'}`}
          />
        ))}
      </div>
      <div className="mt-2 hidden sm:grid grid-cols-4 text-[11.5px] text-muted">
        {STEPS.map((s, i) => (
          <span key={s} className={`${i === current ? 'text-ink font-medium' : ''} ${i === 3 ? 'text-right' : i > 0 ? 'text-center' : ''}`}>
            {t[`status_${s}` as const]}
          </span>
        ))}
      </div>
    </div>
  );
};

export const ProfileView: React.FC<ProfileViewProps> = ({
  t,
  session,
  onRequireLogin,
  onLogout,
  onGoShopping,
  serverOnline,
  botUrl,
}) => {
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    setError(null);
    api<{ orders: OrderSummary[] }>('/api/orders', { token: session.token })
      .then((d) => !cancelled && setOrders(d.orders))
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) onLogout();
        else setError(t.errorNetwork);
      });
    return () => {
      cancelled = true;
    };
  }, [session, onLogout, t.errorNetwork, reload]);

  const appCard = showAppDownload() ? (
    <AppDownloadCard t={t} />
  ) : (
    <div className="flex justify-center">
      <PWAInstallButton label={t.installApp} />
    </div>
  );

  // ------------------------------------------------------------------ guest
  if (!session) {
    const benefits = [
      { icon: Package, text: t.profileBenefit1 },
      { icon: UserCheck, text: t.profileBenefit2 },
      { icon: MessageCircle, text: t.profileBenefit3 },
    ];
    return (
      <div className="max-w-5xl mx-auto pt-2 sm:pt-6 pb-6">
        <h1 className="rise text-[26px] sm:text-4xl font-semibold">{t.profileTitle}</h1>
        <div className="mt-5 sm:mt-8 grid lg:grid-cols-[1.1fr_0.9fr] gap-4 sm:gap-6 items-start">
          <Reveal>
            <Card>
              <div aria-hidden="true" className="mat-line -z-10 text-line hidden sm:block w-[360px] -right-[210px] -top-[230px]" />
              <span className="w-14 h-14 rounded-full bg-paper flex items-center justify-center">
                <User className="w-7 h-7 text-ink" />
              </span>
              <h2 className="mt-4 text-xl sm:text-2xl font-semibold leading-tight">{t.profileGuestTitle}</h2>
              <p className="mt-2 text-[15px] text-muted leading-relaxed max-w-[46ch]">{t.loginLead}</p>
              <ul className="mt-5 space-y-3">
                {benefits.map(({ icon: Icon, text }) => (
                  <li key={text} className="flex items-center gap-3 text-[15px] text-ink-soft">
                    <span className="w-8 h-8 rounded-full bg-paper flex items-center justify-center shrink-0">
                      <Icon className="w-4 h-4 text-ink" />
                    </span>
                    {text}
                  </li>
                ))}
              </ul>
              {serverOnline ? (
                <button type="button" onClick={onRequireLogin} className="btn btn-primary w-full mt-6 !min-h-[52px]">
                  {t.signIn}
                </button>
              ) : (
                <div className="mt-6 grid gap-2">
                  <p className="text-sm text-muted">{t.offlineOrderHint}</p>
                  <button type="button" onClick={() => openExternal(botUrl)} className="btn btn-primary w-full">
                    <Send className="w-4 h-4" />
                    Telegram
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <a href={CLUB_CONTACT.whatsappUrl} target="_blank" rel="noopener noreferrer" className="btn btn-ghost">
                      <MessageCircle className="w-4 h-4" />
                      WhatsApp
                    </a>
                    <a href={CLUB_CONTACT.phoneHref} className="btn btn-ghost">
                      <Phone className="w-4 h-4" />
                      {t.call}
                    </a>
                  </div>
                </div>
              )}
            </Card>
          </Reveal>
          <Reveal delay={120}>{appCard}</Reveal>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------ signed in
  const verified = session.user.via !== 'phone';

  return (
    <div className="max-w-5xl mx-auto pt-2 sm:pt-6 pb-6">
      <h1 className="rise text-[26px] sm:text-4xl font-semibold">{t.profileTitle}</h1>

      <div className="mt-5 sm:mt-8 grid lg:grid-cols-[0.9fr_1.1fr] gap-4 sm:gap-6 items-start">
        {/* Account */}
        <div className="space-y-4 sm:space-y-6">
          <Reveal>
            <Card>
              <div aria-hidden="true" className="mat-line -z-10 text-line hidden sm:block w-[360px] -right-[210px] -top-[230px]" />
              <div className="flex items-start gap-4">
                <span
                  aria-hidden="true"
                  className="w-14 h-14 shrink-0 rounded-full bg-ink text-on-ink flex items-center justify-center font-display text-lg font-semibold"
                >
                  {initials(session.user.name) || <User className="w-6 h-6" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] text-muted">{t.loggedInAs}</p>
                  <p className="text-lg sm:text-xl font-semibold leading-snug break-words">{session.user.name}</p>
                  <p className="mt-0.5 text-[15px] tabular text-ink-soft">{session.user.phone}</p>
                </div>
                <button
                  type="button"
                  onClick={onLogout}
                  aria-label={t.logout}
                  title={t.logout}
                  className="w-11 h-11 -mr-1 -mt-1 shrink-0 rounded-full flex items-center justify-center text-muted hover:text-ink hover:bg-paper transition-colors"
                >
                  <LogOut className="w-5 h-5" />
                </button>
              </div>

              <div
                className={`mt-5 rounded-[16px] px-4 py-3 flex items-center gap-2.5 text-[14px] ${
                  verified ? 'bg-ok/10 text-ok' : 'bg-paper text-ink-soft'
                }`}
              >
                {verified ? <ShieldCheck className="w-4 h-4 shrink-0" /> : <ShieldAlert className="w-4 h-4 shrink-0 text-muted" />}
                {verified ? t.phoneTelegram : t.phoneManual}
              </div>

              {!verified && serverOnline && (
                <div className="mt-3">
                  <button type="button" onClick={onRequireLogin} className="btn btn-ghost w-full">
                    <Send className="w-4 h-4" />
                    {t.confirmViaTelegram}
                  </button>
                  <p className="mt-2 text-[12.5px] text-muted text-center">{t.confirmHint}</p>
                </div>
              )}
            </Card>
          </Reveal>
          <Reveal delay={120} className="hidden lg:block">
            {appCard}
          </Reveal>
        </div>

        {/* Orders */}
        <Reveal delay={80}>
          <Card>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-xl sm:text-2xl font-semibold">{t.myOrders}</h2>
              {orders && orders.length > 0 && (
                <span className="text-sm text-muted tabular">{orders.length}</span>
              )}
            </div>

            {error && (
              <div className="mt-5 rounded-[16px] bg-paper p-4 flex items-center justify-between gap-3">
                <p className="text-[14px] text-ink-soft">{error}</p>
                <button
                  type="button"
                  onClick={() => setReload((n) => n + 1)}
                  aria-label="Повторить"
                  className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center hover:bg-surface"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </div>
            )}

            {!orders && !error && (
              <div className="mt-5 space-y-3" aria-hidden="true">
                {[0, 1].map((i) => (
                  <div key={i} className="h-28 rounded-[18px] bg-paper animate-pulse" />
                ))}
              </div>
            )}

            {orders && orders.length === 0 && (
              <div className="mt-5 rounded-[20px] bg-paper px-5 py-8 text-center">
                <span className="mx-auto w-14 h-14 rounded-full bg-surface flex items-center justify-center">
                  <ShoppingBag className="w-6 h-6 text-ink" />
                </span>
                <p className="mt-4 font-semibold">{t.noOrders}</p>
                <p className="mt-1 text-[14px] text-muted">{t.ordersEmptyHint}</p>
                <button type="button" onClick={onGoShopping} className="btn btn-primary mt-5">
                  {t.goShopping}
                </button>
              </div>
            )}

            {orders && orders.length > 0 && (
              <ul className="mt-5 space-y-3">
                {orders.map((o, i) => (
                  <Reveal as="li" key={o.id} delay={Math.min(i, 5) * 60} className="rounded-[20px] border border-line p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold tabular">{o.number}</p>
                        <p className="text-[13px] text-muted">
                          {formatDate(o.createdAt)} · {fmt(t.orderItems, { n: o.itemCount })}
                        </p>
                      </div>
                      <span className={`shrink-0 rounded-full px-3 py-1 text-[12.5px] font-medium ${STATUS_PILL[o.status]}`}>
                        {t[`status_${o.status}` as const]}
                      </span>
                    </div>
                    <p className="mt-3 text-[14px] text-ink-soft line-clamp-2">
                      {o.lines.map((l) => `${l.name} (${l.size}) × ${l.quantity}`).join(', ')}
                    </p>
                    <OrderProgress status={o.status} t={t} />
                    <p className="mt-4 flex justify-between text-[15px]">
                      <span className="text-muted">{t.total}</span>
                      <span className="font-display font-semibold tabular">{formatCurrency(o.total)}</span>
                    </p>
                  </Reveal>
                ))}
              </ul>
            )}
          </Card>
        </Reveal>

        <Reveal delay={160} className="lg:hidden">
          {appCard}
        </Reveal>
      </div>
    </div>
  );
};
