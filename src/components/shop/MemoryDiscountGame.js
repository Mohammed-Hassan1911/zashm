import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Gamepad2, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { focusFirstElement, redirectOutsideFocus, trapTabKey } from '../../lib/focus-trap';
import { GAME_ART, GameCardBack, GiftBoxArt } from './GameCardArt';

const TOTAL_TIME = 35;
const COUNTDOWN_SECONDS = 3;
const COUNTDOWN_BEAT_MS = 700;
const MISMATCH_PENALTY = 2;
const FLIP_BACK_MS = 360;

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
 * "Play a game and get a discount" — a 12-card / 6-pair, 35-second memory game
 * opened from a floating icon opposite WhatsApp on the home page.
 *
 * The reward code is never in the browser bundle: opening the drawer asks
 * /api/game for a signed play token, and a win reveals a gift box that opens to
 * the single-use server-assigned coupon and its discount details. A held reward
 * is prefetched and shown immediately on reopen while the server revalidates it
 * in the background.
 */
function rewardFromResponse(data) {
  const type = data && data.type === 'fixed' ? 'fixed' : 'percentage';
  const raw = Number(data && (data.value != null ? data.value : data.percentage));
  return { type, value: Number.isFinite(raw) && raw > 0 ? raw : null };
}

export default function MemoryDiscountGame() {
  const reduceMotion = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [deck, setDeck] = useState(() => makeDeck());
  const [flipped, setFlipped] = useState([]);
  const [matched, setMatched] = useState([]);
  const [timeLeft, setTimeLeft] = useState(TOTAL_TIME);
  const [status, setStatus] = useState('idle'); // idle | countdown | playing | won | lost
  const [countdown, setCountdown] = useState(0);
  const [moves, setMoves] = useState(0);
  const [streak, setStreak] = useState(0);
  const [penalty, setPenalty] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState('');
  const [playToken, setPlayToken] = useState('');
  const [rewardAvailable, setRewardAvailable] = useState(false);
  const [rewardLocked, setRewardLocked] = useState(false);
  const [gameEnabled, setGameEnabled] = useState(true);
  const [gameApplicable, setGameApplicable] = useState(true);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [rewardCode, setRewardCode] = useState('');
  const [rewardType, setRewardType] = useState('percentage');
  const [rewardValue, setRewardValue] = useState(null);
  const [giftOpened, setGiftOpened] = useState(false);
  const [copied, setCopied] = useState(false);

  const dialogRef = useRef(null);
  const triggerRef = useRef(null);
  const timerRef = useRef(null);
  const countdownRef = useRef(null);
  const flipBackRef = useRef(null);
  const penaltyRef = useRef(null);
  const copyTimerRef = useRef(null);
  const lockRef = useRef(false);
  const sessionRef = useRef(0);
  const claimRef = useRef(0);
  // Last server-issued reward still shown to this visitor. Kept in memory only
  // (never persisted) so closing and reopening the drawer paints the offer
  // immediately while /api/game revalidates it in the background.
  const heldRewardRef = useRef(null);

  const matchedSet = useMemo(() => new Set(matched), [matched]);

  const stopTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const stopCountdown = () => {
    if (countdownRef.current) {
      clearTimeout(countdownRef.current);
      countdownRef.current = null;
    }
  };

  useEffect(() => () => {
    stopTimer();
    stopCountdown();
    if (flipBackRef.current) clearTimeout(flipBackRef.current);
    if (penaltyRef.current) clearTimeout(penaltyRef.current);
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
    stopCountdown();
    if (flipBackRef.current) {
      clearTimeout(flipBackRef.current);
      flipBackRef.current = null;
    }
    if (penaltyRef.current) {
      clearTimeout(penaltyRef.current);
      penaltyRef.current = null;
    }
    claimRef.current += 1;
    setCountdown(0);
    setDeck(makeDeck());
    setFlipped([]);
    setMatched([]);
    setTimeLeft(TOTAL_TIME);
    setMoves(0);
    setStreak(0);
    setPenalty(false);
    setStatus(autoStart ? 'playing' : 'idle');
    setClaiming(false);
    setClaimError('');
    setRewardCode('');
    setRewardType('percentage');
    setRewardValue(null);
    setGiftOpened(false);
    setCopied(false);
    lockRef.current = false;
    if (autoStart) startTimer();
  };

  // Calm 3-2-1 launch: cards stay locked until the countdown reaches zero,
  // then a freshly shuffled deck starts the 35-second clock.
  const launchCountdown = (sessionId) => {
    stopCountdown();
    setStatus('countdown');
    let step = COUNTDOWN_SECONDS;
    setCountdown(step);
    const tick = () => {
      if (sessionRef.current !== sessionId) return;
      step -= 1;
      if (step <= 0) {
        countdownRef.current = null;
        resetBoard(true);
        return;
      }
      setCountdown(step);
      countdownRef.current = window.setTimeout(tick, COUNTDOWN_BEAT_MS);
    };
    countdownRef.current = window.setTimeout(tick, COUNTDOWN_BEAT_MS);
  };

  const flashPenalty = () => {
    setPenalty(true);
    if (penaltyRef.current) clearTimeout(penaltyRef.current);
    penaltyRef.current = window.setTimeout(() => {
      setPenalty(false);
      penaltyRef.current = null;
    }, 600);
  };

  const rememberReward = (data) => {
    const code = String((data && data.code) || '').trim().toUpperCase();
    if (!code) return null;
    const reward = rewardFromResponse(data);
    const held = { code, type: reward.type, value: reward.value };
    heldRewardRef.current = held;
    return held;
  };

  const showHeldReward = (held) => {
    if (!held || !held.code) return false;
    stopTimer();
    stopCountdown();
    setCountdown(0);
    setStatus('won');
    setPlayToken('');
    setRewardAvailable(false);
    setRewardLocked(true);
    setRewardCode(held.code);
    setRewardType(held.type === 'fixed' ? 'fixed' : 'percentage');
    setRewardValue(held.value);
    setGiftOpened(true);
    setStartError('');
    setClaimError('');
    setClaiming(false);
    return true;
  };

  const beginSession = async ({ keepStatus = false, withCountdown = false, prefill = null } = {}) => {
    const sessionId = ++sessionRef.current;
    const hadPrefill = Boolean(prefill && prefill.code);
    // A cached held reward is already on screen; refresh silently so the offer
    // never flashes away behind a loading state.
    setStarting(!hadPrefill);
    setStartError('');
    if (!keepStatus && !hadPrefill) {
      setPlayToken('');
      setRewardAvailable(false);
      setRewardLocked(false);
    }
    try {
      const data = await apiFetch('/game', { method: 'POST', body: { action: 'start' } });
      if (sessionRef.current !== sessionId) return;
      const enabled = data && data.enabled === false ? false : true;
      const applicable = data && data.applicable === false ? false : true;
      const rewardReady = data && data.rewardAvailable === false ? false : true;
      setGameEnabled(enabled);
      setGameApplicable(applicable);
      if (!enabled || !applicable) {
        heldRewardRef.current = null;
        stopTimer();
        stopCountdown();
        setCountdown(0);
        setStatus('idle');
        setPlayToken('');
        setRewardAvailable(false);
        setRewardLocked(false);
        return;
      }
      // A visitor with an unused held reward must see that reward again even
      // when the ready pool is empty: check the lock before "no rewards".
      const locked = Boolean(data && data.rewardLocked && data.activeReward && data.activeReward.code);
      if (locked) {
        // One active reward per visitor: show the existing code instead of
        // letting them farm more codes before spending it.
        showHeldReward(rememberReward(data.activeReward));
        return;
      }
      // The server no longer holds a reward for this visitor (used, expired or
      // reassigned): drop any optimistic cached display before starting fresh.
      heldRewardRef.current = null;
      if (hadPrefill) resetBoard(false);
      if (!rewardReady) {
        stopTimer();
        stopCountdown();
        setCountdown(0);
        setStatus('idle');
        setPlayToken('');
        setRewardAvailable(false);
        setRewardLocked(false);
        setStartError('No rewards available right now. Please check back soon.');
        return;
      }
      setPlayToken(String(data && data.token ? data.token : ''));
      setRewardAvailable(Boolean(data && data.rewardAvailable));
      setRewardLocked(false);
      if (withCountdown) launchCountdown(sessionId);
    } catch (err) {
      if (sessionRef.current !== sessionId) return;
      // Keep a cached reward visible if the revalidation request fails; the
      // checkout still validates the code server-side.
      if (hadPrefill) return;
      stopTimer();
      stopCountdown();
      setCountdown(0);
      setStatus('idle');
      setStartError(err && err.message ? err.message : 'Could not start. Try again.');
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
      if (code) {
        rememberReward(data);
        const reward = rewardFromResponse(data);
        setRewardCode(code);
        setRewardType(reward.type);
        setRewardValue(reward.value);
      } else {
        setClaimError('Reward unavailable.');
      }
    } catch (err) {
      if (claimRef.current !== claimId) return;
      setClaimError(err && err.message ? err.message : 'Could not open your gift.');
    } finally {
      if (claimRef.current === claimId) setClaiming(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch('/game', { method: 'POST', body: { action: 'status' } });
        if (cancelled) return;
        const enabled = data && data.enabled === false ? false : true;
        const applicable = data && data.applicable === false ? false : true;
        setGameEnabled(enabled);
        setGameApplicable(applicable);
        if (enabled && applicable && data && data.rewardLocked && data.activeReward &&
            data.activeReward.code && !heldRewardRef.current && sessionRef.current === 0) {
          rememberReward(data.activeReward);
        }
      } catch {
        if (!cancelled) { setGameEnabled(true); setGameApplicable(true); }
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Hide both floating actions while the game dialog owns the screen.
  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    document.body.classList.add('game-drawer-open');
    return () => document.body.classList.remove('game-drawer-open');
  }, [open]);

  const gameVisible = gameEnabled && gameApplicable;

  const openDrawer = () => {
    if (!gameVisible) return;
    const cached = heldRewardRef.current;
    resetBoard(false);
    setOpen(true);
    if (cached) {
      // Paint the visitor's held offer immediately, then revalidate with the
      // server in the background so expiry/use/reassignment still win.
      showHeldReward(cached);
      beginSession({ prefill: cached });
    } else {
      beginSession();
    }
  };

  const playAgain = () => {
    resetBoard(false);
    beginSession({ keepStatus: true, withCountdown: true });
  };

  const closeDrawer = () => {
    sessionRef.current += 1;
    claimRef.current += 1;
    stopTimer();
    stopCountdown();
    setCountdown(0);
    if (flipBackRef.current) {
      clearTimeout(flipBackRef.current);
      flipBackRef.current = null;
    }
    if (penaltyRef.current) {
      clearTimeout(penaltyRef.current);
      penaltyRef.current = null;
    }
    setOpen(false);
    const focusTrigger = () => {
      try { triggerRef.current?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
    };
    if (typeof window !== 'undefined' && window.requestAnimationFrame) {
      window.requestAnimationFrame(focusTrigger);
    } else {
      focusTrigger();
    }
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
    if (status !== 'playing' || lockRef.current || starting || startError || !playToken) return;
    if (matchedSet.has(index) || flipped.includes(index)) return;

    setMoves((m) => m + 1);
    const nextFlipped = [...flipped, index];
    setFlipped(nextFlipped);

    if (nextFlipped.length === 2) {
      const [a, b] = nextFlipped;
      if (deck[a].label === deck[b].label) {
        setMatched((m) => (m.includes(a) || m.includes(b) ? m : [...m, a, b]));
        setFlipped([]);
        setStreak((s) => s + 1);
        return;
      }
      setStreak(0);
      setTimeLeft((t) => Math.max(1, t - MISMATCH_PENALTY));
      flashPenalty();
      lockRef.current = true;
      flipBackRef.current = window.setTimeout(() => {
        setFlipped([]);
        lockRef.current = false;
        flipBackRef.current = null;
      }, FLIP_BACK_MS);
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

  const cardsDisabled = starting || Boolean(startError) || !playToken || status !== 'playing';
  const controlDisabled = starting || (!rewardLocked && !playToken) || status === 'countdown' || (rewardLocked && status === 'won');
  const cornerStyle = (position) => ({
    position: 'absolute',
    width: 12,
    height: 12,
    pointerEvents: 'none',
    borderColor: 'rgba(232,200,112,0.55)',
    borderStyle: 'solid',
    ...position,
  });

  if (!gameVisible || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <button
        type="button"
        ref={triggerRef}
        className="game-fab"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Play a game and get a discount"
        title="Play & win a discount"
        onClick={openDrawer}
      >
        <Gamepad2 size={22} aria-hidden="true" />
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

                <div style={{ paddingTop: 16 }}>
                  {/* Compact HUD: every stat in one slim luxury bar */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', maxWidth: 480, margin: '0 auto 12px' }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '6px 12px', borderRadius: 999,
                        border: `1px solid ${timeLeft <= 10 ? 'rgba(224,120,109,0.45)' : 'rgba(201,168,76,0.26)'}`,
                        background: 'rgba(201,168,76,0.05)',
                        fontSize: 10, letterSpacing: 2, textTransform: 'uppercase', color: 'var(--text3)',
                      }}>
                        Time <motion.strong
                          animate={timeLeft <= 10 && status === 'playing' ? { opacity: [1, 0.55, 1] } : { opacity: 1 }}
                          transition={{ duration: 0.7, repeat: timeLeft <= 10 && status === 'playing' ? Infinity : 0, ease: 'easeInOut' }}
                          style={{
                            color: timeLeft <= 5 ? '#e0786d' : timeLeft <= 10 ? '#e8c870' : 'var(--gold)',
                            fontSize: 13,
                          }}
                        >{timeLeft}s</motion.strong>
                      </span>
                      <span style={{
                        padding: '6px 12px', borderRadius: 999,
                        border: '1px solid rgba(201,168,76,0.2)',
                        fontSize: 10, letterSpacing: 2, textTransform: 'uppercase', color: 'var(--text3)',
                      }}>
                        Pairs <strong style={{ color: 'var(--gold)', fontSize: 13, marginLeft: 5 }}>{matched.length / 2}/6</strong>
                      </span>
                      {status === 'playing' && (
                        <span style={{ fontSize: 10, letterSpacing: 1.5, color: 'var(--text3)' }}>
                          {streak >= 2 ? <strong style={{ color: '#f6e2ad' }}>×{streak}</strong> : `${moves} moves`}
                        </span>
                      )}
                      {penalty && <strong style={{ fontSize: 11, color: '#e0786d' }}>−2s</strong>}
                    </div>
                    {status === 'idle' && (
                      <button
                        type="button"
                        className="outline-btn home-glass-btn"
                        onClick={playAgain}
                        disabled={controlDisabled}
                        style={{ padding: '9px 16px', minHeight: 38, fontSize: 10, letterSpacing: 1.5 }}
                      >
                        Start
                      </button>
                    )}
                  </div>

                  {/* The vault: a framed gold-lit table for the cards or the gift */}
                  <div style={{
                    position: 'relative',
                    maxWidth: 480,
                    margin: '0 auto',
                    padding: 'clamp(10px, 2.5vw, 16px)',
                    borderRadius: 14,
                    border: '1px solid rgba(201,168,76,0.2)',
                    background:
                      'radial-gradient(85% 65% at 50% 40%, rgba(201,168,76,0.09), rgba(201,168,76,0) 72%), linear-gradient(165deg, rgba(255,244,214,0.035), rgba(0,0,0,0.16))',
                    boxShadow: 'inset 0 1px 0 rgba(255,244,214,0.08), 0 18px 46px rgba(0,0,0,0.26)',
                  }}>
                    <span aria-hidden="true" style={cornerStyle({ top: 5, left: 5, borderWidth: '1px 0 0 1px' })} />
                    <span aria-hidden="true" style={cornerStyle({ top: 5, right: 5, borderWidth: '1px 1px 0 0' })} />
                    <span aria-hidden="true" style={cornerStyle({ bottom: 5, left: 5, borderWidth: '0 0 1px 1px' })} />
                    <span aria-hidden="true" style={cornerStyle({ bottom: 5, right: 5, borderWidth: '0 1px 1px 0' })} />

                    <div style={{ height: 2, background: 'rgba(201,168,76,0.12)', borderRadius: 2, overflow: 'hidden', marginBottom: 12 }} aria-hidden="true">
                      <div style={{
                        height: '100%',
                        width: `${status === 'won' ? 100 : (matched.length / deck.length) * 100}%`,
                        background: 'linear-gradient(90deg, #9c7734, #f6e2ad)',
                        transition: 'width 220ms ease',
                      }} />
                    </div>

                    {status === 'won' ? (
                      <div style={{ minHeight: 264, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
                        {!giftOpened ? (
                          <>
                            <motion.button
                              type="button"
                              aria-label="Open your gift"
                              onClick={() => setGiftOpened(true)}
                              whileHover={reduceMotion ? undefined : { y: -4 }}
                              whileTap={reduceMotion ? undefined : { scale: 0.96 }}
                              transition={{ duration: 0.2, ease: 'easeOut' }}
                              style={{
                                width: 148, height: 148,
                                border: 'none', background: 'transparent',
                                padding: 0, cursor: 'pointer',
                                filter: 'drop-shadow(0 12px 28px rgba(201,168,76,0.22))',
                              }}
                            >
                              <GiftBoxArt />
                            </motion.button>
                            <p style={{ margin: '8px 0 0', fontSize: 11, letterSpacing: 3, textTransform: 'uppercase', color: 'var(--gold-light)' }}>
                              Tap to open
                            </p>
                          </>
                        ) : (
                          <motion.div
                            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ duration: reduceMotion ? 0 : 0.28, ease: 'easeOut' }}
                            style={{ width: '100%' }}
                            aria-live="polite"
                          >
                            {claiming && <p style={{ fontSize: 12, color: 'var(--text2)' }}>Opening your gift…</p>}
                            {rewardCode && (
                              <>
                                <p style={{ margin: '0 0 4px', fontSize: 11, letterSpacing: 3, textTransform: 'uppercase', color: 'var(--text3)' }}>Your gift</p>
                                <p style={{ margin: '0 0 16px', fontFamily: 'Georgia, serif', fontSize: 34, color: '#f6e2ad', letterSpacing: 1 }}>
                                  {rewardValue != null
                                    ? (rewardType === 'fixed' ? `${rewardValue} EGP OFF` : `${rewardValue}% OFF`)
                                    : 'Discount unlocked'}
                                </p>
                                <div style={{
                                  display: 'inline-flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', justifyContent: 'center',
                                  border: '1px solid rgba(201,168,76,0.42)', borderRadius: 8,
                                  padding: '10px 14px', background: 'rgba(0,0,0,0.24)',
                                }}>
                                  <code style={{ fontSize: 15, letterSpacing: 2, color: 'var(--gold-light)' }}>{rewardCode}</code>
                                  <button type="button" onClick={copyCode} className="outline-btn home-glass-btn" style={{ padding: '7px 12px', minHeight: 34, fontSize: 10 }}>
                                    {copied ? 'Copied' : 'Copy'}
                                  </button>
                                </div>
                                <p style={{ margin: '12px 0 0', fontSize: 10, color: 'var(--text3)' }}>
                                  Single use at checkout · valid on any product
                                </p>
                              </>
                            )}
                            {!claiming && !rewardCode && claimError && (
                              <div>
                                <p style={{ fontSize: 12, color: '#d8b1a8', marginBottom: 10 }}>{claimError}</p>
                                <button type="button" className="outline-btn home-glass-btn" onClick={() => claimReward(playToken)} style={{ padding: '8px 14px', minHeight: 36, fontSize: 10 }}>Retry reward</button>
                              </div>
                            )}
                            {!claiming && !rewardCode && !claimError && !rewardAvailable && (
                              <p style={{ fontSize: 12, color: 'var(--gold-light)' }}>You won. Your reward will be announced soon.</p>
                            )}
                          </motion.div>
                        )}
                      </div>
                    ) : (
                      <div style={{ position: 'relative' }}>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 'clamp(7px, 1.8vw, 9px)' }}>
                          {deck.map((card, index) => {
                            const isOpen = flipped.includes(index) || matchedSet.has(index);
                            const isMatched = matchedSet.has(index);
                            const Art = card.Art;
                            return (
                              <motion.button
                                key={card.id}
                                type="button"
                                disabled={cardsDisabled || isMatched}
                                onClick={() => handleCardClick(index)}
                                whileHover={cardsDisabled || isMatched || reduceMotion ? undefined : { y: -2 }}
                                whileTap={cardsDisabled || isMatched ? undefined : { scale: 0.95 }}
                                animate={isMatched
                                  ? { boxShadow: ['0 0 0 rgba(201,168,76,0)', '0 0 20px rgba(201,168,76,0.42)', '0 0 10px rgba(201,168,76,0.2)'] }
                                  : { boxShadow: '0 0 0 rgba(201,168,76,0)' }}
                                transition={{ duration: 0.45, ease: 'easeOut' }}
                                aria-label={isOpen ? `Card ${index + 1}: ${card.label}` : `Hidden card ${index + 1}`}
                                aria-pressed={isOpen}
                                title={isOpen ? card.label : undefined}
                                style={{
                                  aspectRatio: '1 / 1',
                                  borderRadius: 8,
                                  border: `1px solid ${isMatched ? 'rgba(201,168,76,0.78)' : isOpen ? 'rgba(201,168,76,0.44)' : 'rgba(201,168,76,0.2)'}`,
                                  background: isOpen
                                    ? 'radial-gradient(circle at 50% 45%, rgba(201,168,76,0.15), rgba(20,18,16,0.5))'
                                    : 'rgba(255,255,255,0.025)',
                                  cursor: cardsDisabled ? 'default' : 'pointer',
                                  padding: 3,
                                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                                  transition: 'border-color 140ms ease, background 140ms ease',
                                  minHeight: 48,
                                }}
                              >
                                <span aria-hidden="true" style={{ display: 'block', width: '100%', height: '100%', opacity: isOpen ? 1 : 0.88 }}>
                                  {isOpen ? <Art /> : <GameCardBack />}
                                </span>
                              </motion.button>
                            );
                          })}
                        </div>

                        {status === 'countdown' && countdown > 0 && (
                          <motion.div
                            key={countdown}
                            aria-live="assertive"
                            initial={reduceMotion ? false : { opacity: 0 }}
                            animate={{ opacity: 1 }}
                            transition={{ duration: reduceMotion ? 0 : 0.3, ease: 'easeOut' }}
                            style={{
                              position: 'absolute', inset: 0, zIndex: 2,
                              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6,
                              background: 'rgba(12,11,10,0.62)', borderRadius: 8,
                            }}
                          >
                            <span style={{ fontSize: 10, letterSpacing: 3, textTransform: 'uppercase', color: 'rgba(212,175,97,0.8)' }}>Get ready</span>
                            <strong style={{ fontFamily: 'Georgia, serif', fontWeight: 400, fontSize: 44, lineHeight: 1, color: '#e8c870', textShadow: '0 0 14px rgba(201,168,76,0.22)' }}>{countdown}</strong>
                          </motion.div>
                        )}

                        {status === 'lost' && (
                          <motion.div
                            aria-live="polite"
                            initial={reduceMotion ? false : { opacity: 0 }}
                            animate={{ opacity: 1 }}
                            transition={{ duration: reduceMotion ? 0 : 0.2, ease: 'easeOut' }}
                            style={{
                              position: 'absolute', inset: 0, zIndex: 3,
                              borderRadius: 8, overflow: 'hidden',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}
                          >
                            <motion.div
                              aria-hidden="true"
                              initial={reduceMotion ? false : { y: '-100%' }}
                              animate={{ y: 0 }}
                              transition={{ duration: reduceMotion ? 0 : 0.55, ease: [0.22, 1, 0.36, 1] }}
                              style={{
                                position: 'absolute', inset: 0,
                                background:
                                  'linear-gradient(180deg, rgba(20,10,9,0.96) 0%, rgba(10,9,8,0.95) 55%, rgba(6,6,6,0.98) 100%)',
                                boxShadow: 'inset 0 -1px 0 rgba(201,168,76,0.22)',
                              }}
                            />
                            <motion.div
                              aria-hidden="true"
                              initial={reduceMotion ? false : { scaleX: 0, opacity: 0 }}
                              animate={{ scaleX: 1, opacity: 1 }}
                              transition={{ duration: reduceMotion ? 0 : 0.5, delay: reduceMotion ? 0 : 0.25, ease: 'easeOut' }}
                              style={{
                                position: 'absolute', left: '10%', right: '10%', top: '50%',
                                height: 1,
                                background: 'linear-gradient(90deg, transparent, rgba(224,120,109,0.7), transparent)',
                              }}
                            />
                            <div style={{ position: 'relative', width: '100%', textAlign: 'center', padding: '18px 16px' }}>
                              <motion.p
                                initial={reduceMotion ? false : { opacity: 0, y: -8, letterSpacing: '0.08em', paddingLeft: '0.08em' }}
                                animate={{ opacity: 1, y: 0, letterSpacing: '0.28em', paddingLeft: '0.28em' }}
                                transition={{ duration: reduceMotion ? 0 : 0.45, delay: reduceMotion ? 0 : 0.18, ease: 'easeOut' }}
                                style={{
                                  margin: 0,
                                  display: 'block',
                                  fontFamily: 'Georgia, serif',
                                  fontSize: 'clamp(30px, 8vw, 44px)',
                                  lineHeight: 1,
                                  fontWeight: 700,
                                  color: '#e0786d',
                                  textShadow: '0 0 30px rgba(224,120,109,0.18)',
                                  textTransform: 'uppercase',
                                }}
                              >
                                Wasted
                              </motion.p>
                              <motion.p
                                initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: reduceMotion ? 0 : 0.35, delay: reduceMotion ? 0 : 0.42, ease: 'easeOut' }}
                                style={{
                                  margin: '14px 0 0',
                                  display: 'block',
                                  fontSize: 11,
                                  letterSpacing: 4,
                                  paddingLeft: 4,
                                  textTransform: 'uppercase',
                                  color: 'var(--text3)',
                                }}
                              >
                                Time out
                              </motion.p>
                              <motion.div
                                initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: reduceMotion ? 0 : 0.35, delay: reduceMotion ? 0 : 0.62, ease: 'easeOut' }}
                              >
                                <button
                                  type="button"
                                  className="outline-btn home-glass-btn"
                                  onClick={playAgain}
                                  disabled={starting}
                                  style={{ marginTop: 18, padding: '10px 20px', minHeight: 40, fontSize: 10, letterSpacing: 1.8 }}
                                >
                                  Play again
                                </button>
                              </motion.div>
                            </div>
                          </motion.div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Minimal status line — no long instructions or disclaimers */}
                  <div style={{ minHeight: 48, marginTop: 12, textAlign: 'center' }} aria-live="polite">
                    {starting && <p style={{ fontSize: 11, color: 'var(--text3)' }}>Preparing…</p>}
                    {startError && (
                      <div>
                        <p style={{ fontSize: 11, color: '#d8b1a8', marginBottom: 6 }}>{startError}</p>
                        <button type="button" className="outline-btn home-glass-btn" onClick={playAgain} style={{ padding: '7px 12px', minHeight: 32, fontSize: 10 }}>Retry</button>
                      </div>
                    )}
                    {!starting && !startError && status === 'idle' && <p style={{ fontSize: 11, color: 'var(--text3)' }}>Press Start · 3‑2‑1 · 35 seconds</p>}
                    {!starting && !startError && status === 'lost' && <p style={{ margin: 0, fontSize: 11, color: 'var(--text3)' }}>The clock ran out.</p>}
                    {rewardLocked && <p style={{ fontSize: 11, color: 'var(--text3)' }}>Use this discount in your order first — then you can play again for a new one.</p>}
                  </div>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>,
    document.body
  );
}
