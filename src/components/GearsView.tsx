import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, Search, Share2, Check, Minus, Plus } from 'lucide-react';
import { BLUEPRINT_CONSTRAINTS, filterAndSortProducts, formatCurrency, type GearProduct } from '../utils/storeLogic';
import { CATEGORY_LABELS, type AppLanguage, type TranslationStrings } from '../utils/i18n';
import { ProductCard, StockNote } from './ProductCard';
import { ProductVisual } from './ProductVisual';
import { Reveal } from './Reveal';

interface GearsViewProps {
  products: GearProduct[];
  selectedProduct: GearProduct | null;
  lang: AppLanguage;
  t: TranslationStrings;
  onSelectProduct: (product: GearProduct | null) => void;
  onAddToCart: (product: GearProduct, size: string, quantity: number) => void;
  onQuickAdd: (product: GearProduct) => void;
}

type SortKey = 'featured' | 'price-asc' | 'price-desc';

export const GearsView: React.FC<GearsViewProps> = (props) =>
  props.selectedProduct ? <ProductDetail {...props} product={props.selectedProduct} /> : <Catalog {...props} />;

function Catalog({ products, lang, t, onSelectProduct, onQuickAdd }: GearsViewProps) {
  const [category, setCategory] = useState('All');
  const [queryText, setQueryText] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('featured');
  const labels = CATEGORY_LABELS[lang];

  const categories = useMemo(
    () => ['All', ...BLUEPRINT_CONSTRAINTS.CATEGORIES.filter((c) => products.some((p) => p.category === c))],
    [products]
  );
  const visible = filterAndSortProducts(products, { category, searchQuery: queryText, sortBy });
  // Sold-out items go last
  visible.sort((a, b) => Number(b.stock > 0) - Number(a.stock > 0));

  return (
    <div className="pb-10">
      <h1 className="text-[26px] sm:text-4xl font-semibold">{t.shopTitle}</h1>

      <div className="mt-5 flex flex-col sm:flex-row gap-2.5">
        <label className="relative flex-1">
          <span className="sr-only">{t.search}</span>
          <Search className="w-5 h-5 text-muted absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder={t.search}
            className="field !rounded-full pl-12"
          />
        </label>
        <label className="relative sm:w-56">
          <span className="sr-only">{t.sortFeatured}</span>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="field !rounded-full appearance-none pr-11"
          >
            <option value="featured">{t.sortFeatured}</option>
            <option value="price-asc">{t.sortPriceAsc}</option>
            <option value="price-desc">{t.sortPriceDesc}</option>
          </select>
          <ChevronDown className="w-4 h-4 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none" />
        </label>
      </div>

      <div role="tablist" className="mt-4 -mx-4 px-4 flex gap-2 overflow-x-auto no-scrollbar">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={category === cat}
            onClick={() => setCategory(cat)}
            className="chip shrink-0"
          >
            {cat === 'All' ? t.all : labels[cat] || cat}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="py-16 text-center text-muted">{t.nothingFound}</p>
      ) : (
        <div className="mt-6 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-3 gap-y-7 sm:gap-x-5">
          {visible.map((p, i) => (
            <Reveal key={p.id} delay={(i % 4) * 70}>
              <ProductCard
                product={p}
                categoryLabel={labels[p.category] || p.category}
                t={t}
                eager={i < 4}
                onOpen={onSelectProduct}
                onQuickAdd={onQuickAdd}
              />
            </Reveal>
          ))}
        </div>
      )}
    </div>
  );
}

