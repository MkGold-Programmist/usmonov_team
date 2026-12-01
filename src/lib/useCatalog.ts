import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where, Timestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { API_BASE, api } from './api';
import type { GearProduct } from '../utils/storeLogic';
import { INITIAL_PRODUCTS } from '../data/seedData';

const CACHE_KEY = 'ut_catalog_v3';

function readCache(): GearProduct[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // ignore
  }
  return INITIAL_PRODUCTS;
}

function toIso(v: unknown): string {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  return typeof v === 'string' ? v : new Date().toISOString();
}

/**
 * Live product catalog.
 * 1) Server API + SSE stream (the server mirrors Firestore and is updated by the Telegram bot).
 * 2) If the server is unreachable, read Firestore directly (public read access).
 * 3) Offline: last cached catalog.
 */
export function useCatalog(): { products: GearProduct[]; live: boolean } {
  const [products, setProducts] = useState<GearProduct[]>(readCache);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;
    let unsubFirestore: (() => void) | null = null;

    const apply = (list: GearProduct[]) => {
      if (cancelled || !Array.isArray(list)) return;
      setProducts(list);
      setLive(true);
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(list));
      } catch {
        // ignore
      }
    };

    const useFirestore = () => {
      const q = query(collection(db, 'products'), where('price', '>=', 0));
      unsubFirestore = onSnapshot(
        q,
        (snap) => {
          if (snap.empty) return;
          apply(
            snap.docs
              .map((d) => {
                const data = d.data();
                return {
                  ...(data as GearProduct),
                  id: d.id,
                  createdAt: toIso(data.createdAt),
                  updatedAt: toIso(data.updatedAt),
                };
              })
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          );
        },
        () => setLive(false)
      );
    };

    api<{ products: GearProduct[] }>('/api/products')
      .then((data) => {
        apply(data.products);
        if (typeof EventSource !== 'undefined') {
          es = new EventSource(`${API_BASE}/api/products/stream`);
          es.addEventListener('catalog', (event) => {
            try {
              apply(JSON.parse((event as MessageEvent).data).products);
            } catch {
              // ignore malformed chunk
            }
          });
          es.onerror = () => setLive(false);
          es.onopen = () => setLive(true);
        }
      })
      .catch(() => {
        if (!cancelled) useFirestore();
      });

    return () => {
      cancelled = true;
      es?.close();
      unsubFirestore?.();
    };
  }, []);

  return { products, live };
}
