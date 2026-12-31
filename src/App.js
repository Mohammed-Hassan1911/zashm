import React, { useEffect, useState, useRef, useCallback, Suspense } from 'react';
import './index.css';
import { MotionConfig, motion } from 'framer-motion';
import { useStore } from './store';
import { AuthProvider, useAuth } from './lib/auth'; 
import {
  Instagram,
  Facebook,
  Ruler,
  Truck,
  FileText,
  Phone,
  Mail,
  Gem,
  Search,
  X
} from 'lucide-react';

import Header from './components/shop/Header';
import CartDrawer from './components/shop/CartDrawer';
import MobileNav from './components/shop/MobileNav';
import ErrorBoundary from './components/ui/ErrorBoundary';
import { ShopPageSkeleton, ProductPageSkeleton } from './components/ui/PageSkeletons';
import { OrderNotification, Toaster, toast } from './components/ui/BackToTop';
import WhatsAppButton from './components/ui/WhatsAppButton';
import MemoryDiscountGame from './components/shop/MemoryDiscountGame';
import { setPageMeta, setSiteJsonLd, clearProductJsonLd } from './lib/seo';
import { getFocusableElements, focusFirstElement, trapTabKey, redirectOutsideFocus } from './lib/focus-trap';
import { trackPageView } from './lib/ga';
import { resolveRoute } from './lib/routes';
import { lazyWithRetry } from './lib/chunkRecovery';

const loadHomePage = () => import('./pages/HomePage');
const loadShopPage = () => import('./pages/ShopPage');
const loadProductPage = () => import('./pages/ProductPage');
const loadTrackOrderPage = () => import('./pages/TrackOrder');
const loadCartPage = () => import('./pages/CartPage');
const loadAdminPage = () => import('./pages/AdminApp');
const loadNotFoundPage = () => import('./pages/NotFoundPage');

const HomePage = lazyWithRetry(loadHomePage);
const ShopPage = lazyWithRetry(loadShopPage);
const ProductPage = lazyWithRetry(loadProductPage);
const TrackOrder = lazyWithRetry(loadTrackOrderPage);
const CartPage = lazyWithRetry(() => loadCartPage().then(module => ({ default: module.CartPage })));
const CheckoutPage = lazyWithRetry(() => loadCartPage().then(module => ({ default: module.CheckoutPage })));
const WishlistPage = lazyWithRetry(() => loadCartPage().then(module => ({ default: module.WishlistPage })));
const AdminApp = lazyWithRetry(loadAdminPage);
const NotFoundPage = lazyWithRetry(loadNotFoundPage);

// Warm only the chunk a shopper is likely to open next. Preloading every public
// page on every route spent real bytes on pages most visitors never open; each
// lazy route still loads normally when it is actually requested.
const IDLE_PRELOAD_NEXT = {
  home: [loadShopPage],
  shop: [loadProductPage, loadCartPage],
  product: [loadCartPage, loadShopPage],
  cart: [loadTrackOrderPage],
  checkout: [loadTrackOrderPage],
  wishlist: [loadShopPage],
  track: [loadShopPage],
  notfound: [loadHomePage],
};

if (typeof window !== 'undefined') {
  window.toast = toast;
}

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <AppInner />
      </AuthProvider>
    </ErrorBoundary>
  );
}

