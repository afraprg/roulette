// Tests added in the final audit: racetrack bets, the ride option, manual mode,
// the visual ball position, and save tampering.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expandAnnounced, ANNOUNCED, SECTORS } from '../src/announced.js';
import {
  newGame, placeChip, placeAnnounced, undo, closeBets, settleRound, openNextRound, setSetting,
  tableTotal, moneyIsConserved, restore,
} from '../src/game.js';
import { settle } from '../src/payout.js';
import { WHEEL_ORDER } from '../src/wheel.js';
import { pocketAt, dropTarget, easeOut, STEP } from '../src/ui/wheelMath.js';
import { createDealer, TIMING } from '../src/dealer.js';
import { secureRandomInt } from '../src/rng.js';

// ---------------------------------------------------------------- racetrack

function sectorFromWheel(from, to) {
  // Consecutive pockets clockwise from `from` to `to` on the real wheel.
  const i = WHEEL_ORDER.indexOf(from);
  const out = [];
  for (let k = 0; ; k++) {
    const n = WHEEL_ORDER[(i + k) % 37];
    out.push(n);
    if (n === to) return out;
  }
}

test('racetrack sectors are contiguous arcs of the wheel', () => {
  assert.deepEqual(SECTORS.voisins, sectorFromWheel(22, 25));
  assert.deepEqual(SECTORS.tiers, sectorFromWheel(27, 33));
  assert.deepEqual(SECTORS.jeuzero, sectorFromWheel(12, 15));
  const all = [...SECTORS.voisins, ...SECTORS.tiers, ...SECTORS.orphelins].sort((a, b) => a - b);
  assert.deepEqual(all, Array.from({ length: 37 }, (_, i) => i), 'Voisins + Tiers + Orphelins = whole wheel');
  for (const k of ['voisins', 'tiers', 'orphelins', 'jeuzero']) {
    assert.deepEqual(expandAnnounced(k).numbers, [...SECTORS[k]].sort((a, b) => a - b), k);
  }
});

test('racetrack chip counts match the rulebook', () => {
  assert.equal(expandAnnounced('voisins').units, 9);
  assert.equal(expandAnnounced('tiers').units, 6);
  assert.equal(expandAnnounced('orphelins').units, 5);
  assert.equal(expandAnnounced('jeuzero').units, 4);
  assert.equal(expandAnnounced('neighbours', { number: 0 }).units, 5);
  assert.deepEqual(expandAnnounced('neighbours', { number: 0 }).numbers, [0, 3, 15, 26, 32]);
  assert.deepEqual(expandAnnounced('neighbours', { number: 29, count: 1 }).numbers, [7, 18, 29]);
});

/** Rulebook returns (stake + winnings) in units for one unit per chip, by winning number. */
const RULEBOOK_RETURNS = {
  voisins: (n) => ([0, 2, 3].includes(n) ? 24 : [25, 26, 28, 29].includes(n) ? 18 : SECTORS.voisins.includes(n) ? 18 : 0),
  tiers: (n) => (SECTORS.tiers.includes(n) ? 18 : 0),
  orphelins: (n) => (n === 1 ? 36 : n === 17 ? 36 : SECTORS.orphelins.includes(n) ? 18 : 0),
  jeuzero: (n) => (n === 26 ? 36 : SECTORS.jeuzero.includes(n) ? 18 : 0),
};

test('racetrack bets pay exactly the rulebook amounts for all 37 pockets', () => {
  for (const [key, expected] of Object.entries(RULEBOOK_RETURNS)) {
    const bet = expandAnnounced(key);
    const layout = Object.fromEntries(bet.chips.map((c) => [c.betId, c.units]));
    let back = 0;
    for (let n = 0; n <= 36; n++) {
      const r = settle(layout, n);
      assert.equal(r.totalWinnings + r.winningStake, expected(n), `${key} on ${n}`);
      back += expected(n);
    }
    // Expected return over the 37 pockets is exactly 36/37 of the stake.
    assert.equal(back, bet.units * 36, `${key} edge`);
  }
  for (let c = 0; c <= 36; c++) {
    const bet = expandAnnounced('neighbours', { number: c });
    for (let n = 0; n <= 36; n++) {
      const r = settle(Object.fromEntries(bet.chips.map((x) => [x.betId, 1])), n);
      assert.equal(r.totalWinnings + r.winningStake, bet.numbers.includes(n) ? 36 : 0);
    }
  }
});

test('placing a racetrack bet is all-or-nothing and undoes as one action', () => {
  let s = newGame(100);
  s = placeAnnounced(s, 'voisins', 5);
  assert.equal(tableTotal(s), 45);
  assert.equal(s.layout['trio:0-2-3'], 10);
  assert.equal(s.layout['corner:25-26-28-29'], 10);
  s = placeChip(s, 'split:12-15', 5); // overlaps a Voisins chip
  assert.equal(s.layout['split:12-15'], 10);
  s = undo(s);
  s = undo(s);
  assert.deepEqual(s.layout, {});
  assert.equal(s.balance, 100);
  assert.throws(() => placeAnnounced(newGame(40), 'voisins', 5), (e) => e.code === 'insufficient');
  assert.equal(newGame(40).balance, 40);
  assert.throws(() => placeAnnounced(s, 'neighbours', 5, { number: 37 }), (e) => e.code === 'bad-bet');
  assert.ok(moneyIsConserved(s));
});

// ---------------------------------------------------------------- ride option

