import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  newGame, placeChip, undo, clearBets, repeatBets, repeatCost, closeBets, settleRound, openNextRound,
  tableTotal, moneyIsConserved, validateStartingBalance, isBankrupt, restore, GameError,
} from '../src/game.js';
import { createDealer, TIMING } from '../src/dealer.js';

function play(state, outcome) {
  return openNextRound(settleRound(closeBets(state, outcome)));
}

test('starting balance: whole euros from 2 to 5000, default 100', () => {
  assert.equal(newGame().balance, 100);
  assert.equal(newGame(2).balance, 2);
  assert.equal(newGame(5000).balance, 5000);
  for (const bad of [1, 0, 5001, '', '12.5', '-5', 'abc', '1e3', null]) {
    assert.ok(validateStartingBalance(bad), `should reject ${bad}`);
    assert.throws(() => newGame(bad), GameError);
  }
  assert.match(validateStartingBalance(6000), /maximum.*5,000/);
  assert.match(validateStartingBalance(1), /minimum.*€2/);
});

test('placing chips moves money from balance to the table', () => {
  let s = newGame(100);
  s = placeChip(s, 'straight:14', 5);
  s = placeChip(s, 'straight:14', 5);
  s = placeChip(s, 'red', 10);
  assert.equal(s.balance, 80);
  assert.equal(s.layout['straight:14'], 10);
  assert.equal(tableTotal(s), 20);
  assert.ok(moneyIsConserved(s));
});

test('cannot bet more than the balance or with an invalid chip', () => {
  let s = newGame(7);
  s = placeChip(s, 'red', 5);
  assert.throws(() => placeChip(s, 'red', 5), (e) => e.code === 'insufficient');
  assert.throws(() => placeChip(s, 'red', 3), (e) => e.code === 'bad-chip');
  assert.throws(() => placeChip(s, 'split:3-4', 1), (e) => e.code === 'bad-bet');
  s = placeChip(s, 'black', 1);
  s = placeChip(s, 'black', 1);
  assert.equal(s.balance, 0);
});

test('undo removes the last chip, clear returns everything', () => {
  let s = newGame(100);
  s = placeChip(s, 'red', 10);
  s = placeChip(s, 'straight:7', 1);
  s = undo(s);
  assert.deepEqual(s.layout, { red: 10 });
  assert.equal(s.balance, 90);
  s = clearBets(s);
  assert.deepEqual(s.layout, {});
  assert.equal(s.balance, 100);
  assert.equal(undo(s), s);
});

test('no bets can be changed after "No more bets"', () => {
  let s = placeChip(newGame(100), 'red', 10);
  s = closeBets(s, 3);
  for (const fn of [(x) => placeChip(x, 'red', 1), undo, clearBets, repeatBets]) {
    assert.throws(() => fn(s), (e) => e.code === 'bets-closed');
  }
});

test('settlement: losers swept, winnings paid, winning stakes ride', () => {
  let s = newGame(100);
  for (const [id, amt] of [['straight:14', 1], ['split:14-17', 5], ['corner:26-27-29-30', 5], ['red', 10], ['dozen:2', 10], ['odd', 5]]) {
    s = placeChip(s, id, amt);
  }
  assert.equal(s.balance, 64);
  s = settleRound(closeBets(s, 14));
  assert.equal(s.balance, 64 + 35 + 85 + 10 + 20); // 214: winnings only
  assert.deepEqual(s.layout, { 'straight:14': 1, 'split:14-17': 5, red: 10, 'dozen:2': 10 });
  assert.equal(tableTotal(s), 26);
  assert.equal(s.balance + tableTotal(s), 240);
  assert.equal(s.lastResult.net, 140);
  assert.deepEqual(s.history, [14]);
  assert.ok(moneyIsConserved(s));
});

test('a round is paid exactly once', () => {
  let s = placeChip(newGame(100), 'straight:0', 10);
  s = closeBets(s, 0);
  const once = settleRound(s);
  const twice = settleRound(once);
  assert.equal(twice, once);
  assert.equal(once.balance, 90 + 350);
  assert.equal(settleRound(openNextRound(once)).balance, once.balance); // open round: no-op
  assert.equal(once.roundsPlayed, 1);
});

test('zero clears all outside bets', () => {
  let s = newGame(100);
  for (const id of ['red', 'black', 'odd', 'even', 'low', 'high']) s = placeChip(s, id, 5);
  s = settleRound(closeBets(s, 0));
  assert.equal(s.balance, 70);
  assert.deepEqual(s.layout, {});
  assert.equal(s.lastResult.net, -30);
});

test('repeat tops the layout back up to last round', () => {
  let s = newGame(100);
  s = placeChip(s, 'red', 10);
  s = placeChip(s, 'straight:5', 5);
  s = play(s, 3); // red wins (rides), straight 5 loses
  assert.deepEqual(s.layout, { red: 10 });
  assert.equal(repeatCost(s), 5);
  s = repeatBets(s);
  assert.deepEqual(s.layout, { red: 10, 'straight:5': 5 });
  // 100 - 10 - 5 = 85 on the table; +10 red winnings = 95; repeat re-places the €5 straight = 90.
  assert.equal(s.balance, 90);
  assert.ok(moneyIsConserved(s));
});

