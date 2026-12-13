import React, { useEffect, useState } from 'react';
import { resolveImageUrl } from '../lib/api';
import variants from '../data/imageVariants.json';

const HAS_VARIANTS = new Set<string>(variants as string[]);

/** Club logo mark (cropped from the official logo). */
export const LogoMark: React.FC<{ className?: string }> = ({ className = 'w-9 h-9' }) => (
  <img src="/logo-160.jpg" alt="" aria-hidden="true" width={160} height={160} className={`${className} rounded-full object-cover`} />
);

/** srcset with the WebP variants made by scripts/optimize_images.py (only for bundled images). */
export function responsiveSrcSet(path: string): string | undefined {
  if (!HAS_VARIANTS.has(path)) return undefined;
  const base = path.replace(/\.(jpe?g|png)$/i, '');
  return `${base}.w480.webp 480w, ${base}.w960.webp 960w`;
}

interface ProductVisualProps {
  imageKey: string;
  alt: string;
  className?: string;
  eager?: boolean;
  /** Rendered width hint for srcset (CSS sizes) */
  sizes?: string;
}

/**
 * Product photo on the "mat" tile. Photos are shown whole (contain), never cropped,
 * so shoes and singlets from different suppliers look consistent.
 */
export const ProductVisual: React.FC<ProductVisualProps> = ({
  imageKey,
  alt,
  className = '',
  eager,
  sizes = '(min-width: 1024px) 280px, (min-width: 768px) 30vw, 46vw',
}) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [imageKey]);

  const isPlaceholder = !imageKey || imageKey.startsWith('studio_') || failed;
  const srcSet = isPlaceholder ? undefined : responsiveSrcSet(imageKey);

  return (
    <div className={`mat-tile w-full h-full ${className}`}>
      {isPlaceholder ? (
        <div className="absolute inset-0 flex items-center justify-center">
          <LogoMark className="w-1/3 h-auto aspect-square opacity-90" />
        </div>
      ) : (
        <img
          src={resolveImageUrl(imageKey)}
          srcSet={srcSet}
          sizes={srcSet ? sizes : undefined}
          alt={alt}
          width={480}
          height={480}
          loading={eager ? 'eager' : 'lazy'}
          fetchPriority={eager ? 'high' : 'auto'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="absolute inset-0 w-full h-full object-contain p-[9%] mix-blend-multiply"
        />
      )}
    </div>
  );
};
