import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Home, Dumbbell, ShoppingBag, User, ShoppingCart, Phone, Send, Download } from 'lucide-react';
import { CLUB_CONTACT, type CartItem, type GearProduct } from './utils/storeLogic';
import { TRANSLATIONS, type AppLanguage } from './utils/i18n';
import { useCatalog } from './lib/useCatalog';
import { api, ApiError, IS_NATIVE, loadSession, openExternal, saveSession, type StoredSession } from './lib/api';
import { initNativeShell } from './lib/native';
import { HomeView } from './components/HomeView';
import { GymView } from './components/GymView';
import { GearsView } from './components/GearsView';
import { ProfileView } from './components/ProfileView';
// Cart and sign-in sheets load on first use (smaller first download); prefetched when the browser is idle
const loadCart = () => import('./components/CartSheet');
const loadAuth = () => import('./components/AuthSheet');
const CartSheet = lazy(() => loadCart().then((m) => ({ default: m.CartSheet })));
const AuthSheet = lazy(() => loadAuth().then((m) => ({ default: m.AuthSheet })));
import { LogoMark } from './components/ProductVisual';
import { LanguageSwitch } from './components/LanguageSwitch';
import { ThemeToggle } from './components/ThemeToggle';
import { APK_URL, showAppDownload } from './components/AppDownload';
import { useTheme } from './lib/useTheme';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';

export type ActiveTab = 'home' | 'gym' | 'shop' | 'profile';
const TABS: ActiveTab[] = ['home', 'gym', 'shop', 'profile'];

const CART_KEY = 'ut_cart_v3';
const LANG_KEY = 'ut_lang_v1';

function readUrlState(): { tab: ActiveTab; productId: string | null } {
  const params = new URLSearchParams(window.location.search);
  const productId = params.get('product');
  const tab = params.get('tab') as ActiveTab | null;
  return { tab: productId ? 'shop' : tab && TABS.includes(tab) ? tab : 'home', productId };
}

