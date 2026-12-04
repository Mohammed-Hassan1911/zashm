/**
 * Quantity offers ("buy more, save more") regression tests.
 *
 *   node scripts/test-quantity-offers.mjs
 *
 * The storefront rule lives in src/lib/quantityOffers.mjs and is mirrored in
 * api/_quantity-offers.js. This suite proves the two copies agree, then checks
 * the wiring: admin editor, public view allow-list, server reprice, cart math.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as esm from '../src/lib/quantityOffers.mjs';

const require = createRequire(import.meta.url);
const cjs = require('../api/_quantity-offers.js');

let pass = 0;
let fail = 0;
function eq(actual, expected, label) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    pass += 1;
    if (process.env.VERBOSE) console.log(`  ok  ${label}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${label}\n       expected ${JSON.stringify(expected)}\n       actual   ${JSON.stringify(actual)}`);
  }
}
function ok(value, label) { eq(Boolean(value), true, label); }

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

console.log('\n[1] ESM and CJS copies agree');
{
  const inputs = [
    undefined,
    null,
    [],
    [{ minQty: 2, percent: 10 }],
    [
      { minQty: 3, percent: 15, label: ' Best <seller> ', perks: ['Free shipping', 'Free shipping', 'Gift wrap'] },
      { minQty: 2, percent: 7.55, perks: [] },
      { minQty: 2, percent: 99 },
      { minQty: 1, percent: 10 },
      'nope',
    ],
  ];
  for (const input of inputs) {
    const label = String(JSON.stringify(input)).slice(0, 40);
    eq(JSON.stringify(esm.sanitizeQuantityOffers(input)), JSON.stringify(cjs.sanitizeQuantityOffers(input)), `sanitize parity ${label}`);
    eq(JSON.stringify(esm.validateQuantityOffers(input)), JSON.stringify(cjs.validateQuantityOffers(input)), `validate parity ${label}`);
  }
  const product = {
    price: 1000,
    salePrice: 800,
    quantityOffers: [{ minQty: 2, percent: 10 }, { minQty: 3, percent: 20, label: 'Best value', perks: ['Free shipping'] }],
  };
  for (const qty of [1, 2, 3, 10]) {
    eq(JSON.stringify(esm.offerForQuantity(product, qty)), JSON.stringify(cjs.offerForQuantity(product, qty)), `offerForQuantity parity qty=${qty}`);
    eq(JSON.stringify(esm.quantityOfferBreakdown(product, qty)), JSON.stringify(cjs.quantityOfferBreakdown(product, qty)), `breakdown parity qty=${qty}`);
  }
}

console.log('\n[2] sanitize + validate rules');
{
  eq(esm.sanitizeQuantityOffers([{ minQty: 3, percent: 15 }, { minQty: 2, percent: 10 }]).map((o) => o.minQty), [2, 3], 'tiers are sorted ascending');
  eq(esm.sanitizeQuantityOffers([{ minQty: 2, percent: 10 }, { minQty: 2, percent: 20 }]).length, 1, 'duplicate minQty is dropped on read');
  eq(esm.sanitizeQuantityOffers([{ minQty: 1, percent: 10 }]), [], 'quantity below the minimum is dropped');
  eq(esm.sanitizeQuantityOffers([{ minQty: 2, percent: 0 }]), [], 'zero percent is dropped');
  eq(esm.sanitizeQuantityOffers([{ minQty: 2, percent: 91 }]), [], 'percent above the cap is dropped');
  eq(esm.sanitizeQuantityOffers('junk'), [], 'a non-array never crashes the storefront');
  eq(esm.sanitizeQuantityOffers([{ minQty: 2, percent: 10, label: '<b>Bold</b>', perks: ['<i>Gift</i>', 'Gift'] }])[0], {
    minQty: 2, percent: 10, label: 'bBold/b', perks: ['iGift/i', 'Gift'],
  }, 'markup characters are stripped from label/perks');
  eq(esm.sanitizeQuantityOffers([{ minQty: 2, percent: 12.34 }])[0].percent, 12.3, 'percent keeps one decimal');

  ok(esm.validateQuantityOffers(undefined).ok, 'missing offers are valid (no offer)');
  ok(esm.validateQuantityOffers([]).ok, 'an empty list is valid');
  ok(!esm.validateQuantityOffers([{ minQty: 1, percent: 10 }]).ok, 'a tier below 2 pieces is rejected');
  ok(!esm.validateQuantityOffers([{ minQty: 2, percent: 10 }, { minQty: 2, percent: 20 }]).ok, 'duplicate quantities are rejected');
  ok(!esm.validateQuantityOffers(new Array(5).fill({ minQty: 2, percent: 10 })).ok, 'more than 4 tiers are rejected');
  ok(!esm.validateQuantityOffers([{ minQty: 2, percent: 10, perks: 'free' }]).ok, 'perks must be a list');
  eq(esm.validateQuantityOffers([{ minQty: '3', percent: '15', perks: [' Free shipping '] }]).offers, [
    { minQty: 3, percent: 15, label: '', perks: ['Free shipping'] },
  ], 'numeric strings are accepted and normalised');
}

console.log('\n[3] pricing applies to every unit, on top of the sale price');
{
  const product = { price: 1000, salePrice: 800, quantityOffers: [{ minQty: 2, percent: 10 }, { minQty: 3, percent: 25 }] };
  eq(esm.unitPriceForQuantity(product, 1), 800, 'no tier keeps the sale price');
  eq(esm.unitPriceForQuantity(product, 2), 720, '2 pieces: 10% off the sale price');
  eq(esm.unitPriceForQuantity(product, 3), 600, '3 pieces: 25% off the sale price');
  eq(esm.unitPriceForQuantity(product, 9), 600, 'the highest reached tier wins');
  const b = esm.quantityOfferBreakdown(product, 3);
  eq([b.unitPrice, b.total, b.savings], [600, 1800, 600], 'breakdown reports unit, total and savings');
  eq(esm.quantityOfferBreakdown(product, 0).savings, 0, 'zero quantity has no savings');

  const plain = { price: 500, quantityOffers: [{ minQty: 2, percent: 50 }] };
  eq(esm.unitPriceForQuantity(plain, 2), 250, 'works without a sale price');
  const badSale = { price: 500, salePrice: 900, quantityOffers: [{ minQty: 2, percent: 10 }] };
  eq(esm.unitPriceForQuantity(badSale, 2), 450, 'an invalid sale price falls back to the regular price');
}

console.log('\n[4] cart pricing groups the same product across variants');
{
  const product = { id: 7, price: 1000, quantityOffers: [{ minQty: 2, percent: 10 }, { minQty: 3, percent: 20 }] };
  const cart = [
    { key: 'a', qty: 1, product, size: 'M', color: 'Black' },
    { key: 'b', qty: 1, product, size: 'L', color: 'White' },
    { key: 'c', qty: 2, product: { id: 8, price: 500 }, size: 'M', color: 'Black' },
  ];
  const priced = esm.cartOfferPricing(cart);
  eq(priced.byKey.get('a').unitPrice, 900, '1 × M reaches the 2-piece tier because 1 × L shares the product');
  eq(priced.byKey.get('b').unitPrice, 900, 'the other variant is priced with the same tier');
  eq(priced.byKey.get('c').unitPrice, 500, 'a different product keeps its own quantity');
  eq(priced.subtotal, 2800, 'subtotal is the sum of discounted lines');
  eq(priced.savings, 200, 'savings compare against the undiscounted bag');
  eq(esm.cartOfferPricing([]).subtotal, 0, 'an empty bag is zero');
  eq(esm.cartOfferPricing([{ key: 'x', qty: 1, product: null }]).subtotal, 0, 'a malformed line never crashes');
}

console.log('\n[5] server wiring');
{
  const orders = read('api/orders.js');
  ok(/unitPriceForQuantity/.test(orders), 'order API imports the tier helper');
  ok(/const productQty = demandByProduct\.get\(item\.productId\)/.test(orders), 'the tier uses the product-wide aggregate quantity');
  ok(/price: roundMoney\(unitPrice \* item\.qty\)/.test(orders), 'line totals are rounded to piasters');

  const adminOrders = read('api/admin/orders.js');
  ok(/unitPriceForQuantity/.test(adminOrders), 'order edits reprice through the same helper');
  ok(/qtyByProduct/.test(adminOrders), 'order edits aggregate quantities per product');

  const adminProducts = read('api/admin/products.js');
  ok(/'quantityOffers'/.test(adminProducts), 'admin product API accepts quantityOffers');
  ok(/warnings\.quantityOffers = 'column-missing'/.test(adminProducts), 'a missing column degrades instead of failing the save');

  const lib = read('api/_lib.js');
  ok(/validateQuantityOffers\(p\.quantityOffers\)/.test(lib), 'product validation rejects bad tiers');
  ok(/quantityOffers: offers\.offers/.test(lib), 'validated tiers are stored on the product');

  const store = read('src/store.js');
  ok(/cartOfferPricing/.test(store), 'the store prices the bag with the shared rule');
  ok(/cartSavings:/.test(store), 'the store exposes the bag savings');
  ok(/offerPricing\.byKey\.get\(i\.key\)\?\.unitPrice/.test(store), 'the checkout payload shows the tier unit price to the owner alert');

  const productPage = read('src/pages/ProductPage.js');
  ok(/className="product-offers/.test(productPage), 'the product page renders the tier ladder');
  ok(/aria-pressed=\{isActive\}/.test(productPage), 'tiers are real pressed buttons for assistive tech');
  ok(/role="status"/.test(productPage) && /You save \$\{qtyBreakdown\.savings/.test(productPage),
    'the live savings message is announced politely');

  const admin = read('src/pages/AdminApp.js');
  ok(/Quantity offers/.test(admin) && /Add tier/.test(admin), 'the admin form has a tier editor');
  ok(/validateQuantityOffers\(form\.quantityOffers\)/.test(admin), 'the admin form validates tiers before saving');
  ok(/previewUnitPrice/.test(admin) && /unitPriceForQuantity\(product, total\)/.test(admin),
    'the order editor previews the tier price the server will charge');
}

console.log('\n[6] SQL migration + public view allow-list');
{
  const sql = read('supabase/product_quantity_offers.sql');
  ok(/ADD COLUMN IF NOT EXISTS "quantityOffers" jsonb NOT NULL DEFAULT '\[\]'::jsonb/.test(sql), 'the column is additive and idempotent');
  ok(/products_quantityOffers_array_chk/.test(sql), 'only an array can be stored');
  ok(/quantityOffers/.test(read('supabase/products_public_view.sql')), 'the canonical public view exposes the ladder');
  // Plain SQL only: no DO blocks or dollar quoting, so no runner can split a
  // nested statement out of the block (the failure that stopped the first
  // production attempt).
  ok(!/\bDO\s+\$/.test(sql), 'the migration has no DO blocks to mis-split');
  ok(!/\$\$/.test(sql), 'the migration has no dollar-quoted strings');
  const viewSelect = sql.slice(sql.indexOf('CREATE VIEW public.products_public__new'),
    sql.indexOf('FROM public.products'));
  ok(/CREATE VIEW public\.products_public__new/.test(sql) && viewSelect.length > 0,
    'the replacement view is built before the live one is dropped');
  ok(!/reservedStock/i.test(viewSelect), 'the public view never selects reservedStock');
  ok(/"quantityOffers", rating, reviews/.test(viewSelect), 'the public view exposes the ladder and the later columns');
  ok(/DROP CONSTRAINT IF EXISTS "products_quantityOffers_array_chk"/.test(sql),
    're-applying the migration is a clean no-op');
  ok(/ROLLBACK/.test(sql), 'the migration documents its rollback');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