function AppInner() {
  const { currentPage, syncPageFromLocation, setSelectedProduct, products } = useStore();
  const { session, loading } = useAuth(); 
  
  const refreshProducts = useStore((state) => state.refreshProducts);
  const refreshBundles = useStore((state) => state.refreshBundles);
  const refreshOrders = useStore((state) => state.refreshOrders);
  // The bag drawer owns the screen while it is open; WhatsApp sits above every
  // page layer, so remove it for the lifetime of the dialog.
  const cartOpen = useStore((state) => state.cartOpen);
  const productsLoadStatus = useStore((state) => state.productsLoadStatus);
  // The first footer mount on /product must wait for the catalogue to settle.
  // Before that, the clamped skeleton reserves one viewport; the real product
  // is taller, so mounting the footer earlier would pull it down again.
  const productCatalogPending = productsLoadStatus === 'idle' || productsLoadStatus === 'loading';

  const [activeModal, setActiveModal] = useState(null);
  // The footer is only added once the first page has actually committed. While a
  // lazy page chunk is still loading, the placeholder above it decides the
  // document height; mounting the footer at that moment made it jump when the
  // real content replaced the loader (CLS 0.103 / 0.146 at 1440px).
  const [firstPageReady, setFirstPageReady] = useState(false);
  const markPageReady = useCallback(() => setFirstPageReady(true), []);

  // The owner removed the scroll-to-top action: it kept covering content and
  // was not useful enough to justify the obstruction. WhatsApp stays on the
  // left on the home page; the reward game floats on the opposite side so a
  // discount is always one tap away without sitting in the product layout.

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = 'en';
      document.documentElement.dir = 'ltr';
    }
    // Site identity is global; mount it once and leave it in place across routes.
    setSiteJsonLd();
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    // Pause every CSS animation while the tab is in the background. Browsers
    // throttle rAF but keep compositing CSS animations off-screen on mobile,
    // which is what warms the phone up behind a notification shade.
    const sync = () => {
      document.body.classList.toggle('is-page-hidden', document.hidden === true);
    };
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      document.body.classList.remove('is-page-hidden');
    };
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      const route = syncPageFromLocation();
      if (route.page === 'product' && route.productId) {
        const product = useStore.getState().products.find(item => String(item.id) === String(route.productId));
        setSelectedProduct(product || null);
      }
    };

    handlePopState();
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [setSelectedProduct, syncPageFromLocation]);

  useEffect(() => {
    // Navigation lands at the top instantly: no scroll animation to wait on.
    window.scrollTo(0, 0);
  }, [currentPage]); 

  // Keep the document title / meta description in sync with the active page.
  useEffect(() => {
    const META = {
      shop: { title: 'Shop', description: 'Browse the full ZASHM collection — premium clothing with delivery across Egypt.' },
      cart: { title: 'Your Bag', robots: 'noindex, nofollow' },
      checkout: { title: 'Checkout', robots: 'noindex, nofollow' },
      wishlist: { title: 'Wishlist', robots: 'noindex, nofollow' },
      track: { title: 'Track Your Order', robots: 'noindex, nofollow' },
      admin: { title: 'Admin', robots: 'noindex, nofollow' },
      notfound: { title: 'Page Not Found', robots: 'noindex, nofollow' },
    };
    const meta = META[currentPage] || {};
    // ProductPage owns the product title. On a cold /product/:id load the
    // prerendered shell already carries it, so only refresh the other tags.
    setPageMeta(currentPage === 'product' ? { ...meta, preserveTitle: true } : meta);
    // ProductPage owns its own product JSON-LD; a route that is not a product
    // must never keep a previous product's structured data in <head>.
    if (currentPage !== 'product') clearProductJsonLd();

    // gtag's automatic page_view is disabled in lib/ga.js: every view (including
    // the first one) goes through the sanitizer before it can leave the browser.
    // Home and product do not have generic META titles. Use the loaded product
    // name when available, and never send an undefined page_title.
    let pageTitle = meta.title ? `${meta.title} — ZASHM` : document.title;
    if (currentPage === 'product') {
      const productId = window.location.pathname.split('/').filter(Boolean)[1];
      const product = useStore.getState().products.find(
        (item) => String(item?.id) === String(productId)
      );
      if (product?.name) pageTitle = `${product.name} — ZASHM`;
    }
    trackPageView(
      `${window.location.pathname}${window.location.search}`,
      pageTitle || undefined
    );
  }, [currentPage]);

  useEffect(() => {
    let idleHandle;
    let cancelled = false;
    async function loadOnlineData() {
      // A direct /checkout navigation does not need the catalogue for its first
      // paint. Let the route chunk and form land first, then load stock data in
      // idle time; pricing and totals remain server-authoritative at checkout.
      const route = resolveRoute();
      if (route.page === 'checkout' &&
          typeof window !== 'undefined' &&
          typeof window.requestIdleCallback === 'function') {
        idleHandle = window.requestIdleCallback(() => {
          if (cancelled) return;
          void refreshProducts().catch((err) => {
            console.error('Catalogue refresh failed:', err);
          });
          void refreshBundles().catch((err) => {
            console.error('Bundle refresh failed:', err);
          });
        });
      } else {
        await refreshProducts();
        if (!cancelled) await refreshBundles();
      }
      // الكوبونات لا تُجلب للواجهة إطلاقاً: تُتحقق عبر /api/coupons/validate
      // وتُدار في لوحة التحكم عبر /api/admin/coupons بعد تسجيل الدخول.
      // الطلبات تتطلب جلسة أدمن — لا نجلبها أبداً لزوار المتجر.
      if (!cancelled && session) {
        await refreshOrders();
      }
    }
    loadOnlineData().catch((err) => console.error('Online data refresh failed:', err));
    return () => {
      cancelled = true;
      if (idleHandle !== undefined &&
          typeof window !== 'undefined' &&
          typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleHandle);
      }
    };
  }, [session, refreshProducts, refreshBundles, refreshOrders]);

  useEffect(() => {
    const connection = typeof navigator !== 'undefined' ? navigator.connection : undefined;
    if (connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType)) return undefined;

    const next = IDLE_PRELOAD_NEXT[currentPage] || [];
    // No idle API means no preload: a timer would download during busy frames.
    if (next.length === 0 || typeof window.requestIdleCallback !== 'function') return undefined;

    const preload = () => {
      next.forEach((loadPage) => {
        loadPage().catch((error) => console.error('Storefront page preload failed:', error));
      });
    };

    const idleHandle = window.requestIdleCallback(preload);
    return () => window.cancelIdleCallback?.(idleHandle);
  }, [currentPage]);

  useEffect(() => {
    const route = resolveRoute();
    if (route.page !== 'product' || !route.productId) return;
    const product = useStore.getState().products.find(item => String(item.id) === String(route.productId));
    setSelectedProduct(product || null);
  }, [currentPage, products, setSelectedProduct]);

  if (loading && currentPage === 'admin') {
    return <AppStartupScreen />;
  }

  return (
    <MotionConfig reducedMotion="always">
    <div className="app-shell" style={{ minHeight: '100vh' }}>
      <Toaster />
      <OrderNotification />

      {currentPage === 'admin' ? (
        <React.Suspense
          fallback={<AppStartupScreen />}
        >
          <AdminApp />
        </React.Suspense>
      ) : (
        <>
          <a href="#main-content" className="skip-link">Skip to content</a>
          <Header />
          <CartDrawer />

          <main id="main-content" tabIndex={-1}>
            {/* No page exit animation: the old page used to stay mounted for
                380ms while the new one mounted underneath, so tapping a card
                showed the top of the home page before the product arrived.
                The new page fades in immediately, with no stale route on top. */}
            <motion.div
              key={currentPage}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
            >
              <Suspense fallback={<PageLoading page={currentPage} />}>
                <PageReadySignal
                  onReady={markPageReady}
                  ready={currentPage !== 'product' || !productCatalogPending}
                />
                {currentPage === 'home' && <HomePage />}
                {currentPage === 'shop' && <ShopPage />}
                {currentPage === 'product' && <ProductPage />}
                {currentPage === 'cart' && <CartPage />}
                {currentPage === 'checkout' && <CheckoutPage />}
                {currentPage === 'wishlist' && <WishlistPage />}
                {currentPage === 'track' && <TrackOrder />}
                {currentPage === 'notfound' && <NotFoundPage />}
              </Suspense>
            </motion.div>
          </main>

          {firstPageReady && <Footer setModal={setActiveModal} />}
          <MobileNav />
          {/* The owner keeps the support line on the landing page only, so the
              storefront routes stay quiet; the contact links in the footer and
              on the product page remain the way to reach the store. */}
          {currentPage === 'home' && !cartOpen && <WhatsAppButton />}
          {/* Floating reward game on the opposite side of WhatsApp, also on
              the home page only; one small icon, portal to body, hidden while
              a drawer/modal owns the screen. */}
          {currentPage === 'home' && !cartOpen && <MemoryDiscountGame />}

          <InfoModal type={activeModal} onClose={() => setActiveModal(null)} />
        </>
      )}
    </div>
    </MotionConfig>
  );
}

