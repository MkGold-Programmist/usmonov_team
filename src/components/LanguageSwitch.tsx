import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { AppLanguage } from '../utils/i18n';

const LANGS: Array<{ id: AppLanguage; short: string; name: string }> = [
  { id: 'ru', short: 'РУ', name: 'Русский' },
  { id: 'tj', short: 'ТҶ', name: 'Тоҷикӣ' },
  { id: 'en', short: 'EN', name: 'English' },
];

/** Segmented control on wide screens, compact menu on phones. */
export const LanguageSwitch: React.FC<{ lang: AppLanguage; onChange: (l: AppLanguage) => void }> = ({ lang, onChange }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = LANGS.find((l) => l.id === lang) || LANGS[0];

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  return (
    <>
      <div role="group" aria-label="Язык" className="hidden md:flex items-center rounded-full bg-surface p-1">
        {LANGS.map((l) => (
          <button
            key={l.id}
            type="button"
            onClick={() => onChange(l.id)}
            aria-pressed={lang === l.id}
            className={`h-8 px-2.5 rounded-full text-[13px] font-medium transition-colors ${
              lang === l.id ? 'bg-ink text-on-ink' : 'text-muted hover:text-ink'
            }`}
          >
            {l.short}
          </button>
        ))}
      </div>

      <div ref={ref} className="relative md:hidden">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Язык"
          className="h-9 pl-3 pr-2 rounded-full bg-surface text-[13px] font-semibold flex items-center gap-1"
        >
          {current.short}
          <ChevronDown className={`w-4 h-4 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {open && (
          <div
            role="menu"
            className="absolute right-0 top-11 w-40 rounded-[18px] bg-surface p-1.5 shadow-[0_12px_32px_-8px_rgba(0,0,0,0.35)] ring-1 ring-line z-50"
          >
            {LANGS.map((l) => (
              <button
                key={l.id}
                type="button"
                role="menuitemradio"
                aria-checked={lang === l.id}
                onClick={() => {
                  onChange(l.id);
                  setOpen(false);
                }}
                className="w-full h-10 px-3 rounded-[12px] flex items-center justify-between text-[15px] hover:bg-paper"
              >
                {l.name}
                {lang === l.id && <Check className="w-4 h-4" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
};
