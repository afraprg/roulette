// Pure game state: balance, bets on the table, rounds and settlement.
// Every function returns a new state object and never mutates its input.
//
// Money model (as at a real table):
//   balance  = chips in front of the player (not on the layout)
//   layout   = chips on the layout, betId -> stake
// Placing a chip moves it from balance to the layout. At settlement losing stakes go to
// the house, winnings are paid to the balance and winning stakes stay on the layout
// ("winners ride") until the player moves them.

import { isValidBetId } from './bets.js';
import { settle } from './payout.js';
import { assertPocket } from './wheel.js';
import { expandAnnounced } from './announced.js';

export const CHIP_VALUES = Object.freeze([1, 5, 10, 25, 50]);
export const MIN_START = 2;
export const MAX_START = 5000;
export const DEFAULT_START = 100;
export const HISTORY_LIMIT = 50;
export const DEFAULT_SETTINGS = Object.freeze({ ride: true, mode: 'live' });

export class GameError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Validates a starting balance typed by the player. Returns an error message or null. */
export function validateStartingBalance(value) {
  const text = String(value ?? '').trim();
  if (text === '') return 'Enter an amount.';
  if (!/^\d+$/.test(text)) return 'Use whole euros only (no decimals or symbols).';
  const n = Number(text);
  if (n < MIN_START) return `The minimum starting balance is €${MIN_START}.`;
  if (n > MAX_START) return `The maximum starting balance is €${MAX_START.toLocaleString('en-US')}.`;
  return null;
}

export function newGame(startingBalance = DEFAULT_START) {
  const err = validateStartingBalance(startingBalance);
  if (err) throw new GameError('bad-start', err);
  const start = Number(startingBalance);
  return {
    version: 1,
    startingBalance: start,
    balance: start,
    layout: {},
    chipLog: [],
    lastRoundLayout: null,
    round: { id: 1, status: 'open', outcome: null },
    history: [],
    lastResult: null,
    totalNet: 0,
    roundsPlayed: 0,
    settings: { ...DEFAULT_SETTINGS },
  };
}

/** Player preferences: ride (keep winning stakes on the layout) and mode ('live' | 'manual'). */
export function setSetting(state, key, value) {
  if (key === 'ride' && typeof value === 'boolean') return { ...state, settings: { ...settingsOf(state), ride: value } };
  if (key === 'mode' && (value === 'live' || value === 'manual')) return { ...state, settings: { ...settingsOf(state), mode: value } };
  throw new GameError('bad-setting', `Invalid setting ${key}=${value}`);
}

export function settingsOf(state) {
  return { ...DEFAULT_SETTINGS, ...(state.settings ?? {}) };
}

export function tableTotal(state) {
  return Object.values(state.layout).reduce((a, b) => a + b, 0);
}

export function isBankrupt(state) {
  return state.round.status === 'open' && state.balance === 0 && tableTotal(state) === 0;
}

function requireOpen(state) {
  if (state.round.status !== 'open') throw new GameError('bets-closed', 'No more bets.');
}

export function placeChip(state, betId, amount) {
  requireOpen(state);
  if (!isValidBetId(betId)) throw new GameError('bad-bet', `Unknown bet ${betId}`);
  if (!CHIP_VALUES.includes(amount)) throw new GameError('bad-chip', `Invalid chip €${amount}`);
  if (amount > state.balance) throw new GameError('insufficient', 'Not enough balance for that chip.');
  return {
    ...state,
    balance: state.balance - amount,
    layout: { ...state.layout, [betId]: (state.layout[betId] ?? 0) + amount },
    chipLog: [...state.chipLog, { betId, amount }],
  };
}

/**
 * Places a racetrack (announced) bet: all of its chips at once, `unit` euros per chip unit.
 * Either every chip is placed or none (if the balance can't cover the whole bet).
 */
export function placeAnnounced(state, key, unit, opts = {}) {
  requireOpen(state);
  if (!CHIP_VALUES.includes(unit)) throw new GameError('bad-chip', `Invalid chip €${unit}`);
  let bet;
  try {
    bet = expandAnnounced(key, opts);
  } catch (e) {
    throw new GameError('bad-bet', e.message);
  }
  const total = bet.units * unit;
  if (total > state.balance) {
    throw new GameError('insufficient', `${bet.label} needs €${total} (${bet.units} × €${unit}), balance is €${state.balance}.`);
  }
  const layout = { ...state.layout };
  const items = bet.chips.map((c) => ({ betId: c.betId, amount: c.units * unit }));
  for (const it of items) layout[it.betId] = (layout[it.betId] ?? 0) + it.amount;
  return {
    ...state,
    balance: state.balance - total,
    layout,
    chipLog: [...state.chipLog, { group: bet.label, items }],
  };
}

const entryItems = (e) => (e.items ? e.items : [e]);

/** Removes the last chip (or the whole last racetrack bet) placed in this betting window. */
export function undo(state) {
  requireOpen(state);
  if (state.chipLog.length === 0) return state;
  const last = state.chipLog[state.chipLog.length - 1];
  const layout = { ...state.layout };
  let refund = 0;
  for (const it of entryItems(last)) {
    layout[it.betId] -= it.amount;
    refund += it.amount;
    if (layout[it.betId] <= 0) delete layout[it.betId];
  }
  return { ...state, balance: state.balance + refund, layout, chipLog: state.chipLog.slice(0, -1) };
}

