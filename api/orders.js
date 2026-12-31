'use strict';

const {
  isGameConfigRow,
  parseGameConfigRow,
  parsePoolDescription,
  gameCouponAppliesToProduct,
  GAME_CONFIG_CODE,
  GAME_CODE_USE_LIMIT,
} = require('./_game-pool');
const {
  json,
  safeLogError,
  applyCors,
  handleOptions,
  enforceMutationOrigin,
  readBody,
  clientIp,
  rateLimitShared,
  rateLimitSharedStrict,
  tooMany,
  supabaseAdmin,
  validateOrderPayload,
  getShippingCost,
  generateOrderId,
  parseOrderRow,
  sendTelegramNotification,
  buildOrderTelegramMessage,
  buildOrderTelegramActions,
  sendPendingOrderAlert,
  trackingUrlFor,
  verifyTrackToken,
  whatsAppDeepLink,
  EGYPT_PHONE_RE,
  cairoDateString,
  couponIsRedeemable,
  computeCouponDiscount,
  computeBundlePricing,
  bundleIsRedeemable,
} = require('./_lib');

const ORDER_ID_RE = /^ZSH-[A-Za-z0-9]{1,20}-[A-Za-z0-9]{1,8}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// supabase-js retries a failed request with a 1s/2s/4s backoff, so an
// unreachable database keeps the shopper on "Placing order…" for ~7 seconds
// before the outage path can answer. Every checkout database step therefore
// runs under one short deadline: a query that cannot answer in time is treated
// exactly like an unreachable database (honest 202 + owner alert), never as a
// broken storefront the customer has to recover from.
const ORDER_DB_TIMEOUT_MS = 3500;

function orderDbSignal() {
  // Node 18+ has AbortSignal.timeout; the guard keeps an older runtime on the
  // previous behaviour instead of throwing on an undefined helper.
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(ORDER_DB_TIMEOUT_MS);
  }
  return undefined;
}

/** 302 used by the WhatsApp hand-off. Never cached: the target is signed and
 * the order status can change between taps. */
function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader('Location', String(location));
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

function localOrderDate() {
  return cairoDateString();
}

/** The bundles table is an optional additive feature. Only the known
 * "table/relation not present yet" error may fall back to no offer — any other
 * read failure must fail the order rather than silently charge a higher total
 * while the storefront is showing a bundle saving. */
function isMissingBundlesTable(err) {
  if (!err) return false;
  const code = String(err.code || '');
  if (code === '42P01' || code === 'PGRST205') return true;
  const message = `${err.message || ''} ${err.details || ''}`.toLowerCase();
  if (!message.includes('bundle')) return false;
  return message.includes('does not exist')
    || message.includes('could not find the table')
    || message.includes('schema cache');
}

function clampClientDate(value) {
  // order.date only affects display/analytics grouping; accept the browser's local
  // date (preserves current behaviour) but reject anything far from server time.
  const candidate = typeof value === 'string' && DATE_RE.test(value) ? value : null;
  if (!candidate) return localOrderDate();
  const diff = Math.abs(new Date(candidate + 'T00:00:00Z') - new Date(localOrderDate() + 'T00:00:00Z'));
  if (diff > 2 * 24 * 60 * 60 * 1000) return localOrderDate();
  return candidate;
}

// ─── POST /api/orders — place order (all money/stock logic server-side) ─────

