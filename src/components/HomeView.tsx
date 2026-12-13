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
            {t.heroTitle}
          </h1>
          <p className="mt-3 text-[15px] font-medium text-ink-soft">{t.heroFact}</p>
          <p className="mt-4 text-[16px] md:text-lg leading-relaxed text-muted max-w-[52ch]">{t.heroLead}</p>

          <div className="mt-6 grid gap-3 sm:flex sm:flex-wrap">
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
            {facts.map((f) => (
              <li key={f} className="flex items-center gap-2">
                <span className="w-1.5 h-1.5 rounded-full bg-red" aria-hidden="true" />
                {f}
              </li>
            ))}
          </ul>
        </div>

        <div className="relative w-full md:justify-self-end">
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

      <div className="defer-render">
        <ScheduleBlock t={t} onMore={onNavigateGym} />
      </div>

      {featured.length > 0 && (
        <section className="defer-render">
          <div className="flex items-end justify-between gap-4">
            <h2 className="text-xl sm:text-3xl font-semibold">{t.featured}</h2>
            <button
              type="button"
              onClick={onNavigateShop}
              className="shrink-0 text-[15px] font-medium underline underline-offset-4 decoration-line hover:decoration-ink"
            >
              {t.seeAll}
            </button>
          </div>
          <div className="mt-6 grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-7 sm:gap-x-5">
            {featured.map((p) => (
              <ProductCard
                key={p.id}
                product={p}
                categoryLabel={labels[p.category] || p.category}
                t={t}
                onOpen={onSelectProduct}
                onQuickAdd={onQuickAdd}
              />
            ))}
          </div>
        </section>
      )}

      <div className="defer-render">
        <AppDownloadCard t={t} />
      </div>

      <div className="defer-render">
        <ContactCard t={t} session={session} botUrl={botUrl} onRequireLogin={onRequireLogin} serverOnline={serverOnline} />
      </div>
    </div>
  );
};
