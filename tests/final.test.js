// Final-implementation tests: racetrack combinations, mode switching in every phase,
// crash/refresh recovery, and the multi-tab lock under races.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandAnnounced, NEIGHBOUR_RANGE } from '../src/announced.js';
import { newGame, placeChip, placeAnnounced, closeBets, settleRound, openNextRound, setSetting, tableTotal, moneyIsConserved, restore, CHIP_VALUES } from '../src/game.js';
import { settle } from '../src/payout.js';
import { createDealer, TIMING } from '../src/dealer.js';
import { WHEEL_ORDER } from '../src/wheel.js';
import { TRACK, buildTrack } from '../src/ui/racetrack.js';

// ---------------------------------------------------------------- independent rulebook model

// Each call bet written out from the rulebook as [numbers covered, units], without bets.js.
const RULEBOOK_CALLS = {
  voisins: [[[0, 2, 3], 2], [[4, 7], 1], [[12, 15], 1], [[18, 21], 1], [[19, 22], 1], [[32, 35], 1], [[25, 26, 28, 29], 2]],
  tiers: [[[5, 8], 1], [[10, 11], 1], [[13, 16], 1], [[23, 24], 1], [[27, 30], 1], [[33, 36], 1]],
  orphelins: [[[1], 1], [[6, 9], 1], [[14, 17], 1], [[17, 20], 1], [[31, 34], 1]],
  jeuzero: [[[0, 3], 1], [[12, 15], 1], [[26], 1], [[32, 35], 1]],
};
function neighboursFromWheel(n, k) {
  const i = WHEEL_ORDER.indexOf(n);
  const out = [];
  for (let d = -k; d <= k; d++) out.push([[WHEEL_ORDER[(i + d + 37) % 37]], 1]);
  return out;
}
/** Return (stake + winnings) of a list of [numbers, units] chips at `unit` euros, when `n` wins. */
const rulebookReturn = (chips, unit, n) => chips.reduce((s, [nums, u]) => s + (nums.includes(n) ? u * unit * (36 / nums.length) : 0), 0);
const stakeOf = (chips, unit) => chips.reduce((s, [, u]) => s + u * unit, 0);

function callsList() {
  const list = Object.entries(RULEBOOK_CALLS).map(([k, chips]) => ({ key: k, opts: {}, chips }));
  for (let n = 0; n <= 36; n++) {
    for (let c = NEIGHBOUR_RANGE.min; c <= NEIGHBOUR_RANGE.max; c++) {
      list.push({ key: 'neighbours', opts: { number: n, count: c }, chips: neighboursFromWheel(n, c) });
    }
  }
  return list; // 4 sector bets + 37 * 4 neighbour bets = 152
}

test('every racetrack bet x every chip value x every pocket pays the rulebook amount', () => {
  let checks = 0;
  for (const call of callsList()) {
    for (const unit of CHIP_VALUES) {
      let s = newGame();
      s = { ...s, balance: 100000, startingBalance: 100000 }; // room for €50 units
      s = placeAnnounced(s, call.key, unit, call.opts);
      assert.equal(tableTotal(s), stakeOf(call.chips, unit), `${call.key} ${JSON.stringify(call.opts)} stake`);
      for (let n = 0; n <= 36; n++) {
        const r = settle(s.layout, n);
        assert.equal(r.totalWinnings + r.winningStake, rulebookReturn(call.chips, unit, n), `${call.key} ${JSON.stringify(call.opts)} €${unit} on ${n}`);
        checks++;
      }
    }
  }
  assert.equal(checks, 152 * 5 * 37);
});

test('every pair of sector bets, placed together, settles as the sum of its parts', () => {
  const keys = Object.keys(RULEBOOK_CALLS);
  for (const a of keys) {
    for (const b of keys) {
      let s = placeAnnounced(placeAnnounced(newGame(), a, 1), b, 1);
      for (let n = 0; n <= 36; n++) {
        const r = settle(s.layout, n);
        const expected = rulebookReturn(RULEBOOK_CALLS[a], 1, n) + rulebookReturn(RULEBOOK_CALLS[b], 1, n);
        assert.equal(r.totalWinnings + r.winningStake, expected, `${a}+${b} on ${n}`);
      }
      // Combined with ordinary bets on the same numbers.
      s = placeChip(placeChip(s, 'straight:0', 1), 'red', 5);
      const r0 = settle(s.layout, 0);
      assert.equal(r0.totalWinnings + r0.winningStake, rulebookReturn(RULEBOOK_CALLS[a], 1, 0) + rulebookReturn(RULEBOOK_CALLS[b], 1, 0) + 36);
    }
  }
});

test('racetrack layout: every number once, in clockwise wheel order', () => {
  const ring = [...TRACK.top, ...TRACK.right, ...[...TRACK.bottom].reverse(), ...[...TRACK.left].reverse()];
  assert.equal(ring.length, 37);
  const i = WHEEL_ORDER.indexOf(ring[0]);
  ring.forEach((n, k) => assert.equal(n, WHEEL_ORDER[(i + k) % 37], `position ${k}`));
  for (const o of ['horizontal', 'vertical']) {
    const t = buildTrack(o);
    assert.equal(t.cells.length, 37);
    assert.equal(new Set(t.cells.map((c) => c.n)).size, 37);
    assert.equal(t.sectors.length, 4);
  }
});

