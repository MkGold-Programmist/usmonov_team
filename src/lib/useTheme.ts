import { useCallback, useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';

export type Theme = 'light' | 'dark';
const KEY = 'ut_theme';

type TgWebApp = { colorScheme?: Theme; initData?: string; setHeaderColor?: (c: string) => void; setBackgroundColor?: (c: string) => void };
const tg = () => (window as unknown as { Telegram?: { WebApp?: TgWebApp } }).Telegram?.WebApp;

function systemTheme(): Theme {
  const t = tg();
  if (t?.initData && t.colorScheme) return t.colorScheme;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function storedTheme(): Theme | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch {
    return null;
  }
}

const PAPER: Record<Theme, string> = { light: '#F3F3F5', dark: '#0E0F12' };

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', PAPER[theme]);
  const t = tg();
  if (t?.initData) {
    t.setHeaderColor?.(PAPER[theme]);
    t.setBackgroundColor?.(PAPER[theme]);
  }
  if (Capacitor.isNativePlatform()) {
    import('@capacitor/status-bar')
      .then(({ StatusBar, Style }) => {
        // Style.Dark = light text (for dark backgrounds)
        void StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light }).catch(() => {});
        if (Capacitor.getPlatform() === 'android') void StatusBar.setBackgroundColor({ color: PAPER[theme] }).catch(() => {});
      })
      .catch(() => {});
  }
}

/** Light/dark theme: follows the system (or Telegram) until the user picks one. */
export function useTheme(): { theme: Theme; toggle: () => void } {
  const [theme, setTheme] = useState<Theme>(() => storedTheme() ?? systemTheme());

  useEffect(() => applyTheme(theme), [theme]);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = () => {
      if (!storedTheme()) setTheme(systemTheme());
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const toggle = useCallback(() => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem(KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  return { theme, toggle };
}
