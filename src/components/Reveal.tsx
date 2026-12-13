import React, { useEffect, useRef } from 'react';

// One IntersectionObserver for the whole page: cheap even with dozens of elements
let observer: IntersectionObserver | null = null;
function getObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  observer ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add('is-in');
          observer?.unobserve(e.target);
        }
      }
    },
    { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
  );
  return observer;
}

type RevealProps<T extends keyof React.JSX.IntrinsicElements> = {
  as?: T;
  /** Delay in ms (for staggering lists) */
  delay?: number;
  className?: string;
  children?: React.ReactNode;
} & Omit<React.ComponentPropsWithoutRef<T>, 'className' | 'children'>;

/** Fades and lifts its content in when it scrolls into view (once). */
export function Reveal<T extends keyof React.JSX.IntrinsicElements = 'div'>({
  as,
  delay = 0,
  className = '',
  children,
  style,
  ...rest
}: RevealProps<T> & { style?: React.CSSProperties }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    const io = getObserver();
    if (!el) return;
    if (!io) {
      el.classList.add('is-in');
      return;
    }
    io.observe(el);
    return () => io.unobserve(el);
  }, []);
  const Tag = (as || 'div') as React.ElementType;
  return (
    <Tag
      ref={ref}
      className={`reveal ${className}`}
      style={{ ...style, ['--d' as string]: `${delay}ms` }}
      {...rest}
    >
      {children}
    </Tag>
  );
}