// Lives inside the page Suspense boundary, so its effect runs only after the
// real page has committed — never while the loading fallback is on screen.
function PageReadySignal({ onReady, ready = true }) {
  useEffect(() => {
    if (ready) onReady();
  }, [onReady, ready]);
  return null;
}

function PageLoading({ page }) {
  // The home page opens with a full-viewport hero. While its lazy chunk loads,
  // reserve exactly that height with the same .home-hero box so the footer
  // below does not jump into place when the hero mounts (CLS).
  if (page === 'home') {
    return (
      <div className="home-hero home-hero-skeleton" role="status" aria-label="Preparing ZASHM">
        <span className="app-startup-indicator" aria-hidden="true">
          <img src="/zashm-z-monogram.webp" alt="" />
        </span>
      </div>
    );
  }
  // /shop and /product are the two routes that were shifting the footer at
  // 1440px. Their skeletons mirror the real layout (same padding, same grid
  // and the same 3:4 image box) instead of a short generic spinner, so the
  // footer keeps its final position while the chunk loads.
  if (page === 'shop') return <ShopPageSkeleton />;
  if (page === 'product') return <ProductPageSkeleton />;
  return <AppStartupScreen compact />;
}

function AppStartupScreen({ compact = false }) {
  const [stalled, setStalled] = useState(false);

  // If a chunk request hangs (slow network / stuck cold start) the startup
  // screen would otherwise stay black forever. Offer a manual reload after a
  // reasonable wait; normal loads finish long before this fires.
  useEffect(() => {
    const timer = window.setTimeout(() => setStalled(true), 10000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className={`app-startup-screen${compact ? ' app-page-loading' : ''}`} role="status" aria-label="Preparing ZASHM">
      <span className="app-startup-indicator" aria-hidden="true">
        <img src="/zashm-z-monogram.webp" alt="" />
      </span>
      {stalled && (
        <div className="app-startup-stall">
          <p className="app-startup-stall-text">
            Taking longer than usual.
          </p>
          <button type="button" className="app-startup-stall-btn" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      )}
    </div>
  );
}

/* ================= MODAL COMPONENT ================= */
function InfoModal({ type, onClose }) {
  const closeRef = useRef(null);
  const dialogRef = useRef(null);
  // The caller passes a fresh arrow on every render; keep the latest callback
  // without re-running the effect and stealing focus from the dialog.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!type) return undefined;
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    const focusables = getFocusableElements(dialog);
    const closeButton = focusables.includes(closeRef.current) ? closeRef.current : focusables[0];
    if (closeButton) closeButton.focus();
    else focusFirstElement(dialog);

    // The footer link underneath must not scroll while the policy is open.
    const previousOverflow = document.body.style.overflow;
    const previousHtmlOverflow = document.documentElement.style.overflow;
    const previousBodyOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        onCloseRef.current();
        return;
      }
      trapTabKey(event, dialog);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      document.documentElement.style.overflow = previousHtmlOverflow;
      document.body.style.overscrollBehavior = previousBodyOverscroll;
      if (opener && typeof opener.focus === 'function') opener.focus();
    };
  }, [type]);

  if (!type) return null;

  const content = {
    'size-guide': {
      title: 'Standard Size Guide',
      text: (
        <div>
          <p style={{ marginBottom: 12, color: 'var(--gold)' }}>* Note: Standard fit. Exact measurements may vary slightly depending on the factory and item type (T-shirts/Trousers). Check specific product pages for item-specific charts.</p>
          <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10, fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--gold)' }}>
                <th style={{ padding: 8, textAlign: 'left' }}>Size</th>
                <th style={{ padding: 8, textAlign: 'left' }}>Chest (cm)</th>
                <th style={{ padding: 8, textAlign: 'left' }}>Waist (cm)</th>
              </tr>
            </thead>
            <tbody>
              <tr style={{ borderBottom: '1px solid var(--border)' }}><td style={{ padding: 8 }}>M</td><td style={{ padding: 8 }}>96 - 100</td><td style={{ padding: 8 }}>84 - 88</td></tr>
              <tr style={{ borderBottom: '1px solid var(--border)' }}><td style={{ padding: 8 }}>L</td><td style={{ padding: 8 }}>104 - 108</td><td style={{ padding: 8 }}>92 - 96</td></tr>
              <tr style={{ borderBottom: '1px solid var(--border)' }}><td style={{ padding: 8 }}>XL</td><td style={{ padding: 8 }}>112 - 116</td><td style={{ padding: 8 }}>100 - 104</td></tr>
              <tr style={{ borderBottom: '1px solid var(--border)' }}><td style={{ padding: 8 }}>XXL</td><td style={{ padding: 8 }}>120 - 124</td><td style={{ padding: 8 }}>108 - 112</td></tr>
            </tbody>
          </table>
        </div>
      )
    },
    'shipping-returns': {
      title: 'Shipping & Returns Policy',
      text: (
        <div style={{ fontSize: 13, lineHeight: 1.6, display: 'grid', gap: 12 }}>
          <p><strong>Standard Shipping:</strong> Delivery within 4-8 business days across Egypt.</p>
          <p><strong>Return Policy:</strong> You can request an exchange or return within 14 days of receiving your order, provided the items are in their original condition, unworn, in their original package, and with all tags attached.</p>
          <p><strong>Inspection:</strong> You have the right to inspect the quality of the fabrics upon delivery before paying the courier.</p>
        </div>
      )
    },
    'privacy': {
      title: 'Privacy Policy',
      text: (
        <div style={{ fontSize: 13, lineHeight: 1.6, display: 'grid', gap: 12 }}>
          <p>We use the information you provide, such as your name, phone number, email address, and delivery address, to process orders and provide customer support.</p>
          <p>To deliver your order, the details needed for shipment may be shared with the courier or delivery provider. We limit this sharing to what is needed to complete delivery.</p>
        </div>
      )
    }
  }[type];

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.8)', zIndex: 3000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overscrollBehavior: 'contain' }}>
      {/* A scoped blur handler keeps focus in the dialog without reintroducing
          the document-level focus listeners the floating-action decision removed. */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="info-modal-title"
        onBlur={(event) => redirectOutsideFocus(
          { target: event.relatedTarget || event.target },
          dialogRef.current,
        )}
        onClick={(event) => event.stopPropagation()}
        style={{ background: 'var(--bg2)', border: '1px solid var(--border)', borderRadius: 8, width: 460, maxWidth: '100%', padding: 24, position: 'relative' }}
      >
        <button ref={closeRef} type="button" onClick={onClose} aria-label="Close dialog" style={{ position: 'absolute', top: 16, right: 16, background: 'none', border: 'none', color: 'var(--text3)', cursor: 'pointer' }}><X size={18} aria-hidden="true" /></button>
        <h3 id="info-modal-title" style={{ fontFamily: 'var(--font-display)', color: 'var(--gold)', fontSize: 18, marginBottom: 16, letterSpacing: 1 }}>{content?.title}</h3>
        <div style={{ color: 'var(--text2)' }}>{content?.text}</div>
      </div>
    </div>
  );
}

