import React, { useState } from 'react';
import { Phone, Send, Loader2, CheckCircle2 } from 'lucide-react';
import { CLUB_CONTACT } from '../utils/storeLogic';
import type { TranslationStrings } from '../utils/i18n';
import { api, ApiError, openExternal, type StoredSession } from '../lib/api';

interface ContactCardProps {
  t: TranslationStrings;
  session: StoredSession | null;
  botUrl: string;
  onRequireLogin: () => void;
  serverOnline: boolean;
}

/** Message to the owner: verified users write right here, others go to the bot or call. */
export const ContactCard: React.FC<ContactCardProps> = ({ t, session, botUrl, onRequireLogin, serverOnline }) => {
  const [body, setBody] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    if (!serverOnline) {
      // Fallback: copy the question and open the bot (the bot forwards it to the owner)
      try {
        await navigator.clipboard.writeText(body.trim());
      } catch {
        // clipboard unavailable
      }
      openExternal(botUrl);
      return;
    }
    if (!session) {
      onRequireLogin();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api('/api/messages', { token: session.token, body: { body, topic: 'Сообщение с сайта', website: honeypot } });
      setSent(true);
      setBody('');
    } catch (err) {
      setError(err instanceof ApiError ? (err.status === 0 ? t.errorNetwork : err.message) : t.errorNetwork);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="contact" className="relative isolate overflow-hidden rounded-[24px] sm:rounded-[28px] bg-ink-fixed text-white p-5 sm:p-10 grid md:grid-cols-2 gap-8">
      <div aria-hidden="true" className="mat-line -z-10 text-white/[0.07] w-[520px] -left-[220px] -bottom-[300px] sm:w-[720px] sm:-left-[260px] sm:-bottom-[420px]" />
      <div>
        <h2 className="text-xl sm:text-3xl font-semibold">{t.contactTitle}</h2>
        <p className="mt-3 text-white/70 leading-relaxed max-w-md">{t.contactLead}</p>
        <div className="mt-5 grid grid-cols-1 sm:flex sm:flex-wrap gap-2.5">
          <a href={CLUB_CONTACT.phoneHref} className="btn bg-white text-[#0D0D0F] hover:bg-white/90">
            <Phone className="w-4 h-4" />
            <span className="tabular">{CLUB_CONTACT.phoneFormatted}</span>
          </a>
          <button
            type="button"
            onClick={() => openExternal(botUrl)}
            className="btn text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.3)] hover:shadow-[inset_0_0_0_1px_#fff]"
          >
            <Send className="w-4 h-4" />
            {t.openBot}
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {sent ? (
          <div className="flex-1 rounded-[22px] bg-white/8 p-6 flex flex-col items-center justify-center text-center gap-3">
            <CheckCircle2 className="w-8 h-8 text-white" />
            <p className="text-white/85">{t.messageSent}</p>
            <button type="button" onClick={() => setSent(false)} className="text-sm underline underline-offset-4 text-white/70">
              {t.sendMessage}
            </button>
          </div>
        ) : (
          <>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={1000}
              placeholder={t.messagePlaceholder}
              aria-label={t.messagePlaceholder}
              className="flex-1 min-h-[140px] rounded-[18px] bg-white/8 text-white placeholder:text-white/45 p-4 text-base resize-none focus:outline-none focus:bg-white/12"
            />
            <input
              type="text"
              tabIndex={-1}
              aria-hidden="true"
              autoComplete="off"
              value={honeypot}
              onChange={(e) => setHoneypot(e.target.value)}
              className="absolute -left-[9999px] w-px h-px opacity-0"
            />
            {error && <p className="text-sm text-[#FF8A90]">{error}</p>}
            <button
              type="button"
              disabled={busy || ((session !== null || !serverOnline) && body.trim().length < 3)}
              onClick={send}
              className="btn btn-red"
            >
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}
              {!serverOnline ? t.sendTelegram : session ? t.sendMessage : t.loginTitle}
            </button>
            {!serverOnline && (
              <a
                href={`${CLUB_CONTACT.whatsappUrl}?text=${encodeURIComponent(body.trim())}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-center text-[13px] text-white/60 underline underline-offset-4"
              >
                {t.whatsappFallback}
              </a>
            )}
          </>
        )}
      </div>
    </section>
  );
};
