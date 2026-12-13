import React from 'react';
import { Phone, Send } from 'lucide-react';
import { CLUB_CONTACT } from '../utils/storeLogic';
import type { TranslationStrings } from '../utils/i18n';
import { HERO_MEDIA } from '../data/seedData';
import { openExternal } from '../lib/api';
import { responsiveSrcSet } from './ProductVisual';

/** Shifts are a real sequence through the evening, so they are shown as a timeline. */
export const ScheduleBlock: React.FC<{ t: TranslationStrings; onMore?: () => void }> = ({ t, onMore }) => {
  const shifts = [
    { time: '16:00 – 17:30', who: t.shift1 },
    { time: '17:30 – 19:30', who: t.shift2 },
    { time: '19:30 – 21:00', who: t.shift3 },
  ];
  return (
    <section className="relative isolate overflow-hidden rounded-[24px] sm:rounded-[28px] bg-surface p-5 sm:p-10">
      <div aria-hidden="true" className="mat-line -z-10 text-line w-[340px] -right-[170px] -top-[170px] sm:w-[480px] sm:-right-[200px] sm:-top-[240px]" />
      <div className="flex items-end justify-between gap-4">
        <h2 className="text-xl sm:text-3xl font-semibold">{t.scheduleTitle}</h2>
        {onMore && (
          <button type="button" onClick={onMore} className="text-[15px] font-medium underline underline-offset-4 decoration-line hover:decoration-ink">
            {t.navGym}
          </button>
        )}
      </div>

      <div className="mt-6 grid md:grid-cols-[1fr_auto] gap-8">
        <div>
          <p className="text-sm text-muted">{t.scheduleDays}</p>
          <ol className="mt-3 relative">
            {shifts.map((s, i) => (
              <li key={s.time} className="relative flex items-baseline gap-3 sm:gap-6 py-3 border-t border-line first:border-t-0">
                <span className="font-display text-[17px] sm:text-2xl font-semibold tabular whitespace-nowrap">{s.time}</span>
                <span className="text-[14px] sm:text-[15px] text-ink-soft min-w-0">{s.who}</span>
                <span className="ml-auto text-sm text-muted tabular">{i + 1}</span>
              </li>
            ))}
          </ol>
        </div>
        <div className="md:w-56 rounded-[22px] bg-paper p-5 flex md:flex-col justify-between gap-2">
          <div>
            <p className="text-sm text-muted">{t.saturday}</p>
            <p className="mt-1 font-display text-2xl font-semibold">{t.cross}</p>
          </div>
          <div className="text-right md:text-left">
            <p className="text-sm text-muted">{t.coach}</p>
            <p className="mt-1 font-medium">{t.coachName}</p>
          </div>
        </div>
      </div>
    </section>
  );
};

interface GymViewProps {
  t: TranslationStrings;
  botUrl: string;
}

export const GymView: React.FC<GymViewProps> = ({ t, botUrl }) => {
  const program = [t.program1, t.program2, t.program3, t.program4];
  return (
    <div className="space-y-8 sm:space-y-14 pb-6">
      <section className="relative isolate grid md:grid-cols-2 gap-6 md:gap-10 items-center">
        <div
          aria-hidden="true"
          className="mat -z-10 w-[140vw] -left-[70vw] -top-[30vw] md:w-[720px] md:-left-[300px] md:-top-[220px]"
        />
        <div>
          <p className="text-sm text-muted">{t.city}</p>
          <h1 className="mt-1 text-[28px] leading-[1.1] sm:text-5xl font-semibold">{t.gymTitle}</h1>
          <p className="mt-5 text-[16px] sm:text-lg leading-relaxed text-ink-soft max-w-xl">{t.gymLead}</p>
          <dl className="mt-6 grid grid-cols-2 gap-4 max-w-sm">
            <div>
              <dt className="text-sm text-muted">{t.coach}</dt>
              <dd className="mt-0.5 font-medium">{t.coachName}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted">{t.price}</dt>
              <dd className="mt-0.5 font-medium">{t.negotiable}</dd>
            </div>
          </dl>
          <div className="mt-6 grid grid-cols-1 sm:flex sm:flex-wrap gap-2.5 sm:gap-3">
            <a href={CLUB_CONTACT.phoneHref} className="btn btn-primary">
              <Phone className="w-4 h-4" />
              {t.signUpCall}
            </a>
            <button type="button" onClick={() => openExternal(`${botUrl}?start=signup`)} className="btn btn-ghost">
              <Send className="w-4 h-4" />
              {t.signUpTelegram}
            </button>
          </div>
        </div>
        <div className="rounded-[24px] sm:rounded-[28px] overflow-hidden aspect-[4/3] md:aspect-[4/5] bg-black">
          <img
            src={HERO_MEDIA.GYM_PHOTO}
            srcSet={responsiveSrcSet(HERO_MEDIA.GYM_PHOTO)}
            sizes="(min-width: 768px) 50vw, 100vw"
            alt="Ковёр зала UsmonovTeam во время тренировки"
            width={960}
            height={720}
            className="w-full h-full object-cover object-[50%_72%]"
            loading="lazy"
            decoding="async"
          />
        </div>
      </section>

      <ScheduleBlock t={t} />

      <section>
        <h2 className="text-xl sm:text-3xl font-semibold">{t.programTitle}</h2>
        <ul className="mt-5 grid sm:grid-cols-2 gap-3">
          {program.map((item) => (
            <li key={item} className="rounded-[22px] bg-surface px-5 py-4 text-[15px] flex items-center gap-3">
              <span className="w-2 h-2 rounded-full bg-red shrink-0" aria-hidden="true" />
              {item}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};