/* ================= FOOTER COMPONENT ================= */
const FOOTER_CARE_LINKS = [
  ['Shipping & Returns', 'shipping-returns', Truck],
  ['Privacy Policy', 'privacy', FileText],
];

function Footer({ setModal }) {
  const { setPage } = useStore();

  const [clickCount, setClickCount] = useState(0);
  const timerRef = useRef(null);

  const handleFooterLogoClick = () => {
    if (timerRef.current) clearTimeout(timerRef.current);

    const newCount = clickCount + 1;
    setClickCount(newCount);

    if (newCount === 5) {
      setPage('admin');
      setClickCount(0);
      return;
    }

    timerRef.current = setTimeout(() => {
      setClickCount(0);
    }, 1500);
  };

  return (
    <footer className="site-footer">
      <div className="footer-shell">
        <div className="footer-grid">

          <div className="footer-brand">
            <button
              type="button"
              className="footer-wordmark"
              aria-label="ZASHM"
              onClick={handleFooterLogoClick}
            >
              {'ZASHM'.split('').map((letter, index) => (
                <span
                  key={`${letter}-${index}`}
                  className="footer-wordmark-letter"
                  data-letter={letter}
                  style={{ '--letter-i': index, '--letter-index': index }}
                >
                  {letter}
                  <span className="footer-wordmark-letter-stars" aria-hidden="true">
                    <span className="footer-wordmark-letter-star footer-wordmark-letter-star--a" />
                    <span className="footer-wordmark-letter-star footer-wordmark-letter-star--b" />
                    <span className="footer-wordmark-letter-star footer-wordmark-letter-star--c" />
                  </span>
                </span>
              ))}
              <span className="footer-wordmark-sparkle footer-wordmark-sparkle--one" aria-hidden="true" />
              <span className="footer-wordmark-sparkle footer-wordmark-sparkle--two" aria-hidden="true" />
              <span className="footer-wordmark-sparkle footer-wordmark-sparkle--three" aria-hidden="true" />
              <span className="footer-wordmark-sparkle footer-wordmark-sparkle--four" aria-hidden="true" />
              <span className="footer-wordmark-sparkle footer-wordmark-sparkle--five" aria-hidden="true" />
            </button>
            <p className="footer-blurb">
              <Gem size={14} aria-hidden="true" />
              <span>{'Luxury fashion crafted with elegance and precision for the modern gentleman.'}</span>
            </p>
            <div className="footer-social">
              <a href="https://www.instagram.com/zashm_brand?obrf=MWh1NHhqMWQ4MTRycg%3D%3D&utm_source=qr" target="_blank" rel="noreferrer" aria-label="ZASHM on Instagram"><Instagram size={18} aria-hidden="true" /></a>
              <a href="https://facebook.com/zashm" target="_blank" rel="noreferrer" aria-label="ZASHM on Facebook"><Facebook size={18} aria-hidden="true" /></a>
            </div>
          </div>

          <div className="footer-col footer-col--care">
            <h2 className="footer-col-title">{'Customer Care'}</h2>
            <button type="button" className="footer-link footer-track" onClick={() => setPage('track')}>
              <Search size={13} aria-hidden="true" />
              {'Track Your Order'}
            </button>
            {FOOTER_CARE_LINKS.map(([label, id, Icon]) => (
              <button key={label} type="button" className="footer-link" onClick={() => setModal(id)}>
                <Icon size={13} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>

          <div className="footer-col footer-contact-col">
            <h2 className="footer-col-title">{'Contact'}</h2>
            <div className="footer-contact">
              <a className="footer-contact-row" href="tel:+201013380313">
                <Phone size={14} aria-hidden="true" />
                <span dir="ltr">01013380313</span>
              </a>
              <a className="footer-contact-row" href="mailto:zashmbrand@gmail.com">
                <Mail size={14} aria-hidden="true" />
                <span>zashmbrand@gmail.com</span>
              </a>
            </div>
          </div>

        </div>
      </div>
    </footer>
  );
}
