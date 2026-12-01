import React, { useEffect, useState } from 'react';
import { resolveImageUrl } from '../lib/api';

/** Club logo mark (cropped from the official logo). */
export const LogoMark: React.FC<{ className?: string }> = ({ className = 'w-9 h-9' }) => (
  <img src="/logo-160.jpg" alt="" aria-hidden="true" className={`${className} rounded-full object-cover`} />
);

interface ProductVisualProps {
  imageKey: string;
  alt: string;
  className?: string;
  eager?: boolean;
}

/**
 * Product photo on the "mat" tile. Photos are shown whole (contain), never cropped,
 * so shoes and singlets from different suppliers look consistent.
 */
export const ProductVisual: React.FC<ProductVisualProps> = ({ imageKey, alt, className = '', eager }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [imageKey]);

  const isPlaceholder = !imageKey || imageKey.startsWith('studio_') || failed;

  return (
    <div className={`mat-tile w-full h-full ${className}`}>
      {isPlaceholder ? (
        <div className="absolute inset-0 flex items-center justify-center">
          <LogoMark className="w-1/3 h-auto aspect-square opacity-90" />
        </div>
      ) : (
        <img
          src={resolveImageUrl(imageKey)}
          alt={alt}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="absolute inset-0 w-full h-full object-contain p-[9%] mix-blend-multiply"
        />
      )}
    </div>
  );
};
