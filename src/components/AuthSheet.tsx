import React, { useEffect, useRef, useState } from 'react';
import { Send, MessageSquareText, Loader2, ShieldCheck } from 'lucide-react';
import type { ConfirmationResult, RecaptchaVerifier } from 'firebase/auth';
import { getFirebaseAuth } from '../firebase';
import { api, ApiError, openExternal, type StoredSession, type SessionUser } from '../lib/api';
import { validateHumanName, validatePhone } from '../utils/storeLogic';
import type { TranslationStrings } from '../utils/i18n';
import { Sheet } from './Sheet';

interface AuthSheetProps {
  open: boolean;
  t: TranslationStrings;
  smsEnabled: boolean;
  onClose: () => void;
  onSignedIn: (session: StoredSession) => void;
}

type Step = 'form' | 'telegram' | 'sms-code';

export const AuthSheet: React.FC<AuthSheetProps> = ({ open, t, smsEnabled, onClose, onSignedIn }) => {
  const [step, setStep] = useState<Step>('form');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('+992 ');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deepLink, setDeepLink] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const loginToken = useRef<string | null>(null);
  const confirmation = useRef<ConfirmationResult | null>(null);
  const recaptcha = useRef<RecaptchaVerifier | null>(null);

  const reset = () => {
    setStep('form');
    setError(null);
    setBusy(false);
    setCode('');
    loginToken.current = null;
    confirmation.current = null;
  };

  useEffect(() => {
    if (!open) reset();
  }, [open]);

  const describe = (err: unknown) =>
    err instanceof ApiError ? (err.status === 0 ? t.errorNetwork : err.message) : err instanceof Error ? err.message : t.errorNetwork;

  const checkName = () => {
    const res = validateHumanName(name);
    if (!res.valid) setError(res.error || null);
    return res.valid ? res.normalized! : null;
  };

  // ------------------------------------------------------------ simple phone

  const simpleLogin = async () => {
    setError(null);
    const normalized = checkName();
    if (!normalized) return;
    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.valid) {
      setError(phoneCheck.error || null);
      return;
    }
    setBusy(true);
    try {
      const data = await api<{ session: string; user: SessionUser }>('/api/auth/phone', {
        body: { name: normalized, phone, website: honeypot },
      });
      onSignedIn({ token: data.session, user: data.user });
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  // ------------------------------------------------------------ Telegram

  const startTelegram = async () => {
    setError(null);
    const normalized = checkName();
    if (!normalized) return;
    setBusy(true);
    try {
      const data = await api<{ token: string; deepLink: string }>('/api/auth/telegram/start', {
        body: { name: normalized },
      });
      loginToken.current = data.token;
      setDeepLink(data.deepLink);
      setStep('telegram');
      openExternal(data.deepLink);
    } catch (err) {
      setError(describe(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (step !== 'telegram') return;
    let stopped = false;
    const poll = async () => {
      const token = loginToken.current;
      if (!token || stopped) return;
      try {
        const data = await api<{ status: string; session?: string; user?: SessionUser; error?: string }>(
          `/api/auth/telegram/status?token=${encodeURIComponent(token)}`
        );
        if (stopped) return;
        if (data.status === 'verified' && data.session && data.user) {
          stopped = true;
          onSignedIn({ token: data.session, user: data.user });
        } else if (data.status === 'expired') {
          setStep('form');
          setError(t.loginExpired);
        } else if (data.status === 'rejected') {
          setStep('form');
          setError(data.error || t.loginExpired);
        }
      } catch {
        // keep polling
      }
    };
    const timer = window.setInterval(poll, 2000);
    const onVisible = () => document.visibilityState === 'visible' && poll();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [step, onSignedIn, t]);

  // ----------------------------------------------------------------- SMS

  const startSms = async () => {
    setError(null);
    const normalized = checkName();
    if (!normalized) return;
    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.valid || !phoneCheck.digits) {
      setError(phoneCheck.error || null);
      return;
    }
    setBusy(true);
    try {
      const { auth, RecaptchaVerifier: Verifier, signInWithPhoneNumber } = await getFirebaseAuth();
      if (!recaptcha.current) {
        recaptcha.current = new Verifier(auth, 'sms-recaptcha', { size: 'invisible' });
      }
      confirmation.current = await signInWithPhoneNumber(auth, `+${phoneCheck.digits}`, recaptcha.current);
      setStep('sms-code');
    } catch (err) {
      recaptcha.current?.clear();
      recaptcha.current = null;
      const msg = err instanceof Error ? err.message : '';
      setError(
        msg.includes('too-many-requests')
          ? 'Слишком много попыток. Попробуйте позже или войдите через Telegram.'
          : 'Не удалось отправить SMS. Проверьте номер или войдите через Telegram.'
      );
    } finally {
      setBusy(false);
    }
  };

  const confirmSms = async () => {
    setError(null);
    if (!confirmation.current || !/^\d{6}$/.test(code)) {
      setError('Введите 6-значный код из SMS.');
      return;
    }
    setBusy(true);
    try {
      const cred = await confirmation.current.confirm(code);
      const idToken = await cred.user.getIdToken();
      const data = await api<{ session: string; user: SessionUser }>('/api/auth/sms', {
        body: { idToken, name: validateHumanName(name).normalized },
      });
      const { auth, signOut } = await getFirebaseAuth();
      await signOut(auth).catch(() => {});
      onSignedIn({ token: data.session, user: data.user });
    } catch (err) {
      setError(err instanceof ApiError ? describe(err) : 'Неверный код. Проверьте SMS и попробуйте ещё раз.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} title={t.loginTitle} onClose={onClose} closeLabel={t.close}>
      <div className="space-y-5">
        <p className="text-[15px] leading-relaxed text-ink-soft">{t.loginLead}</p>

        {error && (
          <p role="alert" className="rounded-[14px] bg-red/8 text-red-dark px-4 py-3 text-sm">
            {error}
          </p>
        )}

        {step === 'form' && (
          <>
            <div className="space-y-3">
              <label className="block">
                <span className="block text-sm font-medium mb-1.5">{t.yourName}</span>
                <input
                  className="field"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  placeholder="Рустам Каримов"
                />
              </label>
              <label className="block">
                <span className="block text-sm font-medium mb-1.5">{t.phone}</span>
                <input
                  className="field tabular"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </label>
              <input
                type="text"
                tabIndex={-1}
                aria-hidden="true"
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
                className="absolute -left-[9999px] w-px h-px opacity-0"
              />
              <button type="button" disabled={busy} onClick={simpleLogin} className="btn btn-primary w-full">
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                {t.signIn}
              </button>
            </div>

            <div className="flex items-center gap-3 text-sm text-muted" aria-hidden="true">
              <span className="h-px flex-1 bg-line" />
              {t.or}
              <span className="h-px flex-1 bg-line" />
            </div>

            <div className="rounded-[22px] bg-surface p-4 space-y-3">
              <p className="text-[13px] text-muted">{t.telegramOptional}</p>
              <button type="button" disabled={busy} onClick={startTelegram} className="btn btn-ghost w-full">
                <Send className="w-4 h-4" />
                {t.loginViaTelegram}
              </button>
              {smsEnabled && (
                <button type="button" disabled={busy} onClick={startSms} className="btn btn-ghost w-full">
                  <MessageSquareText className="w-4 h-4" />
                  {t.loginViaSms}
                </button>
              )}
            </div>
          </>
        )}

        {step === 'telegram' && (
          <div className="rounded-[22px] bg-surface p-5 text-center space-y-4">
            <Loader2 className="w-7 h-7 animate-spin mx-auto text-ink" />
            <p className="font-medium">{t.waitingTelegram}</p>
            <p className="text-sm text-muted">{t.loginViaTelegramHint}</p>
            <button type="button" onClick={() => openExternal(deepLink)} className="btn btn-ghost w-full">
              <Send className="w-4 h-4" />
              {t.openTelegramAgain}
            </button>
            <button type="button" onClick={reset} className="text-sm text-muted underline underline-offset-4">
              {t.back}
            </button>
          </div>
        )}

        {step === 'sms-code' && (
          <div className="space-y-3">
            <label className="block">
              <span className="block text-sm font-medium mb-1.5">{t.smsCode}</span>
              <input
                className="field tabular tracking-[0.4em] text-center text-lg"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
              />
            </label>
            <button type="button" disabled={busy} onClick={confirmSms} className="btn btn-primary w-full">
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              {t.confirm}
            </button>
            <button type="button" onClick={reset} className="block mx-auto text-sm text-muted underline underline-offset-4">
              {t.back}
            </button>
          </div>
        )}
        <div id="sms-recaptcha" />
      </div>
    </Sheet>
  );
};