/** Returns every chip on the layout (riding winners included) to the balance. */
export function clearBets(state) {
  requireOpen(state);
  return { ...state, balance: state.balance + tableTotal(state), layout: {}, chipLog: [] };
}

/** How much more money Repeat would need to restore last round's layout. */
export function repeatCost(state) {
  if (!state.lastRoundLayout) return 0;
  let need = 0;
  for (const [id, amt] of Object.entries(state.lastRoundLayout)) {
    need += Math.max(0, amt - (state.layout[id] ?? 0));
  }
  return need;
}

/** Tops the layout up to last round's bets. */
export function repeatBets(state) {
  requireOpen(state);
  if (!state.lastRoundLayout) throw new GameError('no-repeat', 'No previous bets to repeat.');
  const need = repeatCost(state);
  if (need === 0) return state;
  if (need > state.balance) throw new GameError('insufficient', `Repeat needs €${need}, balance is €${state.balance}.`);
  const layout = { ...state.layout };
  const chipLog = [...state.chipLog];
  for (const [id, amt] of Object.entries(state.lastRoundLayout)) {
    const add = amt - (layout[id] ?? 0);
    if (add > 0) {
      layout[id] = amt;
      chipLog.push({ betId: id, amount: add });
    }
  }
  return { ...state, balance: state.balance - need, layout, chipLog };
}

/** "No more bets": freezes the layout and records the drawn outcome for this round. */
export function closeBets(state, outcome) {
  requireOpen(state);
  assertPocket(outcome);
  return { ...state, round: { ...state.round, status: 'closed', outcome } };
}

/**
 * Settles the closed round exactly once. Calling it again (or on an open round) returns
 * the state unchanged, so a payout can never be applied twice.
 */
export function settleRound(state) {
  if (state.round.status !== 'closed') return state;
  const outcome = state.round.outcome;
  const result = settle(state.layout, outcome);
  const ride = settingsOf(state).ride;
  const riding = {};
  if (ride) for (const line of result.lines) if (line.won) riding[line.betId] = line.stake;
  const hadBets = result.lines.length > 0;
  return {
    ...state,
    // Winnings are always paid; winning stakes either stay on the layout (ride) or come back.
    balance: state.balance + result.totalWinnings + (ride ? 0 : result.winningStake),
    layout: riding,
    chipLog: [],
    lastRoundLayout: hadBets ? { ...state.layout } : state.lastRoundLayout,
    round: { ...state.round, status: 'settled' },
    history: [outcome, ...state.history].slice(0, HISTORY_LIMIT),
    lastResult: { roundId: state.round.id, outcome, rode: ride, ...result },
    totalNet: state.totalNet + result.net,
    roundsPlayed: state.roundsPlayed + 1,
  };
}

/** Lifts the marker: the next round opens for betting. */
export function openNextRound(state) {
  if (state.round.status !== 'settled') return state;
  return { ...state, chipLog: [], round: { id: state.round.id + 1, status: 'open', outcome: null } };
}

/** Sanity check used by tests and the validator: money is never created or lost. */
export function moneyIsConserved(state) {
  return state.balance + tableTotal(state) === state.startingBalance + state.totalNet && state.balance >= 0;
}

/** Restores a saved state, or returns null if it is missing or malformed. */
export function restore(saved) {
  try {
    if (!saved || saved.version !== 1) return null;
    const s = saved;
    const okNum = (x) => Number.isInteger(x) && x >= 0;
    if (!okNum(s.balance) || !okNum(s.startingBalance) || !okNum(s.round?.id)) return null;
    if (!['open', 'closed', 'settled'].includes(s.round.status)) return null;
    if (s.round.status !== 'open') assertPocket(s.round.outcome);
    for (const [id, amt] of Object.entries(s.layout ?? {})) {
      if (!isValidBetId(id) || !Number.isInteger(amt) || amt <= 0) return null;
    }
    if (!Array.isArray(s.history) || !Array.isArray(s.chipLog)) return null;
    for (const n of s.history) assertPocket(n);
    // Undo entries may never refund more than is actually on each bet.
    const logged = {};
    for (const e of s.chipLog) {
      for (const it of entryItems(e)) {
        if (!isValidBetId(it.betId) || !Number.isInteger(it.amount) || it.amount <= 0) return null;
        logged[it.betId] = (logged[it.betId] ?? 0) + it.amount;
      }
    }
    for (const [id, amt] of Object.entries(logged)) if (amt > (s.layout[id] ?? 0)) return null;
    if (s.settings !== undefined) {
      const st = s.settings;
      if (typeof st !== 'object' || (st.ride !== undefined && typeof st.ride !== 'boolean')
        || (st.mode !== undefined && st.mode !== 'live' && st.mode !== 'manual')) return null;
    }
    if (!moneyIsConserved(s)) return null;
    return { ...s, settings: settingsOf(s) };
  } catch {
    return null;
  }
}