function readStored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [lang, setLang] = useState<AppLanguage>(() => {
    const saved = readStored<string>(LANG_KEY, 'ru');
    return saved === 'tj' || saved === 'en' ? saved : 'ru';
  });
  const t = TRANSLATIONS[lang];
  const { theme, toggle: toggleTheme } = useTheme();

  const initialUrl = useMemo(readUrlState, []);
  const [tab, setTab] = useState<ActiveTab>(initialUrl.tab);
  const [productId, setProductId] = useState<string | null>(initialUrl.productId);

  const { products } = useCatalog();
  const selectedProduct = productId ? products.find((p) => p.id === productId) || null : null;

  const [cart, setCart] = useState<CartItem[]>(() => readStored<CartItem[]>(CART_KEY, []));
  const [cartOpen, setCartOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [afterLogin, setAfterLogin] = useState<'cart' | null>(null);
  const [session, setSession] = useState<StoredSession | null>(loadSession);
  const [config, setConfig] = useState({ smsEnabled: false, botUsername: CLUB_CONTACT.botUsername });
  /** null = checking, false = API server unreachable (orders go via WhatsApp/Telegram) */
  const [serverOnline, setServerOnline] = useState<boolean | null>(null);

  const botUrl = `https://t.me/${config.botUsername.replace(/^@/, '')}`;

  // Prefetch the cart/sign-in code when the browser is idle, so the first tap opens instantly
  const [sheetsReady, setSheetsReady] = useState(false);
  useEffect(() => {
    const prefetch = () => {
      void Promise.all([loadCart(), loadAuth()]).then(() => setSheetsReady(true));
    };
    const w = window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(prefetch, { timeout: 4000 });
    else window.setTimeout(prefetch, 2500);
  }, []);

  // ------------------------------------------------------------ persistence
  useEffect(() => {
    try {
      localStorage.setItem(LANG_KEY, JSON.stringify(lang));
      document.documentElement.lang = lang === 'tj' ? 'tg' : lang;
    } catch {
      // ignore
    }
  }, [lang]);

  useEffect(() => {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      // ignore
    }
  }, [cart]);

  // Keep cart prices/stock in sync with the live catalog (owner edits via Telegram)
  useEffect(() => {
    setCart((prev) => {
      const next = prev
        .map((item) => {
          const fresh = products.find((p) => p.id === item.product.id);
          return fresh ? { ...item, product: fresh } : null;
        })
        .filter((i): i is CartItem => i !== null);
      return JSON.stringify(next) === JSON.stringify(prev) ? prev : next;
    });
  }, [products]);

  // ------------------------------------------------------------ bootstrap
  useEffect(() => {
    const tg = (window as unknown as { Telegram?: { WebApp?: { ready: () => void; expand: () => void; initData?: string } } })
      .Telegram?.WebApp;
    if (tg?.initData) {
      tg.ready();
      tg.expand();
    }
    void initNativeShell();

    api<{ smsEnabled: boolean; botUsername: string }>('/api/config')
      .then((c) => {
        setConfig({ smsEnabled: c.smsEnabled, botUsername: c.botUsername || CLUB_CONTACT.botUsername });
        setServerOnline(true);
      })
      .catch(() => setServerOnline(false));
  }, []);

  const logout = useCallback(() => {
    saveSession(null);
    setSession(null);
  }, []);

  useEffect(() => {
    if (!session) return;
    api('/api/me', { token: session.token }).catch((err) => {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) logout();
    });
    // validate once on startup
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------ navigation (history-aware)
  const navigate = useCallback((nextTab: ActiveTab, nextProduct: string | null = null) => {
    setTab(nextTab);
    setProductId(nextProduct);
    const params = new URLSearchParams();
    if (nextProduct) params.set('product', nextProduct);
    else if (nextTab !== 'home') params.set('tab', nextTab);
    const url = `${window.location.pathname}${params.toString() ? `?${params}` : ''}`;
    window.history.pushState({ tab: nextTab, product: nextProduct }, '', url);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  useEffect(() => {
    const onPop = () => {
      const s = readUrlState();
      setTab(s.tab);
      setProductId(s.productId);
      setCartOpen(false);
      setAuthOpen(false);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // ------------------------------------------------------------ cart
  const addToCart = (product: GearProduct, size: string, quantity: number) => {
    if (product.stock <= 0) return;
    setCart((prev) => {
      const idx = prev.findIndex((i) => i.product.id === product.id && i.selectedSize === size);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx], product, quantity: Math.min(product.stock, next[idx].quantity + quantity) };
        return next;
      }
      return [...prev, { product, selectedSize: size, selectedVariant: product.variants, quantity: Math.min(product.stock, quantity) }];
    });
  };

  const quickAdd = (product: GearProduct) => {
    const firstSize = product.sizes.split(',').map((s) => s.trim()).filter(Boolean)[0] || 'Standard';
    addToCart(product, firstSize, 1);
    setCartOpen(true);
  };

  const updateQty = (index: number, delta: number) =>
    setCart((prev) => {
      const target = prev[index];
      if (!target) return prev;
      const q = Math.min(Math.max(1, target.product.stock), target.quantity + delta);
      if (q <= 0) return prev.filter((_, i) => i !== index);
      return prev.map((it, i) => (i === index ? { ...it, quantity: q } : it));
    });

  const cartCount = cart.reduce((s, i) => s + i.quantity, 0);

  const requireLogin = (resume: 'cart' | null = null) => {
    setAfterLogin(resume);
    setCartOpen(false);
    setAuthOpen(true);
  };

  const onSignedIn = useCallback(
    (s: StoredSession) => {
      saveSession(s);
      setSession(s);
      setAuthOpen(false);
      if (afterLogin === 'cart') setCartOpen(true);
      setAfterLogin(null);
    },
    [afterLogin]
  );

  // ------------------------------------------------------------ layout
  const navItems = [
    { id: 'home' as const, label: t.navHome, icon: Home },
    { id: 'gym' as const, label: t.navGym, icon: Dumbbell },
    { id: 'shop' as const, label: t.navShop, icon: ShoppingBag },
    { id: 'profile' as const, label: t.navProfile, icon: User },
  ];

  return (
    <div className="min-h-dvh flex flex-col">
      <OfflineIndicator label={t.offline} />

      {/* Phone: slim solid bar (no blur — blur repaints on every scroll frame on weak phones).
          Tablet/desktop: a compact floating pill. */}
      <header className="sticky top-0 z-40 bg-paper/95 lg:bg-transparent pt-safe lg:pt-3 lg:px-6">
        <div className="max-w-[1200px] mx-auto h-14 lg:h-[60px] px-5 sm:px-6 lg:pl-3 lg:pr-2 flex items-center gap-3 lg:gap-6 lg:rounded-full lg:bg-surface/90 lg:backdrop-blur-md lg:ring-1 lg:ring-line lg:shadow-[0_10px_30px_-18px_rgba(0,0,0,0.35)]">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="flex items-center gap-2 min-w-0 shrink"
            aria-label="UsmonovTeam"
          >
            <LogoMark className="w-8 h-8 md:w-9 md:h-9 shrink-0" />
            <span className="font-display text-[15px] md:text-[17px] font-semibold tracking-tight truncate">
              Usmonov<span className="text-red">Team</span>
            </span>
          </button>

          <nav aria-label="Основная навигация" className="hidden lg:flex items-center gap-1 ml-4">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate(item.id)}
                aria-current={tab === item.id ? 'page' : undefined}
                className={`px-4 h-10 rounded-full text-[15px] font-medium transition-colors ${
                  tab === item.id ? 'bg-surface text-ink' : 'text-muted hover:text-ink'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-2 shrink-0">
            <ThemeToggle theme={theme} onToggle={toggleTheme} label={theme === 'dark' ? t.themeLight : t.themeDark} />
            <LanguageSwitch lang={lang} onChange={setLang} />
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="hidden lg:inline-flex btn btn-primary !min-h-[42px] !px-4 relative"
              aria-label={`${t.cart}: ${cartCount}`}
            >
              <ShoppingCart className="w-4 h-4" />
              {t.cart}
              {cartCount > 0 && (
                <span key={cartCount} className="bump tabular rounded-full bg-red px-2 text-[12px] leading-5">
                  {cartCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full min-w-0 max-w-[1200px] mx-auto px-5 sm:px-6 pt-4 sm:pt-8 md:pt-10">
        <div key={`${tab}:${productId || ''}`} className="page-in">
        {tab === 'home' && (
          <HomeView
            products={products}
            lang={lang}
            t={t}
            session={session}
            botUrl={botUrl}
            onNavigateShop={() => navigate('shop')}
            onNavigateGym={() => navigate('gym')}
            onSelectProduct={(p) => navigate('shop', p.id)}
            onQuickAdd={quickAdd}
            onRequireLogin={() => requireLogin(null)}
            serverOnline={serverOnline !== false}
          />
        )}
        {tab === 'gym' && <GymView t={t} botUrl={botUrl} />}
        {tab === 'shop' && (
          <GearsView
            products={products}
            selectedProduct={selectedProduct}
            lang={lang}
            t={t}
            onSelectProduct={(p) => (p ? navigate('shop', p.id) : window.history.length > 1 ? window.history.back() : navigate('shop'))}
            onAddToCart={addToCart}
            onQuickAdd={quickAdd}
          />
        )}
        {tab === 'profile' && (
          <ProfileView
            t={t}
            session={session}
            serverOnline={serverOnline !== false}
            botUrl={botUrl}
            onRequireLogin={() => requireLogin(null)}
            onLogout={logout}
            onGoShopping={() => navigate('shop')}
          />
        )}
        </div>
      </main>

      <footer className="mt-12 md:mt-16 w-full bg-surface pb-[calc(76px+env(safe-area-inset-bottom))] lg:pb-0">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 py-7 md:py-8 flex flex-col md:flex-row md:items-center justify-between gap-5 text-sm text-muted">
          <div className="flex items-center gap-3">
            <LogoMark className="w-8 h-8" />
            <p>
              © {new Date().getFullYear()} UsmonovTeam · {t.city}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 md:gap-x-6">
            <a
              href={CLUB_CONTACT.phoneHref}
              className="inline-flex items-center gap-2 h-10 px-4 md:px-0 rounded-full bg-paper md:bg-transparent text-ink font-medium tabular hover:text-red"
            >
              <Phone className="w-4 h-4" />
              {CLUB_CONTACT.phoneFormatted}
            </a>
            <button
              type="button"
              onClick={() => openExternal(botUrl)}
              className="inline-flex items-center gap-2 h-10 px-4 md:px-0 rounded-full bg-paper md:bg-transparent text-ink font-medium hover:text-red"
            >
              <Send className="w-4 h-4" />
              {config.botUsername}
            </button>
            {showAppDownload() ? (
              <a
                href={APK_URL}
                download
                className="inline-flex items-center gap-2 h-10 px-4 md:px-0 rounded-full bg-paper md:bg-transparent text-ink font-medium hover:text-red"
              >
                <Download className="w-4 h-4" />
                {t.appTitle}
              </a>
            ) : (
              !IS_NATIVE && (
                <span className="hidden md:inline-flex">
                  <PWAInstallButton label={t.installApp} />
                </span>
              )
            )}
            <a href="/privacy.html" className="inline-flex items-center h-10 px-1 md:px-0 text-muted hover:text-ink underline-offset-4 hover:underline">
              {t.privacy}
            </a>
          </div>
        </div>
      </footer>

      {/* Phone tab bar */}
      <nav
        aria-label="Навигация"
        className="lg:hidden fixed inset-x-0 bottom-0 z-40 bg-surface/[0.97] border-t border-line/70 pb-safe"
      >
        <div className="grid grid-cols-5 h-[60px] max-w-md mx-auto">
          {[...navItems.slice(0, 3), { id: 'cart' as const, label: t.cart, icon: ShoppingCart }, navItems[3]].map((item) => {
            const Icon = item.icon;
            const isCart = item.id === 'cart';
            const active = !isCart && tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => (isCart ? setCartOpen(true) : navigate(item.id as ActiveTab))}
                aria-current={active ? 'page' : undefined}
                aria-label={isCart && cartCount > 0 ? `${item.label}: ${cartCount}` : undefined}
                className={`min-w-0 flex flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium transition-colors ${
                  active ? 'text-ink' : 'text-muted'
                }`}
              >
                <span
                  className={`relative flex items-center justify-center w-12 h-7 rounded-full transition-[background-color,transform] duration-300 ease-out-expo ${
                    active ? 'bg-ink/[0.08] scale-105' : 'scale-100'
                  }`}
                >
                  <Icon className="w-[21px] h-[21px]" strokeWidth={active ? 2.2 : 1.8} />
                  {isCart && cartCount > 0 && (
                    <span
                      key={cartCount}
                      className="bump absolute -top-1 right-1.5 min-w-[17px] h-[17px] px-1 rounded-full bg-red text-white text-[10px] leading-[17px] text-center tabular"
                    >
                      {cartCount}
                    </span>
                  )}
                </span>
                <span className="max-w-full truncate px-0.5">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <Suspense fallback={null}>
      {(cartOpen || sheetsReady) && <CartSheet
        open={cartOpen}
        serverOnline={serverOnline !== false}
        onServerOffline={() => setServerOnline(false)}
        botUrl={botUrl}
        items={cart}
        t={t}
        session={session}
        onClose={() => setCartOpen(false)}
        onUpdateQuantity={updateQty}
        onRemove={(i) => setCart((prev) => prev.filter((_, idx) => idx !== i))}
        onRequireLogin={() => requireLogin('cart')}
        onOrderPlaced={() => setCart([])}
        onSessionInvalid={logout}
        onGoShopping={() => {
          setCartOpen(false);
          navigate('shop');
        }}
      />}

      {(authOpen || sheetsReady) && <AuthSheet
        open={authOpen}
        t={t}
        smsEnabled={config.smsEnabled}
        onClose={() => setAuthOpen(false)}
        onSignedIn={onSignedIn}
      />}
      </Suspense>
    </div>
  );
}
