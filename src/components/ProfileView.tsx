import React, { useEffect, useState } from 'react';
import { LogOut, ShieldCheck, Loader2, User, Package, UserCheck, MessageCircle, Send, Phone } from 'lucide-react';
import { CLUB_CONTACT, formatCurrency } from '../utils/storeLogic';
import type { TranslationStrings } from '../utils/i18n';
import { api, ApiError, openExternal, type StoredSession } from '../lib/api';
import { PWAInstallButton } from './PWAInstallButton';
import { AppDownloadCard, showAppDownload } from './AppDownload';

interface OrderSummary {
  id: string;
  number: string;
  status: 'new' | 'confirmed' | 'shipped' | 'completed' | 'cancelled';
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
  serverOnline: boolean;
  botUrl: string;
}

const STATUS_STYLE: Record<OrderSummary['status'], string> = {
  new: 'bg-ink text-on-ink',
  confirmed: 'bg-ok/12 text-ok',
  shipped: 'bg-ok/12 text-ok',
  completed: 'bg-paper text-muted',
  cancelled: 'bg-red/10 text-red-dark',
};

export const ProfileView: React.FC<ProfileViewProps> = ({ t, session, onRequireLogin, onLogout, serverOnline, botUrl }) => {
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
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
  }, [session, onLogout, t.errorNetwork]);

  if (!session) {
    const benefits = [
      { icon: Package, text: t.profileBenefit1 },
      { icon: UserCheck, text: t.profileBenefit2 },
      { icon: MessageCircle, text: t.profileBenefit3 },
    ];
    return (
      <div className="max-w-md mx-auto pt-2 sm:pt-8 pb-6">
        <h1 className="text-[26px] sm:text-4xl font-semibold">{t.profileTitle}</h1>
        <section className="mt-5 rounded-[24px] bg-surface p-5 sm:p-7">
          <div className="flex items-center gap-3">
            <span className="w-12 h-12 rounded-full bg-paper flex items-center justify-center shrink-0">
              <User className="w-6 h-6 text-ink" />
            </span>
            <div className="min-w-0">
              <h2 className="text-[17px] font-semibold leading-snug">{t.profileGuestTitle}</h2>
              <p className="text-sm text-muted mt-0.5">{t.loginLead}</p>
            </div>
          </div>
          <ul className="mt-5 space-y-3">
            {benefits.map(({ icon: Icon, text }) => (
              <li key={text} className="flex items-center gap-3 text-[15px] text-ink-soft">
                <Icon className="w-[18px] h-[18px] text-muted shrink-0" />
                {text}
              </li>
            ))}
          </ul>
          {serverOnline ? (
            <button type="button" onClick={onRequireLogin} className="btn btn-primary w-full mt-6">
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
        </section>
        <div className="mt-6">
          {showAppDownload() ? <AppDownloadCard t={t} /> : <div className="flex justify-center"><PWAInstallButton label={t.installApp} /></div>}
        </div>
      </div>
    );
  }

  const statusLabel = (s: OrderSummary['status']) => t[`status_${s}` as const];

  return (
    <div className="max-w-2xl mx-auto space-y-6 sm:space-y-8 pt-2 sm:pt-8 pb-6">
      <h1 className="text-[26px] sm:text-4xl font-semibold">{t.profileTitle}</h1>
      <section className="rounded-[24px] bg-surface p-5 sm:p-6 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-muted">{t.loggedInAs}</p>
          <p className="mt-0.5 text-xl font-semibold truncate">{session.user.name}</p>
          <p className="mt-1 text-sm text-ok flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" />
            <span className="tabular">{session.user.phone}</span>
          </p>
        </div>
        <button type="button" onClick={onLogout} className="btn btn-ghost !px-4 shrink-0">
          <LogOut className="w-4 h-4" />
          <span className="hidden sm:inline">{t.logout}</span>
        </button>
      </section>

      <section>
        <h2 className="text-xl font-semibold">{t.myOrders}</h2>
        {error && <p className="mt-4 text-red">{error}</p>}
        {!orders && !error && <Loader2 className="mt-6 w-6 h-6 animate-spin text-muted" />}
        {orders && orders.length === 0 && <p className="mt-4 text-muted">{t.noOrders}</p>}
        {orders && orders.length > 0 && (
          <ul className="mt-4 space-y-3">
            {orders.map((o) => (
              <li key={o.id} className="rounded-[22px] bg-surface p-5">
                <div className="flex items-center justify-between gap-3">
                  <p className="font-semibold tabular">{o.number}</p>
                  <span className={`rounded-full px-3 py-1 text-[13px] font-medium ${STATUS_STYLE[o.status]}`}>
                    {statusLabel(o.status)}
                  </span>
                </div>
                <p className="mt-2 text-sm text-ink-soft line-clamp-2">
                  {o.lines.map((l) => `${l.name} (${l.size}) × ${l.quantity}`).join(', ')}
                </p>
                <div className="mt-3 flex justify-between text-sm">
                  <span className="text-muted">{new Date(o.createdAt).toLocaleDateString()}</span>
                  <span className="font-semibold tabular">{formatCurrency(o.total)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {showAppDownload() ? <AppDownloadCard t={t} /> : <PWAInstallButton label={t.installApp} />}
    </div>
  );
};
