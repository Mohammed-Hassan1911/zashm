import React from 'react';
import { useReducedMotion } from 'framer-motion';
import { Truck, Check } from 'lucide-react';
import { FREE_SHIPPING_THRESHOLD } from '../../lib/egyptCities';

const THRESHOLD_LABEL = FREE_SHIPPING_THRESHOLD.toLocaleString('en-US');

const money = (value) => Math.max(0, Math.round(value)).toLocaleString('en-US');

/**
 * Free-shipping progress bar.
 *
 * `subtotal` is the current bag subtotal in EGP (before shipping/discount). The
 * bar is purely presentational: the real shipping charge is recomputed on the
 * server (api/orders.js) from the same threshold, so a tampered client can
 * never claim free shipping.
 */
export default function FreeShippingBar({ subtotal = 0, variant = 'page', style }) {
  const reduceMotion = useReducedMotion();
  const raw = Number(subtotal);
  const safeSubtotal = Number.isFinite(raw) && raw > 0 ? raw : 0;
  const remaining = Math.max(0, FREE_SHIPPING_THRESHOLD - safeSubtotal);
  const unlocked = remaining === 0;
  const percent = unlocked
    ? 100
    : Math.min(99, Math.max(0, Math.round((safeSubtotal / FREE_SHIPPING_THRESHOLD) * 100)));
  const compact = variant === 'compact';
  const ease = reduceMotion ? 'none' : '400ms ease';
  const fillEase = reduceMotion
    ? 'none'
    : 'width 620ms cubic-bezier(0.22, 1, 0.36, 1), background 400ms ease, box-shadow 400ms ease';

  return (
    <section
      className="free-shipping-bar"
      data-state={unlocked ? 'unlocked' : 'locked'}
      aria-label="Free shipping progress"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? 8 : 10,
        padding: compact ? '10px 12px' : '14px 16px',
        borderRadius: 6,
        border: `1px solid ${unlocked ? 'rgba(201,168,76,0.55)' : 'rgba(201,168,76,0.26)'}`,
        background: unlocked
          ? 'linear-gradient(180deg, rgba(201,168,76,0.16) 0%, rgba(201,168,76,0.05) 100%)'
          : 'linear-gradient(180deg, rgba(201,168,76,0.08) 0%, rgba(201,168,76,0.02) 100%)',
        boxShadow: unlocked ? 'inset 0 1px 0 rgba(255,255,255,0.06), 0 0 18px rgba(201,168,76,0.10)' : 'none',
        transition: `border-color ${ease}, background ${ease}, box-shadow ${ease}`,
        ...style,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: compact ? 9 : 12 }}>
        <span
          aria-hidden="true"
          style={{
            width: compact ? 26 : 30,
            height: compact ? 26 : 30,
            borderRadius: '50%',
            border: `1px solid ${unlocked ? 'rgba(201,168,76,0.75)' : 'rgba(201,168,76,0.38)'}`,
            background: unlocked ? 'rgba(201,168,76,0.20)' : 'rgba(201,168,76,0.08)',
            color: unlocked ? 'var(--gold-light)' : 'var(--gold)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            transition: `background ${ease}, border-color ${ease}`,
          }}
        >
          {unlocked ? <Check size={compact ? 13 : 15} strokeWidth={2.4} /> : <Truck size={compact ? 13 : 15} strokeWidth={1.8} />}
        </span>

        <div role="status" aria-live="polite" style={{ flex: 1, minWidth: 0 }}>
          <p
            style={{
              margin: 0,
              fontSize: compact ? 11 : 12.5,
              fontWeight: 600,
              letterSpacing: 0.2,
              color: unlocked ? 'var(--gold-light)' : 'var(--text1)',
              transition: `color ${ease}`,
            }}
          >
            {unlocked
              ? 'Free shipping unlocked'
              : `EGP ${money(remaining)} away from free shipping`}
          </p>
          <p
            style={{
              margin: '2px 0 0',
              fontSize: compact ? 10 : 11,
              lineHeight: 1.4,
              color: 'var(--text3)',
            }}
          >
            {unlocked
              ? 'This order ships on us, anywhere in Egypt.'
              : `Orders over EGP ${THRESHOLD_LABEL} ship free across Egypt.`}
          </p>
        </div>

        <span
          aria-hidden="true"
          style={{
            flexShrink: 0,
            padding: '3px 8px',
            borderRadius: 999,
            border: '1px solid rgba(201,168,76,0.34)',
            background: unlocked ? 'rgba(201,168,76,0.18)' : 'transparent',
            color: unlocked ? 'var(--gold-light)' : 'var(--text3)',
            fontSize: compact ? 9 : 10,
            fontWeight: 700,
            letterSpacing: 0.6,
            fontVariantNumeric: 'tabular-nums',
            transition: `background ${ease}, color ${ease}`,
          }}
        >
          {unlocked ? 'FREE' : `${percent}%`}
        </span>
      </div>

      <div
        role="progressbar"
        aria-label="Progress to free shipping"
        aria-valuemin={0}
        aria-valuemax={FREE_SHIPPING_THRESHOLD}
        aria-valuenow={Math.min(safeSubtotal, FREE_SHIPPING_THRESHOLD)}
        aria-valuetext={
          unlocked
            ? 'Free shipping unlocked'
            : `EGP ${money(remaining)} away from free shipping`
        }
        style={{
          position: 'relative',
          height: compact ? 5 : 6,
          borderRadius: 999,
          background: 'rgba(255,255,255,0.07)',
          overflow: 'hidden',
        }}
      >
        <span
          style={{
            display: 'block',
            height: '100%',
            width: `${percent}%`,
            borderRadius: 999,
            background: unlocked
              ? 'linear-gradient(90deg, #c9a84c 0%, #f0d78c 100%)'
              : 'linear-gradient(90deg, #8a6f2c 0%, #c9a84c 60%, #e8c870 100%)',
            boxShadow: unlocked ? '0 0 10px rgba(232,200,112,0.55)' : '0 0 6px rgba(201,168,76,0.28)',
            transition: fillEase,
          }}
        />
      </div>
    </section>
  );
}
