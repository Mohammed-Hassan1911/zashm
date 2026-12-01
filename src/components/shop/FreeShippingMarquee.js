import React from 'react';
import { FREE_SHIPPING_THRESHOLD } from '../../lib/egyptCities';

const THRESHOLD_LABEL = FREE_SHIPPING_THRESHOLD.toLocaleString('en-US');

// Five copies per group keeps a group wider than any phone, and `min-width:
// 100vw` keeps it exactly one viewport wide on a desktop. Two identical groups
// plus a -50% translate therefore loop with no visible seam at any width.
const REPEATS = 5;

function Group({ clone = false }) {
  return (
    <div className="zashm-fs-group" data-clone={clone ? 'true' : undefined}>
      {Array.from({ length: REPEATS }).map((_, index) => (
        <React.Fragment key={index}>
          <span className="zashm-fs-item">
            <strong>Free shipping</strong>
            <span>on orders over</span>
            <span className="zashm-fs-amount">{THRESHOLD_LABEL} EGP</span>
          </span>
          {/* The brand mark is the rhythm breaker: a hairline, the serif
              wordmark, then another hairline. It reads as punctuation rather
              than another sales phrase. */}
          <span className="zashm-fs-brand" aria-hidden="true">
            <span className="zashm-fs-brand-line" />
            <span className="zashm-fs-brand-word">ZASHM</span>
            <span className="zashm-fs-brand-line" />
          </span>
        </React.Fragment>
      ))}
    </div>
  );
}

/**
 * Home-page free-shipping ticker.
 *
 * Purely promotional: the order's shipping charge is still computed on the
 * server from FREE_SHIPPING_THRESHOLD (api/_lib.js), so this strip can never
 * grant a discount. The moving row is decorative; screen readers get one
 * static sentence, and `prefers-reduced-motion` turns the ticker into a centred
 * line with no animation or duplicate copy.
 */
export default function FreeShippingMarquee() {
  return (
    <section className="zashm-fs-marquee" aria-label="Free shipping offer">
      <p className="sr-only">
        Free shipping on orders over {THRESHOLD_LABEL} EGP.
      </p>

      <div className="zashm-fs-track" aria-hidden="true">
        <Group />
        <Group clone />
      </div>
    </section>
  );
}
