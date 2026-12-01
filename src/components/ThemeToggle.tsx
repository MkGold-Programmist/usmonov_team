import React from 'react';
import { Moon, Sun } from 'lucide-react';
import type { Theme } from '../lib/useTheme';

/** Pill switch: sun on the left, moon on the right, a round knob slides between them. */
export const ThemeToggle: React.FC<{ theme: Theme; onToggle: () => void; label: string }> = ({ theme, onToggle, label }) => {
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label={label}
      onClick={onToggle}
      className="relative h-9 w-[64px] shrink-0 rounded-full bg-surface ring-1 ring-line/80 transition-colors"
    >
      <Sun
        aria-hidden="true"
        className={`absolute left-[10px] top-1/2 -translate-y-1/2 w-4 h-4 transition-opacity duration-300 ${dark ? 'opacity-45 text-muted' : 'opacity-0'}`}
      />
      <Moon
        aria-hidden="true"
        className={`absolute right-[10px] top-1/2 -translate-y-1/2 w-4 h-4 transition-opacity duration-300 ${dark ? 'opacity-0' : 'opacity-45 text-muted'}`}
      />
      <span
        aria-hidden="true"
        className={`absolute top-[3px] left-[3px] w-[30px] h-[30px] rounded-full bg-ink text-on-ink flex items-center justify-center shadow-[0_2px_6px_rgba(0,0,0,0.18)] transition-transform duration-300 ease-[cubic-bezier(0.34,1.4,0.64,1)] ${
          dark ? 'translate-x-[28px]' : 'translate-x-0'
        }`}
      >
        <span className={`transition-transform duration-500 ${dark ? 'rotate-0' : 'rotate-90'}`}>
          {dark ? <Moon className="w-[15px] h-[15px]" /> : <Sun className="w-[15px] h-[15px]" />}
        </span>
      </span>
    </button>
  );
};