test('repeat refuses when the balance cannot cover it', () => {
  let s = newGame(10);
  s = placeChip(s, 'straight:5', 10);
  s = play(s, 6);
  assert.equal(s.balance, 0);
  assert.throws(() => repeatBets(s), (e) => e.code === 'insufficient');
  assert.ok(isBankrupt(s));
});

test('money is conserved across many random rounds', () => {
  let s = newGame(5000);
  const ids = ['red', 'straight:17', 'split:0-1', 'corner:1-2-4-5', 'sixline:1-2-3-4-5-6', 'dozen:3', 'column:1', 'trio:0-2-3'];
  for (let r = 0; r < 2000; r++) {
    for (let k = 0; k < 3; k++) {
      const amt = [1, 5, 10][(r + k) % 3];
      if (amt <= s.balance) s = placeChip(s, ids[(r * 7 + k) % ids.length], amt);
    }
    s = play(s, (r * 13) % 37);
    assert.ok(moneyIsConserved(s), `round ${r}`);
  }
});

test('restore rejects tampered or malformed saves', () => {
  const good = placeChip(newGame(100), 'red', 10);
  assert.ok(restore(JSON.parse(JSON.stringify(good))));
  assert.equal(restore({ ...good, balance: 1_000_000 }), null);
  assert.equal(restore({ ...good, layout: { 'split:3-4': 5 } }), null);
  assert.equal(restore({ ...good, version: 2 }), null);
  assert.equal(restore(null), null);
});

// ---------------------------------------------------------------- dealer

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

test('dealer runs a full round on its own and draws the outcome at "No more bets"', () => {
  const clock = fakeClock();
  let state = placeChip(newGame(100), 'red', 10);
  const phases = [];
  let draws = 0;
  const dealer = createDealer({
    getState: () => state,
    setState: (s) => { state = s; },
    onPhase: (p) => phases.push([p.name, clock.now()]),
    clock,
    drawOutcome: () => { draws++; return 7; },
    randomDelay: () => 6000,
  });
  dealer.start();
  assert.equal(dealer.phase.name, 'betting');
  clock.advance(TIMING.BET_OPEN_MS - 1);
  assert.equal(dealer.phase.name, 'betting');
  assert.equal(draws, 0);
  clock.advance(1);
  assert.equal(dealer.phase.name, 'lastbets');
  assert.ok(dealer.acceptingBets, 'bets still open while the ball circles');
  state = placeChip(state, 'straight:7', 1); // late bet accepted
  clock.advance(6000);
  assert.equal(dealer.phase.name, 'closed');
  assert.equal(draws, 1);
  assert.equal(state.round.status, 'closed');
  assert.equal(dealer.acceptingBets, false);
  assert.throws(() => placeChip(state, 'red', 1));
  clock.advance(TIMING.DROP_MS);
  assert.equal(dealer.phase.name, 'result');
  assert.equal(state.balance, 100 - 10 - 1 + 10 + 35);
  clock.advance(TIMING.RESULT_MS);
  assert.equal(dealer.phase.name, 'betting');
  assert.equal(state.round.id, 2);
  assert.deepEqual(phases.map((p) => p[0]), ['betting', 'lastbets', 'closed', 'result', 'betting']);
  dealer.stop();
});

test('dealer close time is random within the configured window', () => {
  const seen = [];
  for (let i = 0; i < 50; i++) {
    const clock = fakeClock();
    let state = newGame(100);
    const dealer = createDealer({ getState: () => state, setState: (s) => { state = s; }, clock, drawOutcome: () => 1 });
    dealer.start();
    clock.advance(TIMING.BET_OPEN_MS);
    const launched = clock.now();
    while (dealer.phase.name === 'lastbets') clock.advance(100);
    const wait = clock.now() - launched;
    assert.ok(wait >= TIMING.LAST_BETS_MIN_MS && wait <= TIMING.LAST_BETS_MAX_MS + 100, String(wait));
    seen.push(wait);
    dealer.stop();
  }
  assert.ok(new Set(seen).size > 5, 'close moment varies between rounds');
});

test('dealer resumes a reload mid-drop with the saved outcome (no redraw, no double pay)', () => {
  const clock = fakeClock();
  let state = closeBets(placeChip(newGame(100), 'straight:9', 1), 9);
  let draws = 0;
  const dealer = createDealer({
    getState: () => state, setState: (s) => { state = s; }, clock, drawOutcome: () => { draws++; return 1; },
  });
  dealer.start();
  assert.equal(dealer.phase.name, 'closed');
  clock.advance(TIMING.DROP_MS);
  assert.equal(draws, 0);
  assert.equal(state.lastResult.outcome, 9);
  assert.equal(state.balance, 99 + 35);
});

test('pause freezes only the open betting window', () => {
  const clock = fakeClock();
  let state = newGame(100);
  const dealer = createDealer({ getState: () => state, setState: (s) => { state = s; }, clock, randomDelay: () => 5000, drawOutcome: () => 2 });
  dealer.start();
  clock.advance(4000);
  assert.ok(dealer.pause());
  clock.advance(60_000);
  assert.equal(dealer.phase.name, 'betting');
  dealer.resume();
  clock.advance(TIMING.BET_OPEN_MS - 4000);
  assert.equal(dealer.phase.name, 'lastbets');
  clock.advance(5000);
  assert.equal(dealer.phase.name, 'closed');
  assert.equal(dealer.pause(), false, 'a dropping ball is never paused');
});
