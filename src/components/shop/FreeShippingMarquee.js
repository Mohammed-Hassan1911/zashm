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
            <span className="zashm-fs-amount">EGP {THRESHOLD_LABEL}</span>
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
      <style>{`
        .zashm-fs-marquee {
          position: relative;
          width: 100%;
          overflow: hidden;
          border-top: 1px solid rgba(201,168,76,0.16);
          border-bottom: 1px solid rgba(201,168,76,0.16);
          background:
            linear-gradient(90deg, rgba(201,168,76,0.10) 0%, rgba(201,168,76,0.02) 26%, rgba(201,168,76,0.02) 74%, rgba(201,168,76,0.10) 100%);
          -webkit-mask-image: linear-gradient(90deg, transparent 0, #000 6%, #000 94%, transparent 100%);
          mask-image: linear-gradient(90deg, transparent 0, #000 6%, #000 94%, transparent 100%);
        }
        .zashm-fs-track {
          display: flex;
          align-items: center;
          width: max-content;
          animation: zashm-fs-scroll 48s linear infinite;
          will-change: transform;
        }
        .zashm-fs-marquee:hover .zashm-fs-track,
        .zashm-fs-marquee:focus-within .zashm-fs-track { animation-play-state: paused; }
        .zashm-fs-group {
          display: flex;
          align-items: center;
          justify-content: space-around;
          min-width: 100vw;
          padding: 12px 0;
        }
        .zashm-fs-item {
          display: inline-flex;
          align-items: baseline;
          gap: 8px;
          white-space: nowrap;
          font-family: var(--font-body);
          font-size: clamp(9.5px, 0.78vw, 11px);
          font-weight: 500;
          letter-spacing: 0.24em;
          text-transform: uppercase;
          color: var(--text3);
        }
        .zashm-fs-item strong {
          font-weight: 700;
          letter-spacing: 0.26em;
          color: var(--gold-2);
        }
        .zashm-fs-amount {
          color: var(--text1);
          font-variant-numeric: tabular-nums;
          letter-spacing: 0.2em;
        }
        .zashm-fs-brand {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          flex: 0 0 auto;
          margin: 0 clamp(16px, 2.2vw, 30px);
        }
        .zashm-fs-brand-line {
          position: relative;
          display: block;
          width: 14px;
          height: 1px;
          background: linear-gradient(90deg, transparent, rgba(201,168,76,0.55));
        }
        .zashm-fs-brand-line:last-child {
          background: linear-gradient(90deg, rgba(201,168,76,0.55), transparent);
        }
        .zashm-fs-brand-line::after {
          content: '';
          position: absolute;
          top: -2px;
          width: 4px;
          height: 4px;
          border: 1px solid rgba(201,168,76,0.55);
          transform: rotate(45deg);
        }
        .zashm-fs-brand-line:first-child::after { right: -2px; }
        .zashm-fs-brand-line:last-child::after { left: -2px; }
        .zashm-fs-brand-word {
          font-family: var(--font-display);
          font-size: 12.5px;
          font-weight: 600;
          letter-spacing: 0.34em;
          line-height: 1;
          text-transform: uppercase;
          color: var(--gold-light);
          padding-left: 0.34em;
          text-shadow: 0 0 10px rgba(201,168,76,0.18);
        }
        @keyframes zashm-fs-scroll {
          from { transform: translate3d(0, 0, 0); }
          to { transform: translate3d(-50%, 0, 0); }
        }
        @media (max-width: 380px) {
          .zashm-fs-item { letter-spacing: 0.18em; gap: 6px; }
          .zashm-fs-item strong { letter-spacing: 0.2em; }
          .zashm-fs-brand { gap: 6px; margin: 0 12px; }
          .zashm-fs-brand-line { width: 10px; }
          .zashm-fs-brand-word { font-size: 11px; letter-spacing: 0.26em; padding-left: 0.26em; }
        }
        @media (prefers-reduced-motion: reduce) {
          .zashm-fs-track {
            animation: none;
            width: 100%;
            transform: none;
          }
          .zashm-fs-group {
            min-width: 0;
            width: 100%;
            justify-content: center;
            flex-wrap: wrap;
            row-gap: 6px;
            padding: 11px 16px;
          }
          .zashm-fs-group[data-clone="true"] { display: none; }
          .zashm-fs-group .zashm-fs-item:not(:first-child),
          .zashm-fs-group .zashm-fs-brand { display: none; }
        }
      `}</style>

      <p className="sr-only">
        Free shipping on orders over EGP {THRESHOLD_LABEL}.
      </p>

      <div className="zashm-fs-track" aria-hidden="true">
        <Group />
        <Group clone />
      </div>
    </section>
  );
}
