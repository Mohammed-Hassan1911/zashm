// Google Analytics 4 loader. Analytics is disabled entirely unless
// VITE_GA_ID is provided at build time (e.g. G-XXXXXXXXXX).
//
// The gtag bootstrap lives in this same-origin bundle (not an inline <script>)
// so it satisfies the site's strict `script-src 'self'` CSP; only the external
// gtag.js file is added to the page and its host is whitelisted in vercel.json.

const GA_ID = import.meta.env.VITE_GA_ID || import.meta.env.REACT_APP_GA_ID;

// Private routes and order-tracking deep links must never leave the browser;
// `tk` is a full-access HMAC credential, not an analytics dimension. An
// allow-list is used for query data so an arbitrary URL cannot turn a page_view
// into a vehicle for customer PII (email, phone, address, and so on).
const PRIVATE_PATHS = ['/admin', '/cart', '/checkout', '/wishlist', '/track'];
const SAFE_QUERY_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];
const SAFE_QUERY_VALUE = /^[A-Za-z0-9._~ -]{1,100}$/;

/** Returns a safe path for analytics, or null when the view must be dropped. */
export function sanitizeAnalyticsPath(path, origin) {
  if (typeof path !== 'string' || !path.startsWith('/')) return null;
  try {
    const base = origin || 'https://zashm.invalid';
    const url = new URL(path, base);
    if (url.origin !== new URL(base).origin) return null;
    const cleanPath = url.pathname.replace(/\/+$/, '') || '/';
    if (PRIVATE_PATHS.some((p) => cleanPath === p || cleanPath.startsWith(`${p}/`))) return null;

    const cleanParams = new URLSearchParams();
    for (const key of SAFE_QUERY_KEYS) {
      const value = url.searchParams.get(key);
      if (value && SAFE_QUERY_VALUE.test(value)) cleanParams.set(key, value);
    }
    const query = cleanParams.toString();
    return `${cleanPath}${query ? `?${query}` : ''}`;
  } catch {
    return null;
  }
}

export function initGA() {
  if (!GA_ID || typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__zashmGaInit) return;
  window.__zashmGaInit = true;

  window.dataLayer = window.dataLayer || [];
  window.gtag = function gtag() { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  // Never let gtag send its own page_view with the raw URL: on a /track deep
  // link that URL carries `tk`, a full-access order token. App.js sends an
  // explicit, sanitized view instead.
  window.gtag('config', GA_ID, { send_page_view: false });

  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_ID)}`;
  document.head.appendChild(script);
}

// Sends a virtual page_view for the state-based router. Every payload is
// sanitized first so no token, PII or private route reaches a third party.
export function trackPageView(path, title) {
  if (!GA_ID || typeof window === 'undefined' || typeof window.gtag !== 'function') return;
  const safePath = sanitizeAnalyticsPath(path, window.location.origin);
  if (!safePath) return;
  window.gtag('event', 'page_view', {
    page_path: safePath,
    page_title: title,
    page_location: window.location.origin + safePath,
  });
}