test('ride off with racetrack bets returns winning stakes to the balance', () => {
  let s = setSetting(placeAnnounced(newGame(), 'jeuzero', 5), 'ride', false);
  s = settleRound(closeBets(s, 26));
  assert.deepEqual(s.layout, {});
  assert.equal(s.balance, 100 - 20 + 180); // straight 26: 5 * 36
  assert.ok(moneyIsConserved(s));
});

// ---------------------------------------------------------------- dealer: modes in every phase

function fakeClock() {
  let now = 0;
  let timers = [];
  return {
    now: () => now,
    setTimeout(fn, ms) { const t = { fn, at: now + ms }; timers.push(t); return t; },
    clearTimeout(t) { timers = timers.filter((x) => x !== t); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.fn();
      }
      now = end;
    },
    pending: () => timers.length,
  };
}

function rig(mode = 'live') {
  const clock = fakeClock();
  let state = newGame();
  let draws = 0;
  const dealer = createDealer({
    getState: () => state, setState: (s) => { state = s; }, clock, mode,
    drawOutcome: () => { draws++; return 7; }, randomDelay: () => 5000,
  });
  return { clock, dealer, get state() { return state; }, get draws() { return draws; } };
}

test('mode switching is allowed only in the open betting phase, in both directions', () => {
  const r = rig('live');
  r.dealer.start();
  // live / betting -> manual: allowed, live timer cancelled
  assert.ok(r.dealer.setMode('manual'));
  r.clock.advance(120_000);
  assert.equal(r.dealer.phase.name, 'betting');
  assert.equal(r.draws, 0);
  // manual / betting -> live: allowed, timer starts again
  assert.ok(r.dealer.setMode('live'));
  r.clock.advance(TIMING.BET_OPEN_MS);
  assert.equal(r.dealer.phase.name, 'lastbets');
  assert.equal(r.dealer.setMode('manual'), false, 'lastbets: refused');
  r.clock.advance(5000);
  assert.equal(r.dealer.phase.name, 'closed');
  assert.equal(r.dealer.setMode('manual'), false, 'closed: refused');
  r.clock.advance(TIMING.DROP_MS);
  assert.equal(r.dealer.phase.name, 'result');
  assert.equal(r.dealer.setMode('manual'), false, 'result: refused');
  assert.equal(r.draws, 1, 'one outcome per round regardless of switching attempts');
  r.clock.advance(TIMING.RESULT_MS);
  assert.equal(r.dealer.phase.name, 'betting');
  assert.ok(r.dealer.setMode('manual'));
  assert.equal(r.clock.pending(), 0, 'no stray timers in manual betting');
  assert.ok(r.dealer.spin());
  assert.equal(r.dealer.setMode('live'), false, 'manual closed: refused');
  r.clock.advance(TIMING.MANUAL_DROP_MS);
  assert.equal(r.dealer.setMode('live'), false, 'manual result: refused');
  r.clock.advance(TIMING.RESULT_MS);
  assert.equal(r.dealer.phase.name, 'betting');
  assert.equal(r.dealer.mode, 'manual');
  assert.equal(r.draws, 2);
});

test('spamming Spin or switching mode mid-round never draws a second outcome', () => {
  const r = rig('manual');
  r.dealer.start();
  for (let i = 0; i < 50; i++) r.dealer.spin();
  for (let i = 0; i < 50; i++) r.dealer.setMode(i % 2 ? 'live' : 'manual');
  r.clock.advance(TIMING.MANUAL_DROP_MS + TIMING.RESULT_MS);
  assert.equal(r.draws, 1);
  assert.equal(r.state.roundsPlayed, 1);
});

// ---------------------------------------------------------------- refresh / close / crash recovery

function reloadAt(phaseName, mode) {
  // Play until `phaseName`, then "close the browser": keep only the persisted JSON.
  const r = rig(mode);
  let saved = null;
  const clock = r.clock;
  let state = placeChip(newGame(), 'straight:7', 1);
  const dealer = createDealer({
    getState: () => state, setState: (s) => { state = s; saved = JSON.stringify(s); }, clock, mode,
    drawOutcome: () => 7, randomDelay: () => 5000,
  });
  saved = JSON.stringify(state);
  dealer.start();
  if (mode === 'manual') dealer.spin(); else clock.advance(TIMING.BET_OPEN_MS + 5000);
  if (phaseName === 'result') clock.advance(mode === 'manual' ? TIMING.MANUAL_DROP_MS : TIMING.DROP_MS);
  assert.equal(dealer.phase.name, phaseName);
  dealer.stop(); // tab closed / crashed
  // New tab: restore and run with a dealer whose RNG would give a *different* number.
  let restored = restore(JSON.parse(saved));
  let draws = 0;
  const clock2 = fakeClock();
  const d2 = createDealer({ getState: () => restored, setState: (s) => { restored = s; }, clock: clock2, mode, drawOutcome: () => { draws++; return 13; } });
  d2.start();
  clock2.advance(TIMING.MANUAL_DROP_MS + TIMING.RESULT_MS + 10);
  return { restored, draws };
}

