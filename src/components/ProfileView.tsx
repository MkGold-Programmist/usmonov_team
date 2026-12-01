import React, { useEffect, useState } from 'react';
import { LogOut, ShieldCheck, Loader2 } from 'lucide-react';
import { formatCurrency } from '../utils/storeLogic';
import type { TranslationStrings } from '../utils/i18n';
import { api, ApiError, type StoredSession } from '../lib/api';
import { PWAInstallButton } from './PWAInstallButton';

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
}

const STATUS_STYLE: Record<OrderSummary['status'], string> = {
  new: 'bg-ink text-white',
  confirmed: 'bg-ok/12 text-ok',
  shipped: 'bg-ok/12 text-ok',
  completed: 'bg-paper text-muted',
  cancelled: 'bg-red/10 text-red-dark',
};

export const ProfileView: React.FC<ProfileViewProps> = ({ t, session, onRequireLogin, onLogout }) => {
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
    return (
      <div className="max-w-md mx-auto py-10 text-center space-y-4">
        <h1 className="text-3xl font-semibold">{t.profileTitle}</h1>
        <p className="text-ink-soft leading-relaxed">{t.loginLead}</p>
        <button type="button" onClick={onRequireLogin} className="btn btn-primary">
          <ShieldCheck className="w-4 h-4" />
          {t.loginTitle}
        </button>
      </div>
    );
  }

  const statusLabel = (s: OrderSummary['status']) => t[`status_${s}` as const];

  return (
    <div className="max-w-2xl space-y-8 pb-10">
      <section className="rounded-[28px] bg-surface p-6 flex items-center justify-between gap-4">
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
        <h2 className="text-2xl font-semibold">{t.myOrders}</h2>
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

      <PWAInstallButton label={t.installApp} />
    </div>
  );
};
