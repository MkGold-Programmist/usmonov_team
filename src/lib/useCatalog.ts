import { useEffect, useState } from 'react';
import { getDb } from '../firebase';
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
  if (v && typeof (v as { toDate?: () => Date }).toDate === 'function') return (v as { toDate: () => Date }).toDate().toISOString();
  return typeof v === 'string' ? v : new Date().toISOString();
}

/**
 * Live product catalog.
 * 1) Server API. Long-running server: SSE stream. Vercel: light re-check every 45 s while visible.
 * 2) If the server is unreachable, read Firestore directly (public read access, SDK loaded lazily).
 * 3) Offline: last cached catalog.
 */
export function useCatalog(): { products: GearProduct[]; live: boolean } {
  const [products, setProducts] = useState<GearProduct[]>(readCache);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let es: EventSource | null = null;
    let unsubFirestore: (() => void) | null = null;
    let cleanupPoll: (() => void) | null = null;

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

    const useFirestore = async () => {
      const [{ collection, onSnapshot, query, where }, db] = await Promise.all([import('firebase/firestore'), getDb()]);
      if (cancelled) return;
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

    let pollTimer: number | null = null;
    let lastSnapshot = '';
    const fetchCatalog = () =>
      api<{ products: GearProduct[]; stream?: boolean }>('/api/products').then((data) => {
        // Re-render only when something actually changed
        const snapshot = JSON.stringify(data.products);
        if (snapshot !== lastSnapshot) {
          lastSnapshot = snapshot;
          apply(data.products);
        }
        return data;
      });

    fetchCatalog()
      .then((data) => {
        if (cancelled) return;
        if (data.stream === false) {
          // Serverless hosting: a light re-check while the page is visible
          // (much cheaper for weak phones than loading the Firestore SDK)
          const tick = () => {
            if (document.visibilityState === 'visible') void fetchCatalog().catch(() => setLive(false));
          };
          pollTimer = window.setInterval(tick, 45_000);
          document.addEventListener('visibilitychange', tick);
          cleanupPoll = () => document.removeEventListener('visibilitychange', tick);
          return;
        }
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
        // Server unreachable: read the public catalog straight from Firestore
        if (!cancelled) void useFirestore().catch(() => setLive(false));
      });

    return () => {
      cancelled = true;
      if (pollTimer) window.clearInterval(pollTimer);
      cleanupPoll?.();
      es?.close();
      unsubFirestore?.();
    };
  }, []);

  return { products, live };
}
