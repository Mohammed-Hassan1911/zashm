import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, Gift, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { focusFirstElement, redirectOutsideFocus, trapTabKey } from '../../lib/focus-trap';
import { GAME_ART, GameCardBack } from './GameCardArt';

const TOTAL_TIME = 30;

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function makeDeck() {
  const pairs = [...GAME_ART, ...GAME_ART];
  return shuffle(pairs).map((item, index) => ({
    id: `${index}-${item.id}-${Math.random().toString(36).slice(2, 7)}`,
    label: item.label,
    Art: item.Art,
  }));
}

/**
 * "Play a game and get a discount" — a 12-card / 6-pair, 30-second memory game
 * drawer mounted directly under "Find my size" on product pages.
 *
 * The reward code is never in the browser bundle: opening the drawer asks
 * /api/game for a signed play token, and a win redeems that token server-side
 * against a real, usage-limited dashboard coupon. The UI stays playable when
 * no reward is configured or the API is unavailable.
 */
export default function MemoryDiscountGame() {
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [deck, setDeck] = useState(() => makeDeck());
  const [flipped, setFlipped] = useState([]);
  const [matched, setMatched] = useState([]);
  const [timeLeft, setTimeLeft] = useState(TOTAL_TIME);
  const [status, setStatus] = useState('idle'); // idle | playing | won | lost
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const [playToken, setPlayToken] = useState('');
  const [rewardAvailable, setRewardAvailable] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [rewardCode, setRewardCode] = useState('');
  const [copied, setCopied] = useState(false);

  const dialogRef = useRef(null);
  const triggerRef = useRef(null);
  const timerRef = useRef(null);
  const flipBackRef = useRef(null);
  const copyTimerRef = useRef(null);
  const lockRef = useRef(false);
  const sessionRef = useRef(0);
  const claimRef = useRef(0);

  const matchedSet = useMemo(() => new Set(matched), [matched]);

  const stopTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => () => {
    stopTimer();
    if (flipBackRef.current) clearTimeout(flipBackRef.current);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const startTimer = () => {
    stopTimer();
    timerRef.current = setInterval(() => {
      setTimeLeft((t) => {
        if (t <= 1) {
          stopTimer();
          setStatus((s) => (s === 'won' ? s : 'lost'));
          setFlipped([]);
          lockRef.current = false;
          return 0;
        }
        return t - 1;
      });
    }, 1000);
  };

  const resetBoard = (autoStart) => {
    stopTimer();
    if (flipBackRef.current) {
      clearTimeout(flipBackRef.current);
      flipBackRef.current = null;
    }
    claimRef.current += 1;
    setDeck(makeDeck());
    setFlipped([]);
    setMatched([]);
    setTimeLeft(TOTAL_TIME);
    setStatus(autoStart ? 'playing' : 'idle');
    setClaiming(false);
    setClaimError('');
    setRewardCode('');
    setCopied(false);
    lockRef.current = false;
    if (autoStart) startTimer();
  };

  const beginSession = async ({ keepStatus = false } = {}) => {
    const sessionId = ++sessionRef.current;
    setStarting(true);
    setStartError('');
    if (!keepStatus) {
      setPlayToken('');
      setRewardAvailable(false);
    }
    try {
      const data = await apiFetch('/game', { method: 'POST', body: { action: 'start' } });
      if (sessionRef.current !== sessionId) return;
      setPlayToken(String(data && data.token ? data.token : ''));
      setRewardAvailable(Boolean(data && data.rewardAvailable));
    } catch (err) {
      if (sessionRef.current !== sessionId) return;
      stopTimer();
      setStartError(err && err.message ? err.message : 'Could not start the game. Please try again.');
    } finally {
      if (sessionRef.current === sessionId) setStarting(false);
    }
  };

  const claimReward = async (token) => {
    const claimId = ++claimRef.current;
    setClaiming(true);
    setClaimError('');
    try {
      const data = await apiFetch('/game', { method: 'POST', body: { action: 'reward', token } });
      if (claimRef.current !== claimId) return;
      const code = String((data && data.code) || '').trim().toUpperCase();
      if (code) setRewardCode(code);
      else setClaimError('The reward is not available right now.');
    } catch (err) {
      if (claimRef.current !== claimId) return;
      setClaimError(err && err.message ? err.message : 'Could not claim the reward. Please try again.');
    } finally {
      if (claimRef.current === claimId) setClaiming(false);
    }
  };

  const openDrawer = () => {
    resetBoard(false);
    setOpen(true);
    beginSession();
  };

  const playAgain = () => {
    resetBoard(true);
    beginSession({ keepStatus: true });
  };

  const closeDrawer = () => {
    sessionRef.current += 1;
    claimRef.current += 1;
    stopTimer();
    if (flipBackRef.current) {
      clearTimeout(flipBackRef.current);
      flipBackRef.current = null;
    }
    setOpen(false);
    try { triggerRef.current?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
  };

  // Lock the page behind the drawer and restore the exact scroll offset on
  // exit, including iOS Safari where overflow:hidden alone is not enough.
  // The shared modal focus trap keeps Tab and stray focus inside the drawer.
  useEffect(() => {
    if (!open) return undefined;
    const liveY = typeof window.scrollY === 'number' ? window.scrollY : window.pageYOffset;
    const scrollY = Number.isFinite(liveY) ? liveY : 0;
    const html = document.documentElement;
    const body = document.body;
    const previous = {
      htmlOverflow: html.style.overflow,
      htmlScrollBehavior: html.style.scrollBehavior,
      bodyOverflow: body.style.overflow,
      bodyPosition: body.style.position,
      bodyTop: body.style.top,
      bodyLeft: body.style.left,
      bodyRight: body.style.right,
      bodyWidth: body.style.width,
    };
    html.style.overflow = 'hidden';
    html.style.scrollBehavior = 'auto';
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = `${html.clientWidth}px`;
    body.style.overflow = 'hidden';
    focusFirstElement(dialogRef.current);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeDrawer();
        return;
      }
      trapTabKey(event, dialogRef.current);
    };
    const handleFocusIn = (event) => redirectOutsideFocus(event, dialogRef.current);
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('focusin', handleFocusIn);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('focusin', handleFocusIn);
      html.style.overflow = previous.htmlOverflow;
      html.style.scrollBehavior = 'auto';
      body.style.overflow = previous.bodyOverflow;
      body.style.position = previous.bodyPosition;
      body.style.top = previous.bodyTop;
      body.style.left = previous.bodyLeft;
      body.style.right = previous.bodyRight;
      body.style.width = previous.bodyWidth;
      window.scrollTo(0, scrollY);
      window.requestAnimationFrame?.(() => window.scrollTo(0, scrollY));
      html.style.scrollBehavior = previous.htmlScrollBehavior;
    };
  }, [open]);

  useEffect(() => {
    if (status !== 'playing' || matched.length !== deck.length || deck.length === 0) return;
    stopTimer();
    setStatus('won');
  }, [matched, deck.length, status]);

  useEffect(() => {
    if (status !== 'won' || !rewardAvailable || !playToken) return undefined;
    claimReward(playToken);
    return () => { claimRef.current += 1; };
  }, [status, rewardAvailable, playToken]);

  const handleCardClick = (index) => {
    if (lockRef.current || starting || startError || !playToken) return;
    if (status === 'lost' || status === 'won') return;
    if (matchedSet.has(index) || flipped.includes(index)) return;

    if (status === 'idle') {
      setStatus('playing');
      startTimer();
    }

    const nextFlipped = [...flipped, index];
    setFlipped(nextFlipped);

    if (nextFlipped.length === 2) {
      const [a, b] = nextFlipped;
      if (deck[a].label === deck[b].label) {
        setMatched((m) => (m.includes(a) || m.includes(b) ? m : [...m, a, b]));
        setFlipped([]);
        return;
      }
      lockRef.current = true;
      flipBackRef.current = window.setTimeout(() => {
        setFlipped([]);
        lockRef.current = false;
        flipBackRef.current = null;
      }, 650);
    }
  };

  const copyCode = async () => {
    if (!rewardCode) return;
    try {
      await navigator.clipboard.writeText(rewardCode);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const cardsDisabled = starting || Boolean(startError) || !playToken || status === 'lost' || status === 'won';

  return (
    <div className="size-finder" style={{ marginTop: -16, marginBottom: 28 }}>
      <button
        type="button"
        ref={triggerRef}
        className="size-finder-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={openDrawer}
      >
        <span className="size-finder-trigger-icon" aria-hidden="true">
          <Gift size={15} />
        </span>
        <span className="size-finder-trigger-text">
          <span className="size-finder-trigger-title">Play a game and get a discount</span>
          <span className="size-finder-trigger-meta">Match 6 pairs in 30 seconds · limited reward</span>
        </span>
        <ArrowRight size={16} aria-hidden="true" className="size-finder-trigger-arrow" />
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="size-finder-overlay"
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reduceMotion ? undefined : { opacity: 0 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
          >
            <motion.div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="memory-game-dialog-title"
              tabIndex={-1}
              className="size-finder-dialog"
              initial={reduceMotion ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, y: 8 }}
              transition={{ duration: 0.18, ease: 'easeOut' }}
            >
              <div className="size-finder-scroll">
                <div className="size-finder-topbar">
                  <div className="size-finder-head">
                    <div className="size-finder-head-text">
                      <span className="size-finder-eyebrow">
                        <span className="size-finder-eyebrow-rule" aria-hidden="true" />
                        A small challenge
                      </span>
                      <h2 id="memory-game-dialog-title" className="size-finder-dialog-title">
                        Match &amp; Unlock
                      </h2>
                    </div>
                    <button
                      type="button"
                      className="size-finder-close"
                      onClick={closeDrawer}
                      aria-label="Close reward game"
                    >
                      <X size={18} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div style={{ paddingTop: 18 }}>
                  <p style={{ margin: '0 auto 18px', maxWidth: 520, fontSize: 12, color: 'var(--text2)', lineHeight: 1.8, textAlign: 'center' }}>
                    Match all 6 pairs in 30 seconds to unlock your own limited discount code.
                  </p>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', maxWidth: 520, margin: '0 auto 14px' }}>
                    <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 11, letterSpacing: 2, textTransform: 'uppercase', color: 'var(--text3)' }}>
                        Time <strong style={{ color: timeLeft <= 10 ? '#e8c870' : 'var(--gold)', fontSize: 14, marginLeft: 6 }}>{timeLeft}s</strong>
                      </span>
                      <span style={{ fontSize: 11, letterSpacing: 2, textTransform: 'uppercase', color: 'var(--text3)' }}>
                        Pairs <strong style={{ color: 'var(--gold)', fontSize: 14, marginLeft: 6 }}>{matched.length / 2}/6</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      className="outline-btn home-glass-btn"
                      onClick={() => (status === 'idle' ? resetBoard(false) : playAgain())}
                      style={{ padding: '10px 18px', minHeight: 40 }}
                    >
                      {status === 'idle' ? 'Start / Shuffle' : 'Play again'}
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 'clamp(8px, 2vw, 10px)', maxWidth: 520, margin: '0 auto' }}>
                    {deck.map((card, index) => {
                      const isOpen = flipped.includes(index) || matchedSet.has(index);
                      const isMatched = matchedSet.has(index);
                      const Art = card.Art;
                      return (
                        <button
                          key={card.id}
                          type="button"
                          disabled={cardsDisabled || isMatched}
                          onClick={() => handleCardClick(index)}
                          aria-label={isOpen ? `Card ${index + 1}: ${card.label}` : `Hidden card ${index + 1}`}
                          aria-pressed={isOpen}
                          title={isOpen ? card.label : undefined}
                          style={{
                            aspectRatio: '1 / 1',
                            borderRadius: 8,
                            border: `1px solid ${isMatched ? 'rgba(201,168,76,0.7)' : 'rgba(201,168,76,0.24)'}`,
                            background: isOpen
                              ? 'radial-gradient(circle at 50% 45%, rgba(201,168,76,0.16), rgba(20,18,16,0.45))'
                              : 'rgba(255,255,255,0.025)',
                            boxShadow: isMatched ? '0 0 16px rgba(201,168,76,0.16)' : 'none',
                            cursor: cardsDisabled ? 'default' : 'pointer',
                            padding: 4,
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            transition: 'border-color 160ms ease, background 160ms ease, box-shadow 160ms ease',
                            minHeight: 52,
                          }}
                        >
                          <span aria-hidden="true" style={{ display: 'block', width: '100%', height: '100%', opacity: isOpen ? 1 : 0.9 }}>
                            {isOpen ? <Art /> : <GameCardBack />}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div style={{ minHeight: 68, marginTop: 18, textAlign: 'center' }} aria-live="polite">
                    {starting && <p style={{ fontSize: 12, color: 'var(--text3)' }}>Preparing your game…</p>}
                    {startError && (
                      <div>
                        <p style={{ fontSize: 12, color: '#d8b1a8', marginBottom: 8 }}>{startError}</p>
                        <button type="button" className="outline-btn home-glass-btn" onClick={() => beginSession({ keepStatus: true })} style={{ padding: '8px 14px', minHeight: 36, fontSize: 10 }}>Retry</button>
                      </div>
                    )}
                    {!starting && !startError && status === 'idle' && <p style={{ fontSize: 12, color: 'var(--text3)' }}>Tap a card to begin. You have 30 seconds.</p>}
                    {!starting && !startError && status === 'playing' && <p style={{ fontSize: 12, color: 'var(--text2)' }}>Find the matching pairs.</p>}
                    {status === 'lost' && <p style={{ fontSize: 12, color: '#d8b1a8' }}>Time is up. Try again.</p>}
                    {status === 'won' && claiming && <p style={{ fontSize: 12, color: 'var(--text2)' }}>Checking your reward…</p>}
                    {status === 'won' && rewardCode && (
                      <div>
                        <p style={{ fontSize: 12, color: 'var(--gold-light)', marginBottom: 8 }}>You unlocked a reward.</p>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, border: '1px solid rgba(201,168,76,0.35)', padding: '10px 14px', borderRadius: 6, background: 'rgba(0,0,0,0.18)' }}>
                          <code style={{ fontSize: 14, letterSpacing: 2, color: 'var(--gold-light)' }}>{rewardCode}</code>
                          <button type="button" onClick={copyCode} className="outline-btn home-glass-btn" style={{ padding: '8px 12px', minHeight: 36, fontSize: 10 }}>{copied ? 'Copied' : 'Copy'}</button>
                        </div>
                        <p style={{ fontSize: 11, color: 'var(--text3)', marginTop: 8 }}>Your unique code — single use at checkout while the offer lasts.</p>
                      </div>
                    )}
                    {status === 'won' && !claiming && !rewardCode && claimError && (
                      <div>
                        <p style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 8 }}>{claimError}</p>
                        <button type="button" className="outline-btn home-glass-btn" onClick={() => claimReward(playToken)} style={{ padding: '8px 14px', minHeight: 36, fontSize: 10 }}>Retry reward</button>
                      </div>
                    )}
                    {status === 'won' && !claiming && !rewardCode && !claimError && !rewardAvailable && (
                      <p style={{ fontSize: 12, color: 'var(--gold-light)' }}>You won. The reward code will be announced soon.</p>
                    )}
                    <p style={{ fontSize: 10, color: 'var(--text3)', marginTop: 10 }}>Rewards are limited per visitor and while the offer lasts.</p>
                  </div>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