test('ride on: winning stakes stay; ride off: they come back to the balance', () => {
  const base = placeChip(placeChip(newGame(100), 'red', 10), 'straight:5', 5);
  const on = settleRound(closeBets(base, 3));
  assert.deepEqual(on.layout, { red: 10 });
  assert.equal(on.balance, 85 + 10);
  const off = settleRound(closeBets(setSetting(base, 'ride', false), 3));
  assert.deepEqual(off.layout, {});
  assert.equal(off.balance, 85 + 10 + 10);
  assert.equal(on.balance + tableTotal(on), off.balance + tableTotal(off), 'same money either way');
  assert.ok(moneyIsConserved(on) && moneyIsConserved(off));
  assert.throws(() => setSetting(base, 'ride', 'yes'));
});

test('initial balance is exactly €100', () => {
  const s = newGame();
  assert.equal(s.balance, 100);
  assert.equal(s.startingBalance, 100);
});

// ---------------------------------------------------------------- manual mode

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
  };
}

test('manual mode: the table waits for Spin, then closes, draws, settles and reopens', () => {
  const clock = fakeClock();
  let state = placeChip(newGame(100), 'straight:8', 1);
  let draws = 0;
  const dealer = createDealer({
    getState: () => state, setState: (s) => { state = s; }, clock, mode: 'manual', drawOutcome: () => { draws++; return 8; },
  });
  dealer.start();
  clock.advance(10 * 60_000);
  assert.equal(dealer.phase.name, 'betting', 'no timer in manual mode');
  assert.equal(draws, 0);
  assert.ok(dealer.spin());
  assert.equal(dealer.phase.name, 'closed');
  assert.equal(draws, 1);
  assert.equal(dealer.spin(), false, 'cannot spin twice');
  clock.advance(TIMING.MANUAL_DROP_MS + TIMING.RESULT_MS);
  assert.equal(dealer.phase.name, 'betting');
  assert.equal(state.balance, 99 + 35 + 0); // straight rides (default)
  assert.equal(state.layout['straight:8'], 1);
});

test('switching modes is only allowed while the table is open', () => {
  const clock = fakeClock();
  let state = newGame(100);
  const dealer = createDealer({ getState: () => state, setState: (s) => { state = s; }, clock, drawOutcome: () => 4, randomDelay: () => 5000 });
  dealer.start();
  assert.ok(dealer.setMode('manual'));
  clock.advance(60_000);
  assert.equal(dealer.phase.name, 'betting', 'live timer was cancelled');
  assert.ok(dealer.setMode('live'));
  clock.advance(TIMING.BET_OPEN_MS);
  assert.equal(dealer.phase.name, 'lastbets');
  assert.equal(dealer.setMode('manual'), false, 'ball already launched');
  assert.equal(dealer.spin(), false, 'no manual spin in live mode');
});

// ---------------------------------------------------------------- visual ball position

test('the animated ball always comes to rest on the drawn number', () => {
  for (let trial = 0; trial < 20000; trial++) {
    const n = secureRandomInt(37);
    const wheelStart = Math.random() * 3600 - 1800; // animation state, not outcome
    const ballStart = Math.random() * 3600 - 1800;
    const rel0 = ballStart - wheelStart;
    const minLaps = [1.5, 4.5][trial % 2];
    const rel1 = dropTarget(rel0, n, minLaps);
    assert.ok(rel1 - rel0 >= minLaps * 360, 'enough laps');
    // End of the drop: the wheel keeps turning, the ball sits at wheel + rel1.
    const wheelEnd = wheelStart - 45 * 4.5;
    assert.equal(pocketAt(wheelEnd, wheelEnd + rel0 + (rel1 - rel0) * easeOut(1)), n);
    // Resting: the ball is carried by the wheel at its pocket centre.
    for (const w of [0, 123.4, -9999.9]) assert.equal(pocketAt(w, w + WHEEL_ORDER.indexOf(n) * STEP), n);
  }
});

// ---------------------------------------------------------------- tampering

test('a save with an Undo log that refunds more than was staked is rejected', () => {
  const s = placeChip(newGame(100), 'red', 5);
  assert.ok(restore(JSON.parse(JSON.stringify(s))));
  assert.equal(restore({ ...s, chipLog: [{ betId: 'red', amount: 1000 }] }), null);
  assert.equal(restore({ ...s, history: [99] }), null);
  assert.equal(restore({ ...s, settings: { ride: 'x' } }), null);
  const old = { ...JSON.parse(JSON.stringify(s)) };
  delete old.settings;
  assert.deepEqual(restore(old).settings, { ride: true, mode: 'live' }, 'old saves get default settings');
});

test('settlement is idempotent across reload, ride setting and round reopen', () => {
  let s = placeAnnounced(newGame(100), 'tiers', 1);
  s = closeBets(s, 11);
  const saved = JSON.parse(JSON.stringify(s)); // reload while the ball drops
  const a = settleRound(restore(saved));
  const b = settleRound(settleRound(restore(saved)));
  assert.equal(a.balance, b.balance);
  assert.equal(a.roundsPlayed, 1);
  const reopened = openNextRound(a);
  assert.equal(settleRound(reopened), reopened, 'an open round has nothing to settle');
});

test('outcome sequence is identical no matter what the player does (RNG takes no input)', () => {
  // Replay the same source of randomness under two very different players.
  const seq = Array.from({ length: 500 }, () => Math.floor(Math.random() * 2 ** 32));
  const run = (player) => {
    let i = 0;
    const src = (a) => { a[0] = seq[i++ % seq.length]; return a; };
    const outs = [];
    let st = newGame(100);
    for (let r = 0; r < 200; r++) {
      st = player(st);
      const n = secureRandomInt(37, src);
      outs.push(n);
      st = openNextRound(settleRound(closeBets(st, n)));
      if (st.balance + tableTotal(st) === 0) st = newGame(100);
    }
    return outs;
  };
  const heavy = run((st) => (st.balance >= 25 ? placeChip(st, 'straight:17', 25) : st));
  const none = run((st) => st);
  assert.deepEqual(heavy, none);
});
