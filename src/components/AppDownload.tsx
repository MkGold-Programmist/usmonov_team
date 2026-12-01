import React from 'react';
import { Download } from 'lucide-react';
import type { TranslationStrings } from '../utils/i18n';
import { IS_NATIVE } from '../lib/api';
import { LogoMark } from './ProductVisual';

/** Direct APK link on the site (Google Play link is shown too once VITE_PLAY_STORE_URL is set). */
export const APK_URL = '/download/UsmonovTeam.apk';
export const PLAY_STORE_URL = String(import.meta.env.VITE_PLAY_STORE_URL || '');

export function showAppDownload(): boolean {
  if (IS_NATIVE) return false;
  const ua = navigator.userAgent || '';
  return !/iPhone|iPad|iPod/i.test(ua); // Android and desktop; iOS has no APK
}

export const AppDownloadCard: React.FC<{ t: TranslationStrings }> = ({ t }) => {
  if (!showAppDownload()) return null;
  return (
    <section className="rounded-[24px] sm:rounded-[28px] bg-surface p-5 sm:p-8 flex flex-col sm:flex-row sm:items-center gap-5">
      <div className="flex items-center gap-4 flex-1 min-w-0">
        <LogoMark className="w-14 h-14 shrink-0" />
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-semibold">{t.appTitle}</h2>
          <p className="mt-1 text-[15px] text-ink-soft">{t.appLead}</p>
        </div>
      </div>
      <div className="flex flex-col gap-1.5 sm:items-end">
        <div className="grid grid-cols-1 sm:flex gap-2">
          {PLAY_STORE_URL && (
            <a href={PLAY_STORE_URL} target="_blank" rel="noopener noreferrer" className="btn btn-primary">
              Google Play
            </a>
          )}
          <a href={APK_URL} download className={`btn ${PLAY_STORE_URL ? 'btn-ghost' : 'btn-primary'}`}>
            <Download className="w-4 h-4" />
            {t.downloadApk}
          </a>
        </div>
        <p className="text-[12.5px] text-muted sm:text-right">{t.apkHint}</p>
      </div>
    </section>
  );
};
