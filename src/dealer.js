// The dealer: runs rounds on its own, like a casino table.
//
//   betting   "Place your bets"           at least BET_OPEN_MS
//   lastbets  ball launched, bets still open   random LAST_BETS_MIN_MS..LAST_BETS_MAX_MS
//   closed    "No more bets", ball drops  DROP_MS          (outcome drawn at the call)
//   result    number announced, marker on it, losers swept, winners paid   RESULT_MS
//   -> marker lifted, next round opens (betting)
//
// The outcome is drawn with spinWheel() at the moment betting closes and is saved before
// any animation runs; it never depends on the bets, the balance or past results.

import { spinWheel, secureRandomBetween } from './rng.js';
import { closeBets, settleRound, openNextRound } from './game.js';

export const TIMING = Object.freeze({
  BET_OPEN_MS: 10_000,
  LAST_BETS_MIN_MS: 4_000,
  LAST_BETS_MAX_MS: 12_000,
  DROP_MS: 3_000,
  MANUAL_DROP_MS: 4_500, // manual spins launch and drop in one go, so the ball needs longer
  RESULT_MS: 7_000, // the dealer sweeps losing chips, pays the winners, then lifts the marker
});

const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

/**
 * @param {object} opts
 * @param {() => object} opts.getState
 * @param {(s: object) => void} opts.setState   must persist synchronously
 * @param {(phase: object) => void} [opts.onPhase]
 * @param {object} [opts.clock]
 * @param {() => number} [opts.drawOutcome]
 * @param {(min: number, max: number) => number} [opts.randomDelay]
 * @param {object} [opts.timing]
 */
export function createDealer({
  getState,
  setState,
  onPhase = () => {},
  clock = realClock,
  drawOutcome = () => spinWheel(),
  randomDelay = (min, max) => secureRandomBetween(min, max),
  timing = TIMING,
  mode: initialMode = 'live',
}) {
  let mode = initialMode === 'manual' ? 'manual' : 'live';
  let phase = { name: 'idle', startedAt: clock.now(), endsAt: null };
  let timer = null;
  let paused = null; // { name, remaining }
  let running = false;

  function enter(name, durationMs, next, extra = {}) {
    const now = clock.now();
    phase = { name, startedAt: now, endsAt: durationMs == null ? null : now + durationMs, ...extra };
    onPhase(phase);
    if (durationMs != null) schedule(durationMs, next);
  }

  function schedule(ms, fn) {
    clock.clearTimeout(timer);
    timer = clock.setTimeout(() => {
      timer = null;
      fn();
    }, ms);
  }

  // Each phase handler and what follows it.
  function startBetting() {
    if (mode === 'manual') {
      // Manual mode: the table stays open until the player presses Spin.
      enter('betting', null, null, { manual: true });
      return;
    }
    // The ball is launched after the minimum open time; the player is not shown when.
    enter('betting', timing.BET_OPEN_MS, launchBall);
  }

  function launchBall() {
    const callAfter = randomDelay(timing.LAST_BETS_MIN_MS, timing.LAST_BETS_MAX_MS);
    enter('lastbets', callAfter, callNoMoreBets);
  }

  function callNoMoreBets(manual = false) {
    const outcome = drawOutcome();
    setState(closeBets(getState(), outcome));
    enter('closed', manual ? timing.MANUAL_DROP_MS : timing.DROP_MS, announce, { outcome, manual });
  }

  function announce() {
    const settled = settleRound(getState());
    setState(settled);
    enter('result', timing.RESULT_MS, liftMarker, { outcome: settled.round.outcome });
  }

  function liftMarker() {
    setState(openNextRound(getState()));
    startBetting();
  }

  return {
    get phase() {
      return phase;
    },
    get paused() {
      return paused !== null;
    },

    /** Starts (or resumes after a reload) from whatever the saved state says. */
    start() {
      running = true;
      const s = getState();
      if (s.round.status === 'closed') {
        // Reloaded while the ball was dropping: the outcome was already drawn and saved.
        enter('closed', timing.DROP_MS, announce, { outcome: s.round.outcome });
      } else if (s.round.status === 'settled') {
        enter('result', timing.RESULT_MS, liftMarker, { outcome: s.round.outcome });
      } else {
        startBetting();
      }
    },

    stop() {
      running = false;
      clock.clearTimeout(timer);
      timer = null;
      paused = null;
    },

    /** Freezes the open betting window (e.g. tab hidden). A ball already dropping is not paused. */
    pause() {
      if (!running || paused || phase.endsAt == null || (phase.name !== 'betting' && phase.name !== 'lastbets')) return false;
      clock.clearTimeout(timer);
      timer = null;
      const elapsed = clock.now() - phase.startedAt;
      const total = phase.endsAt - phase.startedAt;
      paused = { name: phase.name, remaining: Math.max(0, total - elapsed) };
      return true;
    },

    resume() {
      if (!paused) return false;
      const { name, remaining } = paused;
      paused = null;
      const now = clock.now();
      phase = { ...phase, startedAt: now, endsAt: now + remaining };
      onPhase(phase);
      schedule(remaining, name === 'betting' ? launchBall : callNoMoreBets);
      return true;
    },

    get acceptingBets() {
      return phase.name === 'betting' || phase.name === 'lastbets';
    },

    get mode() {
      return mode;
    },

    /** Manual mode: the player spins. Bets close at once and the outcome is drawn now. */
    spin() {
      if (!running || mode !== 'manual' || phase.name !== 'betting') return false;
      clock.clearTimeout(timer);
      timer = null;
      callNoMoreBets(true);
      return true;
    },

    /** Switches between 'live' and 'manual'; only while the table is open and no ball is in play. */
    setMode(next) {
      if (next !== 'live' && next !== 'manual') return false;
      if (next === mode) return true;
      if (running && phase.name !== 'betting') return false;
      mode = next;
      paused = null;
      clock.clearTimeout(timer); // drop the live betting timer, if any
      timer = null;
      if (running) startBetting();
      return true;
    },
  };
}