for (const mode of ['live', 'manual']) {
  for (const at of ['closed', 'result']) {
    test(`${mode}: closing the browser during "${at}" keeps the same outcome and pays once`, () => {
      const { restored, draws } = reloadAt(at, mode);
      assert.equal(draws, 0, 'no second outcome drawn');
      assert.equal(restored.history[0], 7);
      assert.equal(restored.history.length, 1);
      assert.equal(restored.roundsPlayed, 1);
      assert.equal(restored.balance, 99 + 35);
      assert.ok(moneyIsConserved(restored));
    });
  }
}

// ---------------------------------------------------------------- multi-tab lock

function fakeBrowser() {
  const data = new Map();
  const tabs = [];
  const storage = {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem(k, v) {
      const old = data.get(k);
      data.set(k, String(v));
      // The browser fires 'storage' in every *other* tab; delivery order is not guaranteed.
      for (const t of tabs) if (t !== current) t.queue.push({ key: k, oldValue: old ?? null, newValue: String(v) });
    },
    removeItem: (k) => data.delete(k),
  };
  let current = null;
  return {
    storage,
    tab() {
      const t = { listeners: [], queue: [] };
      tabs.push(t);
      return t;
    },
    as(t, fn) { current = t; try { return fn(); } finally { current = null; } },
    deliver(t, reverse = false) {
      const q = reverse ? t.queue.reverse() : t.queue;
      t.queue = [];
      for (const e of q) for (const l of t.listeners) l(e);
    },
  };
}

test('multi-tab lock: simultaneous claims leave exactly one owner, even with reordered events', async () => {
  const fb = fakeBrowser();
  globalThis.localStorage = fb.storage;
  const storageMod = await import('../src/storage.js');
  const A = fb.tab();
  const B = fb.tab();
  const lost = { A: 0, B: 0 };
  // Register listeners the way watchTable does, per tab.
  const reg = (t, id, name) => {
    globalThis.addEventListener = (type, fn) => t.listeners.push(fn);
    storageMod.watchTable(id, () => { lost[name]++; });
  };
  reg(A, 'tab-a', 'A');
  reg(B, 'tab-b', 'B');
  // Both claim "at the same time": A writes first, then B; events delivered late and reversed.
  fb.as(A, () => storageMod.claimTable('tab-a'));
  fb.as(B, () => storageMod.claimTable('tab-b'));
  fb.deliver(A, true);
  fb.deliver(B, true);
  assert.equal(lost.A, 1, 'A lost the race and locks');
  assert.equal(lost.B, 0, 'B (final owner) keeps playing');
  assert.equal(storageMod.ownsTable('tab-b'), true);
  assert.equal(storageMod.ownsTable('tab-a'), false);
  // A loser never overwrites the save, even if it tries before its event arrives.
  fb.as(B, () => storageMod.saveGame(newGame(), 'tab-b'));
  const before = fb.storage.getItem('roulette.game.v1');
  fb.as(A, () => storageMod.saveGame({ ...newGame(), balance: 999999 }, 'tab-a'));
  assert.equal(fb.storage.getItem('roulette.game.v1'), before);
  // Ownership transfer back ("Play here instead") and a crashed owner (no events ever fire).
  fb.as(A, () => storageMod.claimTable('tab-a'));
  fb.deliver(B);
  assert.equal(lost.B, 1);
  assert.equal(storageMod.ownsTable('tab-a'), true);
  const C = fb.tab(); // A crashes; a new tab C can always take over
  fb.as(C, () => storageMod.claimTable('tab-c'));
  assert.equal(storageMod.ownsTable('tab-c'), true);
  delete globalThis.localStorage;
  delete globalThis.addEventListener;
});

test('a dealer in a tab that lost ownership cannot settle or redraw for the new owner', () => {
  // Tab A drew outcome 7 and saved "closed"; tab B takes over from the save before A settles.
  let shared = JSON.stringify(closeBets(placeChip(newGame(), 'straight:7', 1), 7));
  let aOwns = true;
  let aState = JSON.parse(shared);
  const aSet = (s) => { if (aOwns) { aState = s; shared = JSON.stringify(s); } }; // app.setState refuses when not owner
  aOwns = false; // B claimed
  let bState = restore(JSON.parse(shared));
  const clock = fakeClock();
  let draws = 0;
  const b = createDealer({ getState: () => bState, setState: (s) => { bState = s; shared = JSON.stringify(s); }, clock, drawOutcome: () => { draws++; return 1; } });
  b.start();
  aSet(settleRound(aState)); // A's late timer fires: ignored
  clock.advance(TIMING.DROP_MS + 1);
  assert.equal(draws, 0);
  assert.equal(JSON.parse(shared).roundsPlayed, 1);
  assert.equal(JSON.parse(shared).balance, 99 + 35);
});
