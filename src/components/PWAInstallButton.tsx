import React, { useEffect, useState } from 'react';
import { Download, WifiOff, X } from 'lucide-react';
import { IS_NATIVE } from '../lib/api';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIOSDevice = /iphone|ipad|ipod/.test(userAgent);
    setIsIOS(isIOSDevice);

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return {
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export const PWAInstallButton: React.FC<{ label: string }> = ({ label }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  // Hidden inside native apps, Telegram and when already installed
  const inTelegram = Boolean((window as unknown as { Telegram?: { WebApp?: { initData?: string } } }).Telegram?.WebApp?.initData);
  if (isInstalled || IS_NATIVE || inTelegram) return null;

  return (
    <>
      <button
        type="button"
        onClick={async () => {
          if (isInstallable) await install();
          else setShowGuide(true);
        }}
        className="inline-flex items-center gap-2 text-sm font-medium text-ink hover:text-red transition-colors"
      >
        <Download className="w-4 h-4" />
        <span>{label}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-guide-title"
          onClick={() => setShowGuide(false)}
        >
          <div className="w-full max-w-sm rounded-[22px] bg-surface p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-4">
              <h3 id="pwa-guide-title" className="text-lg font-semibold">
                {label}
              </h3>
              <button type="button" onClick={() => setShowGuide(false)} aria-label="Закрыть" className="-m-2 p-2 text-muted hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <ol className="mt-4 space-y-2 text-[15px] text-ink-soft list-decimal pl-5">
              {isIOS ? (
                <>
                  <li>Нажмите «Поделиться» внизу Safari.</li>
                  <li>Выберите «На экран Домой».</li>
                </>
              ) : (
                <>
                  <li>Откройте меню браузера (⋮).</li>
                  <li>Выберите «Установить приложение».</li>
                </>
              )}
            </ol>
            <button type="button" onClick={() => setShowGuide(false)} className="btn btn-primary w-full mt-6">
              Понятно
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC<{ label: string }> = ({ label }) => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;
  return (
    <div
      role="status"
      className="fixed top-3 pt-safe left-1/2 -translate-x-1/2 z-[70] flex items-center gap-2 rounded-full bg-ink px-4 py-2 text-xs font-medium text-on-ink"
    >
      <WifiOff className="w-4 h-4" />
      <span>{label}</span>
    </div>
  );
};
