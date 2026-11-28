// The checkout confirmation carries a server-provided tracking URL. It is
// trusted data, but a corrupted or altered value must never navigate the
// customer off-site: only same-origin URLs are handed to location.assign.

export function safeSameOriginPath(value, origin, fallback = '/track') {
  if (typeof value !== 'string' || !value) return fallback;
  try {
    const base = new URL(origin);
    const resolved = new URL(value, base);
    if (resolved.origin !== base.origin) return fallback;
    if (!resolved.pathname.startsWith('/') || resolved.pathname.startsWith('//')) return fallback;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}