function ProductDetail({
  product,
  products,
  lang,
  t,
  onSelectProduct,
  onAddToCart,
  onQuickAdd,
}: GearsViewProps & { product: GearProduct }) {
  const sizes = product.sizes.split(',').map((s) => s.trim()).filter(Boolean);
  const [size, setSize] = useState(sizes[0] || 'Standard');
  const [qty, setQty] = useState(1);
  const [copied, setCopied] = useState(false);
  const [added, setAdded] = useState(false);
  const labels = CATEGORY_LABELS[lang];
  const soldOut = product.stock <= 0;

  useEffect(() => {
    setSize(sizes[0] || 'Standard');
    setQty(1);
    window.scrollTo({ top: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id]);

  const similar = products
    .filter((p) => p.id !== product.id && p.stock > 0)
    .sort((a, b) => Number(b.category === product.category) - Number(a.category === product.category))
    .slice(0, 4);

  const share = async () => {
    const url = `${window.location.origin}/?product=${encodeURIComponent(product.id)}`;
    try {
      if (navigator.share) await navigator.share({ title: product.name, url });
      else await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // cancelled
    }
  };

  const add = () => {
    onAddToCart(product, size, qty);
    setAdded(true);
    setTimeout(() => setAdded(false), 1600);
  };

  return (
    <div className="pb-28 lg:pb-12">
      <div className="flex items-center justify-between">
        <button type="button" onClick={() => onSelectProduct(null)} className="btn btn-ghost !min-h-[42px] !px-4">
          <ArrowLeft className="w-4 h-4" />
          {t.back}
        </button>
        <button type="button" onClick={share} className="btn btn-ghost !min-h-[42px] !px-4" aria-label={t.share}>
          {copied ? <Check className="w-4 h-4 text-ok" /> : <Share2 className="w-4 h-4" />}
          <span className="hidden sm:inline">{copied ? t.copied : t.share}</span>
        </button>
      </div>

      <div className="mt-5 grid md:grid-cols-2 gap-6 md:gap-10 items-start">
        <div className="aspect-square rounded-[24px] sm:rounded-[28px] overflow-hidden md:sticky md:top-24">
          <ProductVisual imageKey={product.imageKey} alt={product.name} eager />
        </div>

        <div>
          <p className="text-sm text-muted">{labels[product.category] || product.category}</p>
          <h1 className="mt-1 text-[22px] sm:text-3xl font-semibold leading-tight">{product.name}</h1>
          <div className="mt-3 flex items-baseline gap-3">
            <span className="font-display text-[26px] sm:text-3xl font-semibold tabular">{formatCurrency(product.price)}</span>
            <span className="text-sm">
              <StockNote product={product} t={t} />
            </span>
          </div>

          {product.variants && <p className="mt-4 text-[15px] text-ink-soft">{product.variants}</p>}

          {sizes.length > 0 && (
            <fieldset className="mt-6">
              <legend className="text-sm font-medium mb-2">{t.size}</legend>
              <div className="flex flex-wrap gap-2">
                {sizes.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={size === s}
                    onClick={() => setSize(s)}
                    className="chip min-w-[52px] justify-center"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </fieldset>
          )}

          {/* Add to cart: sticky bar on phones, inline on larger screens */}
          <div className="fixed lg:static inset-x-0 bottom-[calc(60px+env(safe-area-inset-bottom))] z-30 lg:z-auto bg-paper/[0.97] lg:bg-transparent px-4 lg:px-0 py-3 lg:py-0 lg:mt-8 border-t border-line lg:border-0">
            <div className="flex gap-2 sm:gap-3 max-w-[1200px] mx-auto">
              <div className="flex items-center rounded-full bg-surface shadow-[inset_0_0_0_1px_var(--color-line)]">
                <button
                  type="button"
                  aria-label="−1"
                  onClick={() => setQty((q) => Math.max(1, q - 1))}
                  className="w-10 sm:w-11 h-12 flex items-center justify-center"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="w-6 text-center font-semibold tabular" aria-label={t.quantity}>
                  {qty}
                </span>
                <button
                  type="button"
                  aria-label="+1"
                  disabled={qty >= product.stock}
                  onClick={() => setQty((q) => Math.min(product.stock, q + 1))}
                  className="w-10 sm:w-11 h-12 flex items-center justify-center disabled:opacity-30"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              <button type="button" disabled={soldOut} onClick={add} className="btn btn-red flex-1 min-w-0 !px-4">
                {added ? <Check className="w-4 h-4" /> : null}
                <span className="truncate">{soldOut ? t.outOfStock : added ? t.added : `${t.addToCart} · ${formatCurrency(product.price * qty)}`}</span>
              </button>
            </div>
          </div>

          <p className="mt-8 text-[15px] leading-relaxed text-ink-soft max-w-prose">{product.description}</p>
        </div>
      </div>

      {similar.length > 0 && (
        <section className="mt-14">
          <h2 className="text-xl font-semibold">{t.similar}</h2>
          <div className="mt-5 grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-7 sm:gap-x-5">
            {similar.map((p) => (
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
    </div>
  );
}
