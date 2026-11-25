// Browser persistence (localStorage). Everything stays on the player's device.

import { restore } from './game.js';

const KEY = 'roulette.game.v1';
const OWNER_KEY = 'roulette.owner.v1';

function store() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage blocked (private mode, sandbox): play without persistence
  }
}

export function loadGame() {
  const s = store();
  if (!s) return null;
  try {
    return restore(JSON.parse(s.getItem(KEY)));
  } catch {
    return null;
  }
}

/**
 * Only one tab may run the table. Two tabs playing the same saved game would each settle
 * rounds and overwrite each other's balance, so a tab writes only while it owns the table.
 */
export function claimTable(tabId) {
  const s = store();
  if (s) s.setItem(OWNER_KEY, tabId);
}

export function ownsTable(tabId) {
  const s = store();
  return !s || s.getItem(OWNER_KEY) === tabId;
}

/** Calls `onLost` when another tab claims the table. */
export function watchTable(tabId, onLost) {
  globalThis.addEventListener?.('storage', (e) => {
    // Read the *current* owner rather than e.newValue: if two tabs claim at the same moment,
    // events can arrive out of order, and only the tab that lost the final write should lock.
    if ((e.key === OWNER_KEY || e.key === null) && !ownsTable(tabId)) onLost();
  });
}

export function saveGame(state, tabId) {
  const s = store();
  if (!s) return;
  if (tabId && !ownsTable(tabId)) return; // another tab took over: never overwrite its game
  try {
    s.setItem(KEY, JSON.stringify(state));
  } catch {
    /* quota or blocked storage: the game keeps running in memory */
  }
}

export function clearSavedGame() {
  const s = store();
  if (s) s.removeItem(KEY);
}