async function placeOrder(req, res) {
  // Guest checkout has no session cookie, so the Origin allow-list is its CSRF
  // boundary. readBody() additionally refuses non-JSON content types.
  if (!enforceMutationOrigin(req, res)) return;

  const ip = clientIp(req);
  // 30/hour/IP: Egypt's mobile carriers use CGNAT, so many real customers can
  // share one public IP during a campaign. The previous 10/hour limit could
  // block genuine buyers; the per-order idempotency key still prevents
  // accidental duplicates, and stock/money remain server-authoritative.
  // Checkout is a protected mutation: when neither shared provider is up the
  // strict limiter fails closed instead of trusting one warm instance.
  const check = await rateLimitSharedStrict(`placeorder:${ip}`, 30, 60 * 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  let body;
  try {
    body = await readBody(req, 64 * 1024);
  } catch (e) {
    return json(res, e.status || 400, { success: false, error: e.message });
  }

  const validated = validateOrderPayload(body);
  if (!validated.ok) {
    return json(res, 422, { success: false, error: 'Invalid order data', errors: validated.errors });
  }

  const rawKey = body && body.idempotencyKey;
  const idempotencyKey = typeof rawKey === 'string' && rawKey.trim() !== '' ? rawKey.trim() : null;
  if (idempotencyKey === null || !/^[A-Za-z0-9._-]{8,64}$/.test(idempotencyKey)) {
    return json(res, 422, { success: false, error: 'Invalid order data', errors: ['Your checkout session expired. Please refresh the page and try again.'] });
  }

  const { items, customer } = validated;

  // The order id is minted BEFORE any database call so that every path — stored
  // or not — has the same real `ZSH-…` reference. The owner alert and the
  // customer's confirmation therefore always point at one id.
  const orderId = generateOrderId();
  const orderDate = clampClientDate(body.customer && body.customer.date);
  const createdAt = new Date().toISOString();

  // ─── Client display data (outage only) ─────────────────────────────────────
  // When the database cannot be read the owner still needs a useful alert, so
  // the values the shopper saw are kept here. They are display-only: a stored
  // order is always priced from the database, and `pricingAuthoritative` tracks
  // whether the figures below were replaced by server values.
  const clientItemByKey = new Map();
  for (const raw of (body && Array.isArray(body.items) ? body.items : [])) {
    const id = Number(raw && raw.productId);
    if (!Number.isFinite(id)) continue;
    const key = `${id}::${String((raw && raw.size) || '')}::${String((raw && raw.color) || '')}`;
    const name = String((raw && raw.name) || '')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim()
      .slice(0, 70);
    const unit = Number(raw && raw.unitPrice);
    clientItemByKey.set(key, {
      name,
      unitPrice: Number.isFinite(unit) && unit >= 0 ? unit : null,
    });
  }
  const clientAmount = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const clientSource = (body && body.client) || {};
  const clientTotals = {
    subtotal: clientAmount(clientSource.subtotal),
    discount: clientAmount(clientSource.discount),
    total: clientAmount(clientSource.total),
  };
  const clientCouponCode = body.couponCode ? String(body.couponCode).trim().toUpperCase() : '';

  // Upgraded as the request progresses: server line prices after the product
  // read, server totals after the coupon/shipping step. Until then the outage
  // alert labels the amounts as coming from the customer's screen.
  let pricingAuthoritative = false;
  let serverLineByKey = new Map();
  let serverPricing = { subtotal: 0, discount: 0, total: 0, couponCode: '' };

  let orderStored = false;
  // True once the customer has an HTTP response. Prevents a second write if a
  // later step throws after the confirmation was already sent.
  let responded = false;
  let sb;

  /** Build the order as the customer saw it, for the pending alert. */
  const pendingOrder = () => {
    const displayItems = items.map((item) => {
      const key = `${item.productId}::${item.size || ''}::${item.color || ''}`;
      const fromClient = clientItemByKey.get(key) || {};
      const fromServer = serverLineByKey.get(key);
      const unitPrice = fromServer
        ? fromServer.unitPrice
        : (fromClient.unitPrice ?? 0);
      return {
        productId: item.productId,
        name: (fromServer && fromServer.name) || fromClient.name || `منتج #${item.productId}`,
        category: (fromServer && fromServer.category) || '',
        size: item.size,
        color: item.color,
        qty: item.qty,
        unitPrice,
        price: unitPrice * item.qty,
      };
    });
    const clientSubtotal = clientTotals.subtotal
      ?? displayItems.reduce((sum, line) => sum + line.price, 0);
    const subtotal = pricingAuthoritative ? serverPricing.subtotal : clientSubtotal;
    const discount = pricingAuthoritative
      ? serverPricing.discount
      : (clientTotals.discount ?? 0);
    // Shipping needs no database read, so it is always the real server figure.
    const shippingCost = getShippingCost(customer.city, subtotal);
    const total = pricingAuthoritative
      ? serverPricing.total
      : (clientTotals.total ?? Math.max(0, subtotal + shippingCost - discount));
    return {
      id: orderId,
      subtotal,
      discount,
      total,
      discountCode: pricingAuthoritative ? serverPricing.couponCode : (clientCouponCode || null),
      status: 'Pending',
      date: orderDate,
      customer: customer.name,
      phone: customer.phone,
      phoneAlt: customer.phoneAlt || '',
      email: customer.email || '',
      address: customer.address,
      city: customer.city,
      notes: customer.notes || '',
      items: displayItems,
      timestamps: { created: createdAt },
      tracking_url: '',
      shippingCost,
    };
  };

  /** Database/infrastructure failure: the order was NOT stored. Answer 202
   * Accepted with an honest "we will confirm shortly" message, keep the
   * client's idempotency key so a retry cannot create a duplicate, and alert
   * the owner. Owner decision 2026-11-22 supersedes the optimistic 200
   * confirmation of 2026-11-10. Business refusals (stock, coupon, inactive
   * product) never reach here. */
  const acceptPending = async (reason) => {
    if (responded) return;
    const order = pendingOrder();
    // Answer first. Nothing after this line can change what the customer sees.
    responded = true;
    json(res, 202, {
      success: true,
      pending: true,
      order,
      message: 'We received your order and will confirm it shortly.',
      messageAr: 'استلمنا طلبك وسنتأكد منه قريبًا.',
    });
    try {
      await sendPendingOrderAlert({
        order,
        reason,
        amountsFromClient: !pricingAuthoritative,
      });
    } catch (e) {
      // The customer already has an honest answer; never let the alert throw.
      safeLogError('Order pending alert failed', e);
    }
  };

  try {
    sb = supabaseAdmin();
    // 1. Load authoritative product data (prices, stock) from the database.
    const ids = [...new Set(items.map((i) => i.productId))];
    const { data: products, error: prodErr } = await sb
      .from('products')
      .select('*')
      .in('id', ids)
      .abortSignal(orderDbSignal());
    if (prodErr) {
      safeLogError('Order product lookup failed', prodErr);
      await acceptPending('product_lookup');
      return;
    }
    const productMap = new Map((products || []).map((p) => [Number(p.id), p]));

    // 2. Aggregate demand BEFORE the availability check. A cart that splits the
    //    same product/variant across several lines must not collectively exceed
    //    what is in stock. Variant products are compared per variant; products
    //    WITHOUT variants all share one global stock value, so their lines are
    //    summed per product. The RPC mirrors this exactly.
    const demandByVariant = new Map();
    const demandByProduct = new Map();
    for (const item of items) {
      const requestedQty = Number(item.qty);
      demandByProduct.set(
        item.productId,
        (demandByProduct.get(item.productId) || 0) + requestedQty
      );
      const key = `${item.productId}::${item.size}-${item.color}`;
      demandByVariant.set(key, (demandByVariant.get(key) || 0) + requestedQty);
    }

    // 2b. Rebuild line items from DB prices + validate stock availability.
    const orderItems = [];
    const stockErrors = [];
    // Structured issues so the client can highlight and repair the exact line.
    const stockIssues = [];

    // The single way to refuse one cart line. The message is deduplicated (the
    // same variation can sit on several lines) and every issue carries its
    // size/color, so the storefront marks that line and nothing else. A
    // product-wide refusal (nothing in this product can be ordered) sets
    // productWide so the client marks every line of that product.
    const rejectLine = (message, item, options = {}) => {
      const { available = 0, missing = false, requested = null, productWide = false } = options;
      if (!stockErrors.includes(message)) stockErrors.push(message);
      const size = item.size || '';
      const color = item.color || '';
      const qty = requested === null ? Number(item.qty || 0) : requested;
      const existing = stockIssues.find(
        (si) => si.productId === item.productId && si.size === size && si.color === color
      );
      if (existing) {
        existing.requested = Math.max(existing.requested, qty);
        existing.available = Math.min(existing.available, available);
        existing.missing = existing.missing || missing;
        existing.productWide = existing.productWide || productWide;
      } else {
        stockIssues.push({ productId: item.productId, size, color, requested: qty, available, missing, productWide });
      }
    };
    const variation = (item) => {
      const size = item.size || '';
      const color = item.color || '';
      return size || color ? ` (${size} - ${color})` : '';
    };

    for (const item of items) {
      const p = productMap.get(item.productId);
      // SEC-11: a product the admin deactivated must never be sellable, even if
      // it is still in a shopper's saved cart. Treat it exactly like a product
      // that disappeared so the client removes it.
      if (!p || p.active !== true) {
        rejectLine('A product in your cart is no longer available.', item, { missing: true });
        continue;
      }
      const rawSale = p.salePrice;
      const rawPrice = p.price;
      // Same rule as the storefront (src/lib/pricing.js): a sale price only
      // counts when 0 < salePrice < price. 0 / null / invalid / >= price all
      // mean "no discount" — never a free or overpriced order.
      const priceNum = Number(rawPrice);
      const saleNum = Number(rawSale);
      const hasSale = rawSale !== null && rawSale !== undefined && rawSale !== ''
        && Number.isFinite(saleNum) && saleNum > 0
        && Number.isFinite(priceNum) && saleNum < priceNum;
      const unitPrice = hasSale ? saleNum : priceNum;
      if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
        rejectLine('A product in your cart has an invalid price.', item, { missing: true });
        continue;
      }
      const variantKey = `${item.size}-${item.color}`;
      let stockAmount = 0;
      const pv = p.variantStock;
      const hasVariantStock = !!(pv && typeof pv === 'object' && !Array.isArray(pv) && Object.keys(pv).length > 0);
      // Products that declare sizes/colors but have no variantStock are not
      // sellable: there is no per-variant pool and we must not fall back to a
      // global counter that would let any size/color be ordered.
      const hasSizesOrColors = (Array.isArray(p.sizes) && p.sizes.length > 0)
        || (Array.isArray(p.colors) && p.colors.length > 0);
      const declaredSizes = Array.isArray(p.sizes) ? p.sizes : [];
      const declaredColors = Array.isArray(p.colors) ? p.colors : [];
      if (hasSizesOrColors && !hasVariantStock) {
        // The mirror image of the case below: options are declared but the variant
        // matrix is empty, so no size/colour can be matched and the global counter
        // must not sell them. One sentence for both shapes of broken options.
        rejectLine('This product is not available to order right now — its size and color options are not set up.', item, { productWide: true });
        continue;
      }
      // REVISION 10 (owner decision 3ب): the mirror image. A variant pool with no
      // declared size list or no declared colour list is an invalid configuration
      // — nothing can be matched against it, so it is refused instead of sold by
      // raw key lookup. Same rule in the storefront (src/lib/pricing.js) and in
      // atomic_place_order(). A production inventory (2026-11-04) found no product
      // in this shape; migration 0c in supabase/reject_undefined_variants.sql is
      // the pre-flight check that keeps that promise.
      if (hasVariantStock && (declaredSizes.length === 0 || declaredColors.length === 0)) {
        rejectLine('This product is not available to order right now — its size and color options are not set up.', item, { productWide: true });
        continue;
      }
      if (hasVariantStock) {
        // A leftover variantStock key is not permission to sell: the variation
        // must also be declared in sizes/colors. When the admin removes a colour,
        // its stock rows are left untouched (owner decision 2ج) but the variation
        // itself becomes unorderable — here and inside atomic_place_order.
        const sizeNotDeclared = !declaredSizes.includes(item.size);
        const colorNotDeclared = !declaredColors.includes(item.color);
        if (sizeNotDeclared || colorNotDeclared) {
          rejectLine(`This piece is no longer available in the selected size or color${variation(item)}.`, item);
          continue;
        }
        // Variant products: an undefined key means zero available.
        const rawVariant = pv[variantKey];
        stockAmount = Number.isFinite(Number(rawVariant)) ? Number(rawVariant) : 0;
        if (stockAmount < 0) stockAmount = 0;
        // Reject unknown variant keys explicitly (defense in depth).
        if (!Object.prototype.hasOwnProperty.call(pv, variantKey)) {
          rejectLine(`A product in your cart is not available in the selected variation${variation(item)}.`, item);
          continue;
        }
      } else if (p.stock !== undefined && p.stock !== null) {
        const parsed = Number(p.stock);
        stockAmount = Number.isFinite(parsed) ? parsed : 0;
        if (stockAmount < 0) stockAmount = 0;
      }
      const available = stockAmount; // already >= 0 and finite
      // Variant products compare the aggregate for this exact variant; products
      // without variants compare the aggregate for the whole product, because
      // size/color do not select a separate stock pool there.
      const requested = hasVariantStock
        ? (demandByVariant.get(`${item.productId}::${variantKey}`) ?? item.qty)
        : (demandByProduct.get(item.productId) ?? item.qty);
      if (requested > available) {
        const variationSuffix = hasVariantStock ? ` (${item.size} - ${item.color})` : '';
        const msg = available === 0
          ? `Sorry, this piece is out of stock${hasVariantStock ? ' for this variation' : ''}${variationSuffix}.`
          : `Only ${available} piece${available === 1 ? '' : 's'} remaining in stock${hasVariantStock ? ' for this variation' : ''}${variationSuffix}.`;
        rejectLine(msg, item, { available, requested });
        continue;
      }
      orderItems.push({
        productId: p.id,
        name: p.name || 'Unknown Product',
        category: (p.category || '').trim() || 'General',
        size: item.size,
        color: item.color,
        qty: item.qty,
        unitPrice,
        price: unitPrice * item.qty,
        image: (Array.isArray(p.images) && p.images[0]) || p.image || '',
      });
    }
    if (stockErrors.length || orderItems.length !== items.length) {
      return json(res, 422, {
        success: false,
        error: 'Some items could not be ordered',
        errors: stockErrors.length ? stockErrors : ['Some items could not be ordered.'],
        stockIssues,
      });
    }

    // 3. Server-side totals: DB prices + quantities + coupon + shipping.
    const preBundleSubtotal = orderItems.reduce((s, i) => s + Number(i.price || 0), 0);

    // Automatic bundle offers (server-authoritative). Savings are folded into
    // line totals, not into `discount`: the deployed atomic_place_order() RPC
    // revalidates `discount` from the locked coupon row, so coupon and bundle
    // savings must stay in separate places. Subtotal becomes the bundle-adjusted
    // amount and the coupon is computed from that same amount on both sides.
    let bundleApplications = [];
    const bundleLookupFailed = () => {
      const msg = 'Could not verify current offers. Please try again.';
      return json(res, 503, { success: false, error: msg, errors: [msg] });
    };
    try {
      const todayBundle = cairoDateString();
      const { data: bundleRows, error: bundleErr } = await sb
        .from('bundles')
        .select('id,name,items,bundlePrice,active,startDate,endDate')
        .eq('active', true)
        .abortSignal(orderDbSignal());
      // The table is optional before migration; that exact case is the only
      // lookup failure allowed to continue at full price.
      if (bundleErr && !isMissingBundlesTable(bundleErr)) {
        safeLogError('Order bundle lookup failed', bundleErr);
        return bundleLookupFailed();
      }
      const rows = !bundleErr && Array.isArray(bundleRows) ? bundleRows : [];
      if (rows.length) {
        const redeemable = rows.filter((b) => bundleIsRedeemable(b, todayBundle));
        if (redeemable.length) {
          const priced = computeBundlePricing(
            orderItems.map((line) => ({ productId: line.productId, qty: line.qty, unitPrice: line.unitPrice })),
            redeemable
          );
          bundleApplications = Array.isArray(priced.applications) ? priced.applications : [];
          const bundleNamesById = new Map(bundleApplications.map((a) => [a.bundleId, a.name]));
          if (priced.lineAdjustments instanceof Map) {
            for (let i = 0; i < orderItems.length; i += 1) {
              const adj = priced.lineAdjustments.get(i);
              if (adj && Number.isFinite(adj.lineTotal)) {
                orderItems[i] = {
                  ...orderItems[i],
                  price: adj.lineTotal,
                  unitPrice: adj.unitPrice,
                  bundleIds: Array.isArray(adj.bundleIds) ? adj.bundleIds : [],
                  // Persist the benefit on the line: `discount` stays coupon-only
                  // for the atomic RPC, so notifications, receipts and the admin
                  // trace derive the bundle saving from the stored order itself.
                  bundleDiscount: Number.isFinite(Number(adj.bundleDiscount)) ? Number(adj.bundleDiscount) : 0,
                  bundleNames: [...new Set((Array.isArray(adj.bundleIds) ? adj.bundleIds : [])
                    .map((id) => bundleNamesById.get(id))
                    .filter(Boolean))],
                };
              }
            }
          }
        }
      }
    } catch (bundleErr) {
      if (isMissingBundlesTable(bundleErr)) {
        // Optional feature not deployed yet: keep the prior checkout contract.
      } else {
        safeLogError('Order bundle lookup failed', bundleErr);
        return bundleLookupFailed();
      }
    }

    const subtotal = orderItems.reduce((s, i) => s + Number(i.price || 0), 0);
    const bundleDiscount = Math.max(0, Math.round((preBundleSubtotal - subtotal) * 100) / 100);
    serverLineByKey = new Map(orderItems.map((line) => [
      `${line.productId}::${line.size || ''}::${line.color || ''}`,
      line,
    ]));

    let couponRow = null;
    let couponDiscount = 0;
    const couponCode = clientCouponCode;
    if (couponCode) {
      const today = cairoDateString();
      const { data: c, error: couponErr } = await sb
        .from('coupons')
        .select('id, code, type, value, discountValue, minOrderAmount, maxDiscount, active, startDate, endDate, usageLimit, usageCount, description')
        .eq('code', couponCode)
        .abortSignal(orderDbSignal())
        .maybeSingle();
      if (couponErr) {
        console.error('Order coupon lookup failed:', couponErr.code || 'unknown');
        await acceptPending('coupon_lookup');
        return;
      }
      // The customer asked for a discount, so never silently charge full price.
      // If the code stopped being usable between validation and checkout, the
      // whole order is rejected and the bag asks them to remove it.
      if (!couponIsRedeemable(c, today)) {
        const msg = 'This discount code is no longer available. Please remove it and try again.';
        return json(res, 422, { success: false, error: msg, errors: [msg] });
      }
      // Legacy shared game codes may still carry a huge usageLimit. Normalize
      // the row to one use before the atomic order RPC locks it, so two
      // simultaneous checkouts can never redeem the same game code twice.
      if (parsePoolDescription(c.description) && Number(c.usageLimit) !== GAME_CODE_USE_LIMIT) {
        const { data: normalized, error: normErr } = await sb
          .from('coupons')
          .update({ usageLimit: GAME_CODE_USE_LIMIT })
          .eq('id', c.id)
          .eq('usageCount', 0)
          .abortSignal(orderDbSignal())
          .select('code');
        if (normErr) {
          console.error('Order game coupon normalize failed:', normErr.code || 'unknown');
          await acceptPending('coupon_lookup');
          return;
        }
        if (!Array.isArray(normalized) || normalized.length === 0) {
          const msg = 'This discount code is no longer available. Please remove it and try again.';
          return json(res, 422, { success: false, error: msg, errors: [msg] });
        }
        c.usageLimit = GAME_CODE_USE_LIMIT;
      }
      // Game discount scope is enforced server-side: the owner can pause the
      // whole game or limit it to selected products/categories at any time.
      if (typeof c.description === 'string' && c.description.startsWith('ZASHM_GAME:')) {
        const { data: cfgRows, error: cfgErr } = await sb
          .from('coupons')
          .select('code,description,active')
          .eq('code', GAME_CONFIG_CODE)
          .abortSignal(orderDbSignal())
          .limit(1);
        if (cfgErr) {
          console.error('Order game config lookup failed:', cfgErr.code || 'unknown');
          await acceptPending('game_config_lookup');
          return;
        }
        const cfgRow = Array.isArray(cfgRows) ? cfgRows.find(isGameConfigRow) || cfgRows[0] || null : cfgRows || null;
        const config = parseGameConfigRow(cfgRow);
        const applies = config.enabled !== false && orderItems.some((it) => {
          const prod = productMap.get(it.productId);
          const category = prod && prod.category ? prod.category : it.category;
          return gameCouponAppliesToProduct(config, { id: it.productId, category }, category);
        });
        if (!applies) {
          const msg = 'This discount code is no longer available for these items. Please remove it and try again.';
          return json(res, 422, { success: false, error: msg, errors: [msg] });
        }
      }
      const priced = computeCouponDiscount(c, subtotal);
      if (!priced.ok) {
        const msg = 'This discount code is not valid for this order. Please remove it and try again.';
        return json(res, 422, { success: false, error: msg, errors: [msg], reason: priced.reason });
      }
      couponRow = c;
      couponDiscount = priced.discount;
    }

    // Only the coupon discount goes in `discount`; the bundle is already in the
    // reduced subtotal/line prices. This preserves the existing RPC contract.
    const discount = Math.max(0, Math.round(couponDiscount * 100) / 100);
    const shippingCost = getShippingCost(customer.city, subtotal);
    const total = Math.max(0, subtotal + shippingCost - discount);
    // From here on every figure is server-authoritative, so an outage alert can
    // drop the "from the customer's screen" caveat.
    serverPricing = { subtotal, discount, couponDiscount, bundleDiscount, total, couponCode, bundleApplications };
    pricingAuthoritative = true;

    // 4. Create the order row (items/timestamps as jsonb for the atomic RPC).
    const trackingUrl = trackingUrlFor(orderId);
    const timestamps = { created: createdAt };

    const orderRow = {
      id: orderId,
      subtotal,
      discount,
      total,
      discountCode: couponRow ? couponRow.code : null,
      status: 'Pending',
      date: orderDate,
      customer: customer.name,
      phone: customer.phone,
      phoneAlt: customer.phoneAlt || '',
      email: customer.email || '',
      address: customer.address,
      city: customer.city,
      notes: customer.notes || '',
      items: orderItems,
      timestamps,
      tracking_url: trackingUrl,
    };

    // 4b. Atomic place: order INSERT + stock decrement in ONE database
    //     transaction, serialized by product row locks — the stock invariant
    //     is enforced inside PostgreSQL, never in JS.
    //     See supabase/atomic_place_order.sql (apply steps 1-5 there first).
    const { data: rpcData, error: rpcErr } = await sb.rpc('atomic_place_order', {
      p_order: orderRow,
      p_idempotency_key: idempotencyKey,
    });
    if (rpcErr) {
      safeLogError('atomic_place_order failed', rpcErr);
      await acceptPending('save_failed');
      return;
    }
    const r = Array.isArray(rpcData) ? (rpcData[0] || {}) : (rpcData || {});

    if (r.ok !== true) {
      const reason = r.reason || '';
      if (reason === 'unavailable') {
        const available = Number(r.available || 0);
        const variation = `${r.size || ''} - ${r.color || ''}`.trim();
        const msg = available === 0
          ? variation
            ? `Sorry, this piece is out of stock for this variation (${variation}).`
            : 'Sorry, this piece is out of stock.'
          : variation
            ? `Only ${available} piece(s) remaining in stock for this variation (${variation}).`
            : `Only ${available} piece(s) remaining in stock.`;
        return json(res, 422, {
          success: false,
          error: msg,
          errors: [msg],
          stockIssues: [{
            productId: Number(r.productId) || 0,
            size: r.size || '',
            color: r.color || '',
            requested: null,
            available,
            missing: false,
          }],
        });
      }
      if (reason === 'undefined_variant') {
        // The variation survives only in variantStock (its size/colour was
        // removed from the product). available: 0 + missing: false marks that one
        // line only, so the product's other variations stay in the bag.
        const variationText = `${r.size || ''} - ${r.color || ''}`.trim();
        const msg = `This piece is no longer available in the selected size or color${variationText ? ` (${variationText})` : ''}.`;
        return json(res, 422, {
          success: false,
          error: msg,
          errors: [msg],
          stockIssues: [{
            productId: Number(r.productId) || 0,
            size: r.size || '',
            color: r.color || '',
            requested: null,
            available: 0,
            missing: false,
            productWide: false,
          }],
        });
      }
      if (reason === 'invalid_product_config') {
        // The product itself cannot be sold: declared options without a variant
        // pool, or a variant pool without declared options. Every line of it is
        // marked, and the shopper keeps the rest of the bag.
        const cfgMsg = `This product is not available to order right now — its size and color options are not set up.${r.name ? ` (${r.name})` : ''}`;
        return json(res, 422, {
          success: false,
          error: cfgMsg,
          errors: [cfgMsg],
          stockIssues: [{
            productId: Number(r.productId) || 0,
            size: r.size || '',
            color: r.color || '',
            requested: null,
            available: 0,
            missing: false,
            productWide: true,
          }],
        });
      }
      if (reason === 'missing_product') {
        const missingMsg = 'A product in your cart is no longer available.';
        return json(res, 422, {
          success: false,
          error: missingMsg,
          errors: [missingMsg],
          stockIssues: [{
            productId: Number(r.productId) || 0,
            size: '',
            color: '',
            requested: null,
            available: 0,
            missing: true,
          }],
        });
      }
      if (reason === 'inactive_product') {
        const inactiveMsg = 'A product in your cart is no longer available.';
        return json(res, 422, {
          success: false,
          error: inactiveMsg,
          errors: [inactiveMsg],
          stockIssues: [{
            productId: Number(r.productId) || 0,
            size: '',
            color: '',
            requested: null,
            available: 0,
            missing: true,
          }],
        });
      }
      if (reason === 'coupon_changed') {
        const msg = 'The discount conditions changed. Please review your bag and try again.';
        return json(res, 409, { success: false, error: msg, errors: [msg] });
      }
      if (reason === 'idempotency_conflict') {
        return json(res, 409, { success: false, error: 'Could not place the order. Please refresh your bag and try again.' });
      }
      if (reason === 'coupon_unavailable') {
        const msg = 'This discount code is no longer available. Please remove it and try again.';
        return json(res, 422, { success: false, error: msg, errors: [msg] });
      }
      // An unknown reason is a server/database fault, not a business refusal:
      // alert the owner and let the client retry instead of blaming the bag.
      console.error('atomic_place_order returned an unknown reason');
      await acceptPending('save_failed');
      return;
    }

    // 4c. Idempotent retry: this checkout already committed. Return the stored
    //     order as success — Telegram/coupon were already sent on the FIRST
    //     success and are deliberately skipped here.
    if (r.duplicate === true) {
      const { data: existing, error: dupErr } = await sb
        .from('orders')
        .select('*')
        .eq('id', r.orderId || orderId)
        .maybeSingle();
      if (dupErr || !existing) {
        return json(res, 500, { success: false, error: 'Order already exists but could not be loaded.' });
      }
      const dupOrder = parseOrderRow(existing);
      dupOrder.shippingCost = getShippingCost(dupOrder.city, dupOrder.subtotal);
      orderStored = true;
      return json(res, 200, { success: true, duplicate: true, order: dupOrder });
    }

    // 5. Coupon usage counters are incremented atomically INSIDE
    //    atomic_place_order (same transaction as the INSERT/stock decrement), so
    //    there is no separate read-modify-write here to race or lose updates.
    orderStored = true;

    // 6. Telegram notification (server secret; failure never blocks the order).
    //    The text is the customer confirmation message (plain text, so emails
    //    and the order id keep their underscores/hyphens) and the action buttons
    //    are an inline keyboard, so the message body stays clean when copied.
    try {
      const messageOrder = { ...orderRow, items: orderItems, shippingCost, tracking_url: trackingUrl };
      const message = buildOrderTelegramMessage(messageOrder, trackingUrl);
      await sendTelegramNotification(message, {
        parseMode: null,
        replyMarkup: buildOrderTelegramActions(messageOrder, trackingUrl),
      });
    } catch (e) {
      safeLogError('Telegram notification failed', e);
    }

    const order = parseOrderRow({ ...orderRow, items: orderItems, timestamps });
    order.tracking_url = trackingUrl;
    order.shippingCost = shippingCost;

    return json(res, 200, { success: true, order });
  } catch (err) {
    safeLogError('Place order error', err);
    if (!orderStored && !responded) {
      await acceptPending('unexpected');
      return;
    }
    if (responded) return;
    return json(res, 500, { success: false, error: 'Order failed. Please try again.' });
  }
}

