// Vercel Routing Middleware (root `middleware.ts` convention).
//
// 1. Answers a real HTTP 404 for `/product/<id>` URLs whose product does not
//    exist in `products_public`, for shoppers and crawlers alike. See
//    src/lib/product-exists.cjs for the cache and fail-open behaviour.
// 2. Overrides the static Content-Security-Policy with the Supabase origin
//    configured for THIS deployment, so Preview can never allow Production.
import {
  buildNotFoundResponse,
  createProductExistenceCache,
  isProductId,
  productIdFromPath,
} from './src/lib/product-exists.cjs';
import { contentSecurityPolicy } from './src/lib/csp.cjs';

// Vercel reuses a Node function instance, so this cache survives across
// requests exactly like the Worker's per-isolate cache.
const productExistence = createProductExistenceCache();
const PRODUCT_EXISTS_TIMEOUT_MS = 2500;

// `next()` from `@vercel/functions` is the documented continuation response;
// building its wire format here keeps a transitive dependency out of the app.
// Its `headers` argument becomes response headers, exactly like
// `next({ headers: { 'Content-Security-Policy': csp } })`.
function continueRequest(csp: string | null) {
  const headers = new Headers();
  if (csp) headers.set('Content-Security-Policy', csp);
  headers.set('x-middleware-next', '1');
  return new Response(null, { headers });
}

export const config = {
  matcher: ['/product/:path*', '/((?!api|_next/static|favicon.ico|assets/|fonts/|media/).*)'],
  // Routing Middleware defaults to the deprecated edge runtime; the Node.js
  // runtime is recommended and matches the `process.env`/fetch usage here.
  runtime: 'nodejs',
};

export default async function middleware(request: Request) {
  const id = productIdFromPath(new URL(request.url).pathname);
  if (id !== null) {
    if (!isProductId(id)) return buildNotFoundResponse(request);
    const exists = await productExistence.check(id, { timeoutMs: PRODUCT_EXISTS_TIMEOUT_MS });
    if (exists === false) return buildNotFoundResponse(request);
  }
  // Returning `undefined` drops the response body in the Node.js runtime, so
  // every pass-through must return the explicit continuation response.
  return continueRequest(contentSecurityPolicy());
}
