import React from 'react';
import { Send } from 'lucide-react';
import type { GearProduct } from '../utils/storeLogic';
import { CATEGORY_LABELS, type AppLanguage, type TranslationStrings } from '../utils/i18n';
import { HERO_MEDIA } from '../data/seedData';
import { openExternal, type StoredSession } from '../lib/api';
import { ProductCard } from './ProductCard';
import { ContactCard } from './ContactCard';
import { AppDownloadCard } from './AppDownload';
import { ScheduleBlock } from './GymView';
import { HeroVideo } from './HeroVideo';
import { Reveal } from './Reveal';

interface HomeViewProps {
  products: GearProduct[];
  lang: AppLanguage;
  t: TranslationStrings;
  session: StoredSession | null;
  botUrl: string;
  onNavigateShop: () => void;
  onNavigateGym: () => void;
  onSelectProduct: (product: GearProduct) => void;
  onQuickAdd: (product: GearProduct) => void;
  onRequireLogin: () => void;
  serverOnline: boolean;
}

export const HomeView: React.FC<HomeViewProps> = ({
  products,
  lang,
  t,
  session,
  botUrl,
  onNavigateShop,
  onNavigateGym,
  onSelectProduct,
  onQuickAdd,
  onRequireLogin,
  serverOnline,
}) => {
  const inStock = products.filter((p) => p.stock > 0);
  const featuredPool = inStock.filter((p) => p.featured);
  const featured = (featuredPool.length >= 4 ? featuredPool : inStock).slice(0, 4);
  const labels = CATEGORY_LABELS[lang];
  const facts = [t.factShifts, t.factCross, t.factAges];

  return (
    <div className="space-y-12 sm:space-y-20 pb-6">
      {/* Hero: the gym's own mat as the backdrop, the real training video on top of it */}
      <section className="relative isolate grid md:grid-cols-[1.15fr_0.85fr] lg:grid-cols-[1.1fr_0.9fr] gap-7 md:gap-10 lg:gap-14 items-center lg:min-h-[calc(100dvh-7rem)] lg:max-h-[820px]">
        <div
          aria-hidden="true"
          className="mat -z-10 w-[170vw] -right-[112vw] -top-[96vw] opacity-[0.11] md:opacity-[var(--mat-opacity)] md:w-[700px] md:right-[-300px] md:top-[calc(50%-350px)] lg:w-[880px] lg:right-[-240px] lg:top-[calc(50%-440px)]"
        />

        <div className="max-w-xl">
          <h1 className="text-[clamp(2rem,8.6vw,2.6rem)] md:text-[clamp(2.2rem,4.2vw,3.45rem)] leading-[1.08] font-semibold">
            <span className="sr-only">{t.heroTitle}</span>
            <span aria-hidden="true" className="line-mask">
              <span style={{ ['--d' as string]: '60ms' }}>{t.heroLine1}</span>
            </span>
            <span aria-hidden="true" className="line-mask">
              <span style={{ ['--d' as string]: '160ms' }}>{t.heroLine2}</span>
            </span>
          </h1>
          <p className="rise mt-3 text-[15px] font-medium text-ink-soft" style={{ ['--d' as string]: '240ms' }}>
            {t.heroFact}
          </p>
          <p
            className="rise mt-4 text-[16px] md:text-lg leading-relaxed text-muted max-w-[52ch]"
            style={{ ['--d' as string]: '300ms' }}
          >
            {t.heroLead}
          </p>

          <div className="rise mt-6 grid gap-3 sm:flex sm:flex-wrap" style={{ ['--d' as string]: '360ms' }}>
            <button
              type="button"
              onClick={() => openExternal(`${botUrl}?start=signup`)}
              className="btn btn-red !min-h-[54px] w-full sm:w-auto !px-7"
            >
              <Send className="w-[18px] h-[18px]" />
              {t.signUp}
            </button>
            <button type="button" onClick={onNavigateShop} className="btn btn-ghost !min-h-[54px] w-full sm:w-auto !px-7">
              {t.heroCtaShop}
            </button>
          </div>

          <ul className="mt-7 flex flex-wrap gap-x-5 gap-y-2 text-[14px] text-ink-soft">
            {facts.map((f, i) => (
              <li key={f} className="rise flex items-center gap-2" style={{ ['--d' as string]: `${460 + i * 80}ms` }}>
                <span className="w-1.5 h-1.5 rounded-full bg-red" aria-hidden="true" />
                {f}
              </li>
            ))}
          </ul>
        </div>

        <div className="frame-in relative w-full md:justify-self-end" style={{ ['--d' as string]: '140ms' }}>
          <HeroVideo
            src={HERO_MEDIA.WRESTLING_VIDEO}
            poster={HERO_MEDIA.HERO_FALLBACK_IMAGE}
            label="Тренировка в зале UsmonovTeam"
            soundOn={t.soundOn}
            soundOff={t.soundOff}
            playLabel={t.playVideo}
            className="rounded-[26px] aspect-[4/3] max-h-[46vh] w-full md:aspect-[4/5] md:max-h-[min(72vh,640px)] md:max-w-[520px] md:ml-auto shadow-[0_24px_60px_-24px_rgba(0,0,0,0.45)] ring-1 ring-black/5"
          />
        </div>
      </section>

      <Reveal className="defer-render">
        <ScheduleBlock t={t} onMore={onNavigateGym} />
      </Reveal>

      {featured.length > 0 && (
        <section className="defer-render">
          <Reveal className="flex items-end justify-between gap-4">
            <h2 className="text-xl sm:text-3xl font-semibold">{t.featured}</h2>
            <button
              type="button"
              onClick={onNavigateShop}
              className="shrink-0 text-[15px] font-medium underline underline-offset-4 decoration-line hover:decoration-ink"
            >
              {t.seeAll}
            </button>
          </Reveal>
          <div className="mt-6 grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-7 sm:gap-x-5">
            {featured.map((p, i) => (
              <Reveal key={p.id} delay={i * 80}>
                <ProductCard
                  product={p}
                  categoryLabel={labels[p.category] || p.category}
                  t={t}
                  onOpen={onSelectProduct}
                  onQuickAdd={onQuickAdd}
                />
              </Reveal>
            ))}
          </div>
        </section>
      )}

      <Reveal className="defer-render">
        <AppDownloadCard t={t} />
      </Reveal>

      <Reveal className="defer-render">
        <ContactCard t={t} session={session} botUrl={botUrl} onRequireLogin={onRequireLogin} serverOnline={serverOnline} />
      </Reveal>
    </div>
  );
};
