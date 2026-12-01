import React, { useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { GearProduct } from '../utils/storeLogic';
import { CATEGORY_LABELS, type AppLanguage, type TranslationStrings } from '../utils/i18n';
import { HERO_MEDIA } from '../data/seedData';
import type { StoredSession } from '../lib/api';
import { ProductCard } from './ProductCard';
import { ContactCard } from './ContactCard';
import { AppDownloadCard } from './AppDownload';
import { ScheduleBlock } from './GymView';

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
  const [muted, setMuted] = useState(true);
  const inStock = products.filter((p) => p.stock > 0);
  const featured = (inStock.filter((p) => p.featured).length >= 4 ? inStock.filter((p) => p.featured) : inStock).slice(0, 4);
  const labels = CATEGORY_LABELS[lang];

  return (
    <div className="space-y-10 sm:space-y-20 pb-6">
      {/* Hero: the mat itself. Video on one side, the promise on the other. */}
      <section className="grid md:grid-cols-[1.1fr_0.9fr] gap-6 md:gap-10 items-center">
        <div className="order-2 md:order-1">
          <h1 className="text-[28px] leading-[1.1] sm:text-5xl lg:text-6xl font-semibold">{t.heroTitle}</h1>
          <p className="mt-4 text-[15px] sm:text-lg text-ink-soft leading-relaxed max-w-xl">{t.heroLead}</p>
          <div className="mt-6 grid grid-cols-2 sm:flex sm:flex-wrap gap-2.5 sm:gap-3">
            <button type="button" onClick={onNavigateGym} className="btn btn-primary">
              {t.heroCtaGym}
            </button>
            <button type="button" onClick={onNavigateShop} className="btn btn-ghost">
              {t.heroCtaShop}
            </button>
          </div>
        </div>

        <div className="order-1 md:order-2 relative rounded-[24px] sm:rounded-[28px] overflow-hidden bg-black aspect-[4/3] md:aspect-[4/5] max-h-[72vh] md:max-h-[640px] w-full md:justify-self-end">
          <video
            src={HERO_MEDIA.WRESTLING_VIDEO}
            poster={HERO_MEDIA.HERO_FALLBACK_IMAGE}
            autoPlay
            loop
            muted={muted}
            playsInline
            preload="metadata"
            aria-label="Тренировка в зале UsmonovTeam"
            className="absolute inset-0 w-full h-full object-cover"
          />
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? t.soundOn : t.soundOff}
            className="absolute right-3 bottom-3 w-11 h-11 rounded-full bg-black/45 backdrop-blur text-white flex items-center justify-center"
          >
            {muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />}
          </button>
        </div>
      </section>

      <ScheduleBlock t={t} onMore={onNavigateGym} />

      {featured.length > 0 && (
        <section>
          <div className="flex items-end justify-between gap-4">
            <h2 className="text-xl sm:text-3xl font-semibold">{t.featured}</h2>
            <button type="button" onClick={onNavigateShop} className="text-[15px] font-medium underline underline-offset-4 decoration-line hover:decoration-ink">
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

      <AppDownloadCard t={t} />

      <ContactCard t={t} session={session} botUrl={botUrl} onRequireLogin={onRequireLogin} serverOnline={serverOnline} />
    </div>
  );
};
