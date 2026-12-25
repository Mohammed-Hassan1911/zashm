import React from 'react';

/**
 * Six bespoke gold-on-onyx luxury illustrations for the Match & Unlock game.
 * Inline SVG keeps the art crisp at every viewport, needs no external image
 * requests, and stays inside the existing CSP (no data: or remote assets).
 */

function Frame({ id, children }) {
  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" role="img" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`gold-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f6e2ad" />
          <stop offset="45%" stopColor="#d4af61" />
          <stop offset="100%" stopColor="#9c7734" />
        </linearGradient>
        <linearGradient id={`shine-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fff6dc" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#d4af61" stopOpacity="0.25" />
        </linearGradient>
        <radialGradient id={`halo-${id}`} cx="50%" cy="45%" r="55%">
          <stop offset="0%" stopColor="#d4af61" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#d4af61" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="22" fill={`url(#halo-${id})`} />
      <g transform="translate(8 8) scale(0.75)">
        {children(`url(#gold-${id})`, `url(#shine-${id})`)}
      </g>
    </svg>
  );
}

function Crown() {
  return (
    <Frame id="crown">
      {(gold, shine) => (
        <g stroke={gold} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
          <path d="M11 43 L9 22 L20 30 L32 14 L44 30 L55 22 L53 43 Z" fill={gold} fillOpacity="0.22" />
          <path d="M9 22 L20 30 L32 14 L44 30 L55 22" fill="none" />
          <path d="M12 45 H52 V49 H12 Z" fill={gold} fillOpacity="0.75" />
          <circle cx="9" cy="20" r="2.2" fill={shine} />
          <circle cx="32" cy="12" r="2.6" fill={shine} />
          <circle cx="55" cy="20" r="2.2" fill={shine} />
          <circle cx="32" cy="34" r="3.2" fill={shine} stroke="none" />
          <circle cx="20" cy="37" r="1.7" fill={gold} stroke="none" />
          <circle cx="44" cy="37" r="1.7" fill={gold} stroke="none" />
        </g>
      )}
    </Frame>
  );
}

function Watch() {
  return (
    <Frame id="watch">
      {(gold, shine) => (
        <g stroke={gold} strokeWidth="1.6" strokeLinecap="round">
          <path d="M25 8 H39 L41 20 H23 Z" fill={gold} fillOpacity="0.3" />
          <path d="M23 44 H41 L39 56 H25 Z" fill={gold} fillOpacity="0.3" />
          <rect x="20" y="18" width="24" height="28" rx="7" fill="rgba(20,18,16,0.85)" />
          <circle cx="32" cy="32" r="11.5" fill="rgba(212,175,97,0.12)" />
          <circle cx="32" cy="32" r="11.5" fill="none" />
          <path d="M32 24.5 V32 L37 35" fill="none" stroke={shine} strokeWidth="1.8" />
          <circle cx="32" cy="32" r="1.4" fill={shine} stroke="none" />
          <rect x="44.5" y="29" width="3" height="6" rx="1" fill={gold} stroke="none" />
          <path d="M28 11 H36 M28 53 H36" stroke={shine} strokeOpacity="0.6" />
        </g>
      )}
    </Frame>
  );
}

function Diamond() {
  return (
    <Frame id="diamond">
      {(gold, shine) => (
        <g stroke={gold} strokeWidth="1.5" strokeLinejoin="round">
          <path d="M17 24 L24 15 H40 L47 24 L32 50 Z" fill={gold} fillOpacity="0.2" />
          <path d="M17 24 H47 M24 15 L28 24 L32 50 L36 24 L40 15 M28 24 L32 15 L36 24" fill="none" />
          <path d="M24 15 L28 24 L32 15" fill={shine} fillOpacity="0.55" stroke="none" />
          <path d="M28 24 L32 50 L36 24" fill={shine} fillOpacity="0.22" stroke="none" />
        </g>
      )}
    </Frame>
  );
}

function Perfume() {
  return (
    <Frame id="perfume">
      {(gold, shine) => (
        <g stroke={gold} strokeWidth="1.6" strokeLinejoin="round">
          <rect x="27" y="10" width="10" height="8" rx="1.5" fill={gold} fillOpacity="0.65" />
          <path d="M29 18 H35 V22 H29 Z" fill={gold} fillOpacity="0.35" />
          <path d="M22 22 H42 L45 28 V51 A3 3 0 0 1 42 54 H22 A3 3 0 0 1 19 51 V28 Z" fill={gold} fillOpacity="0.18" />
          <rect x="23" y="31" width="18" height="16" rx="2" fill={shine} fillOpacity="0.25" stroke={shine} strokeWidth="1" />
          <path d="M27 39 H37 M32 35 V43" stroke={shine} strokeOpacity="0.8" />
          <path d="M22 28 H42" strokeOpacity="0.6" />
        </g>
      )}
    </Frame>
  );
}

function Sunglasses() {
  return (
    <Frame id="sunglasses">
      {(gold, shine) => (
        <g stroke={gold} strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
          <path d="M7 27 H15 M49 27 H57" />
          <path d="M12 26 H30 L28 39 Q21 45 15 39 Z" fill={gold} fillOpacity="0.3" />
          <path d="M34 26 H52 L49 39 Q43 45 36 39 Z" fill={gold} fillOpacity="0.3" />
          <path d="M30 29 Q32 26 34 29" fill="none" />
          <path d="M16 29 L21 29 L17 36" stroke={shine} strokeWidth="1.4" strokeOpacity="0.85" />
          <path d="M38 29 L43 29 L39 36" stroke={shine} strokeWidth="1.4" strokeOpacity="0.85" />
        </g>
      )}
    </Frame>
  );
}

function Handbag() {
  return (
    <Frame id="handbag">
      {(gold, shine) => (
        <g stroke={gold} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
          <path d="M24 26 V20 A8 8 0 0 1 40 20 V26" fill="none" />
          <path d="M14 26 H50 L47 52 H17 Z" fill={gold} fillOpacity="0.2" />
          <path d="M14 26 H50" stroke={shine} />
          <path d="M20 32 H44" strokeOpacity="0.45" />
          <rect x="28" y="33" width="8" height="7" rx="1.5" fill={shine} fillOpacity="0.7" />
          <circle cx="32" cy="36.5" r="1.2" fill="rgba(20,18,16,0.8)" stroke="none" />
        </g>
      )}
    </Frame>
  );
}

export const GAME_ART = [
  { id: 'crown', label: 'Crown', Art: Crown },
  { id: 'watch', label: 'Watch', Art: Watch },
  { id: 'diamond', label: 'Diamond', Art: Diamond },
  { id: 'perfume', label: 'Perfume', Art: Perfume },
  { id: 'sunglasses', label: 'Sunglasses', Art: Sunglasses },
  { id: 'handbag', label: 'Handbag', Art: Handbag },
];

/** Luxury gift box for the win reveal — the lid lifts gently on hover/open. */
export function GiftBoxArt({ open = false }) {
  return (
    <svg viewBox="0 0 120 120" width="100%" height="100%" role="img" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="gift-gold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f6e2ad" />
          <stop offset="50%" stopColor="#d4af61" />
          <stop offset="100%" stopColor="#9c7734" />
        </linearGradient>
        <radialGradient id="gift-halo" cx="50%" cy="52%" r="50%">
          <stop offset="0%" stopColor="#d4af61" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#d4af61" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="60" cy="60" r="48" fill="url(#gift-halo)" />
      {/* Soft sparkles */}
      <g fill="#f6e2ad" opacity={open ? 0.9 : 0.55}>
        <path d="M22 35 L24 41 L30 43 L24 45 L22 51 L20 45 L14 43 L20 41 Z" />
        <path d="M98 30 L100 35 L105 37 L100 39 L98 44 L96 39 L91 37 L96 35 Z" />
        <path d="M101 78 L102.5 82 L106.5 83.5 L102.5 85 L101 89 L99.5 85 L95.5 83.5 L99.5 82 Z" />
        <path d="M18 82 L19.5 86 L23.5 87.5 L19.5 89 L18 93 L16.5 89 L12.5 87.5 L16.5 86 Z" />
      </g>
      {/* Box body */}
      <g stroke="url(#gift-gold)" strokeWidth="1.6" strokeLinejoin="round">
        <rect x="26" y="54" width="68" height="46" rx="4" fill="url(#gift-gold)" fillOpacity="0.16" />
        <rect x="54" y="54" width="12" height="46" fill="url(#gift-gold)" fillOpacity="0.52" stroke="none" />
        <path d="M26 69 H94" strokeOpacity="0.4" />
      </g>
      {/* Lid + bow lift together */}
      <g
        style={{
          transformOrigin: '60px 46px',
          transform: open ? 'translateY(-9px) rotate(-2deg)' : 'translateY(0)',
          transition: 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <g stroke="url(#gift-gold)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
          <rect x="20" y="42" width="80" height="15" rx="3" fill="url(#gift-gold)" fillOpacity="0.3" />
          <rect x="54" y="42" width="12" height="15" fill="url(#gift-gold)" fillOpacity="0.62" stroke="none" />
          <path d="M60 42 C48 40 44 30 50 25 C56 21 60 31 60 42 Z" fill="url(#gift-gold)" fillOpacity="0.22" />
          <path d="M60 42 C72 40 76 30 70 25 C64 21 60 31 60 42 Z" fill="url(#gift-gold)" fillOpacity="0.22" />
          <circle cx="60" cy="42" r="3.4" fill="url(#gift-gold)" stroke="none" />
        </g>
      </g>
    </svg>
  );
}

export function GameCardBack() {
  return (
    <svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true" focusable="false">
      <rect x="6" y="6" width="52" height="52" rx="6" fill="none" stroke="rgba(201,168,76,0.3)" strokeWidth="1" />
      <rect x="11" y="11" width="42" height="42" rx="4" fill="none" stroke="rgba(201,168,76,0.14)" strokeWidth="0.8" />
      <path d="M32 15 L49 32 L32 49 L15 32 Z" fill="rgba(201,168,76,0.05)" stroke="rgba(201,168,76,0.22)" strokeWidth="0.8" />
      <path d="M32 9 V12 M32 52 V55 M9 32 H12 M52 32 H55" stroke="rgba(201,168,76,0.35)" strokeWidth="0.9" />
      <text x="32" y="39" textAnchor="middle" fill="rgba(201,168,76,0.5)" fontSize="20" fontFamily="Georgia, serif" letterSpacing="1">Z</text>
    </svg>
  );
}
