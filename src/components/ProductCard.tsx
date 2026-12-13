import React from 'react';
import { Plus } from 'lucide-react';
import { formatCurrency, type GearProduct } from '../utils/storeLogic';
import { fmt, type TranslationStrings } from '../utils/i18n';
import { ProductVisual } from './ProductVisual';

export function StockNote({ product, t }: { product: GearProduct; t: TranslationStrings }) {
  if (product.stock <= 0) return <span className="text-red font-medium">{t.outOfStock}</span>;
  if (product.stock <= 3) return <span className="text-ink-soft">{fmt(t.fewLeft, { n: product.stock })}</span>;
  return <span className="text-muted">{t.inStock}</span>;
}

interface ProductCardProps {
  product: GearProduct;
  categoryLabel: string;
  t: TranslationStrings;
  onOpen: (p: GearProduct) => void;
  onQuickAdd: (p: GearProduct) => void;
  eager?: boolean;
}

export const ProductCard: React.FC<ProductCardProps> = ({ product, categoryLabel, t, onOpen, onQuickAdd, eager }) => {
  const soldOut = product.stock <= 0;
  return (
    <article className="lift group relative flex flex-col">
      <button
        type="button"
        onClick={() => onOpen(product)}
        className="block w-full aspect-square rounded-[22px] overflow-hidden text-left"
        aria-label={product.name}
      >
        <ProductVisual
          imageKey={product.imageKey}
          alt={product.name}
          eager={eager}
          className={`transition-transform duration-500 ease-out-expo group-hover:scale-[1.04] ${soldOut ? 'opacity-50' : ''}`}
        />
      </button>

      {!soldOut && (
        <button
          type="button"
          onClick={() => onQuickAdd(product)}
          aria-label={`${t.addToCart}: ${product.name}`}
          className="absolute right-2.5 top-2.5 w-10 h-10 rounded-full bg-surface text-ink flex items-center justify-center shadow-[0_1px_2px_rgba(0,0,0,0.08)] hover:bg-ink hover:text-on-ink transition-[background-color,color,transform] duration-300 hover:rotate-90 active:scale-90"
        >
          <Plus className="w-5 h-5" />
        </button>
      )}

      <button type="button" onClick={() => onOpen(product)} className="mt-3 px-1 text-left">
        <p className="text-[13px] text-muted">{categoryLabel}</p>
        <h3 className="mt-0.5 font-sans text-[15px] leading-snug font-medium text-ink line-clamp-2 tracking-normal">
          {product.name}
        </h3>
        <div className="mt-1.5 flex items-baseline justify-between gap-2">
          <span className="font-display text-[17px] font-semibold tabular">{formatCurrency(product.price)}</span>
          <span className="text-[12px] text-right">
            <StockNote product={product} t={t} />
          </span>
        </div>
      </button>
    </article>
  );
};