// ─── GET /api/orders?track=<id>&tk=<token> — public tracking ────────────────

async function trackOrder(req, res) {
  const ip = clientIp(req);
  const check = await rateLimitShared(`track:${ip}`, 30, 60 * 1000);
  if (!check.allowed) return tooMany(res, check.resetIn);

  const trackId = String((req.query && req.query.track) || '').trim();
  const token = String((req.query && req.query.tk) || '').trim();

  // SEC-16: an order id alone is NOT a credential. The tracking token is an
  // HMAC of the id with SESSION_SECRET and is only shared through the secure
  // link. Without a valid signature (or v1 expiry) we return exactly the same
  // response as an unknown id — before any database query, so ids cannot be
  // probed at all. Legacy links carry no expiry, so their age is checked below
  // against the stored order's date/timestamp once the signature is proven.
  if (!trackId || !ORDER_ID_RE.test(trackId) || !token) {
    return json(res, 200, { found: false });
  }
  const legacyToken = !token.startsWith('v1.');
  if (!verifyTrackToken(trackId, token)) return json(res, 200, { found: false });

  try {
    const sb = supabaseAdmin();
    const { data, error } = await sb.from('orders').select('*').eq('id', trackId).maybeSingle();
    if (error) {
      safeLogError('Track lookup failed', error);
      return json(res, 500, { found: false, error: 'Tracking is temporarily unavailable' });
    }
    if (!data) return json(res, 200, { found: false });
    if (legacyToken && !verifyTrackToken(trackId, token, data)) {
      return json(res, 200, { found: false });
    }

    const order = parseOrderRow(data);
    // Keep the STORED tracking_url: minting a fresh token here would change the
    // tracking line and break byte-for-byte parity with the Telegram message.
    // Legacy rows without a stored link still get a signed fallback.
    if (!order.tracking_url) order.tracking_url = trackingUrlFor(trackId);

    // ?wa=1 opens WhatsApp with the EXACT customer confirmation that was sent
    // to Telegram, so the owner does not have to copy or rebuild it. Owner
    // decision 2026-11-24 supersedes the 2026-11-20 minimal-handoff hardening:
    // the Telegram button URL stays short and token-only; the full text is
    // built here after the token is verified, and the redirect is never cached.
    if (String((req.query && req.query.wa) || '') === '1') {
      const message = buildOrderTelegramMessage(order, order.tracking_url);
      const target = whatsAppDeepLink(order.phone, message);
      if (!target) return redirect(res, order.tracking_url);
      return redirect(res, target);
    }

    return json(res, 200, { found: true, access: 'full', order });
  } catch (err) {
    safeLogError('Track error', err);
    return json(res, 500, { found: false, error: 'Tracking is temporarily unavailable' });
  }
}

module.exports = async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return handleOptions(req, res);
  if (req.method === 'POST') return placeOrder(req, res);
  if (req.method === 'GET') return trackOrder(req, res);
  return json(res, 405, { error: 'Method not allowed' });
};
