// Server room logic: ownership, atomic moves, deadlines, duplicates, settlement, hosts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Room, TIMES, START_BALANCE, PALETTE } from '../server/room.js';

function fakeClock() {
  let now = 1_000_000;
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

let seq = 0;
const ids = () => `id${++seq}x`;
function table({ players = 2, outcome = 17, settings = {} } = {}) {
  const clock = fakeClock();
  let draws = 0;
  const room = new Room({ hostName: 'Host', settings: { bettingSeconds: 20, ...settings }, clock, idGen: ids, drawOutcome: () => { draws++; return typeof outcome === 'function' ? outcome() : outcome; } });
  const list = [room.players.get(room.hostId)];
  for (let i = 1; i < players; i++) list.push(room.addPlayer(`P${i}`));
  for (const p of list) room.connect(p.id);
  let n = 0;
  const act = (p, a) => room.handle(p.id, { actionId: `a${++n}`, round: room.round.id, ...a });
  return { room, clock, players: list, act, get draws() { return draws; } };
}

test('each player starts with €100, a distinct colour, and private tokens absent from snapshots', () => {
  const { room, players } = table({ players: 10 });
  assert.equal(new Set(players.map((p) => p.colorIndex)).size, 10);
  for (const p of players) assert.equal(p.balance, START_BALANCE);
  const snap = JSON.stringify(room.snapshot(players[0].id));
  for (const p of players) assert.ok(!snap.includes(p.token), 'no token leaks into a snapshot');
  assert.ok(!JSON.stringify(room.preview()).includes(players[1].token));
  assert.equal(PALETTE.length, 10);
});

test('table respects the host-configured maximum and the 10-player cap', () => {
  const { room } = table({ players: 3, settings: { maxPlayers: 3 } });
  assert.throws(() => room.addPlayer('X'), /full/);
  assert.throws(() => new Room({ hostName: 'H', settings: { maxPlayers: 11 } }), /1–10/);
  assert.throws(() => new Room({ hostName: 'H', settings: { bettingSeconds: 5 } }), /10–60/);
});

test('placing, stacking on the same spot, and ownership of chips', () => {
  const { room, players: [a, b], act } = table();
  assert.ok(act(a, { type: 'place', bet: 'red', value: 5 }).ok);
  assert.ok(act(b, { type: 'place', bet: 'red', value: 10 }).ok);
  assert.ok(act(a, { type: 'place', bet: 'red', value: 1 }).ok);
  assert.equal(a.balance, 94);
  assert.equal(b.balance, 90);
  const bChip = [...room.chips.values()].find((c) => c.owner === b.id);
  const r = act(a, { type: 'remove', chip: bChip.id });
  assert.equal(r.code, 'not-yours');
  assert.equal(act(a, { type: 'move', chip: bChip.id, to: 'black' }).code, 'not-yours');
  assert.equal(room.chips.get(bChip.id).bet, 'red', "another player's chip never moves");
  assert.equal(b.balance, 90);
  assert.equal(room.check(), null);
});

test('right-click style removal takes the most recent chip, optionally of one denomination', () => {
  const { players: [a], act } = table();
  act(a, { type: 'place', bet: 'straight:17', value: 5 });
  act(a, { type: 'place', bet: 'straight:17', value: 1 });
  act(a, { type: 'place', bet: 'straight:17', value: 5 });
  let r = act(a, { type: 'removeOne', bet: 'straight:17' });
  assert.equal(r.removed, 5);
  r = act(a, { type: 'removeOne', bet: 'straight:17', value: 1 });
  assert.equal(r.removed, 1);
  assert.equal(a.balance, 95);
  assert.equal(act(a, { type: 'removeOne', bet: 'straight:18' }).code, 'none-here');
});

test('moves are atomic: invalid moves leave the bet exactly as it was', () => {
  const { room, players: [a], act } = table();
  act(a, { type: 'place', bet: 'straight:17', value: 5 });
  const chip = [...room.chips.values()][0];
  const before = JSON.stringify(room.snapshot(a.id).chips);
  for (const bad of [{ to: 'split:3-4' }, { to: 'straight:17' }, { to: 42 }, { to: undefined }]) {
    assert.equal(act(a, { type: 'move', chip: chip.id, ...bad }).ok, false);
  }
  assert.equal(act(a, { type: 'move', chip: 'c999', to: 'red' }).code, 'gone');
  assert.equal(JSON.stringify(room.snapshot(a.id).chips), before);
  assert.equal(a.balance, 95);
  assert.ok(act(a, { type: 'move', chip: chip.id, to: 'straight:20' }).ok);
  assert.equal(room.chips.get(chip.id).bet, 'straight:20');
  assert.equal(a.balance, 95, 'a move never changes the balance');
  act(a, { type: 'place', bet: 'straight:20', value: 1 });
  assert.ok(act(a, { type: 'moveBet', from: 'straight:20', to: 'red' }).ok);
  assert.equal(room.myChips(a, 'red').length, 2);
  assert.equal(room.check(), null);
});

test('duplicate actions are applied once and replay the first reply', () => {
  const { room, players: [a] } = table();
  const msg = { actionId: 'same', round: room.round.id, type: 'place', bet: 'red', value: 5 };
  const r1 = room.handle(a.id, msg);
  const r2 = room.handle(a.id, msg);
  const r3 = room.handle(a.id, { ...msg });
  assert.ok(r1.ok && r2.duplicate && r3.duplicate);
  assert.equal(a.balance, 95);
  assert.equal(room.chips.size, 1);
});

test('the server deadline is authoritative: a bet at the last millisecond counts, one at the deadline does not', () => {
  const { room, clock, players: [a, b], act } = table();
  clock.advance(20_000 - 1);
  assert.ok(act(a, { type: 'place', bet: 'red', value: 5 }).ok);
  // Simulate a message processed at the deadline before the close timer has fired.
  const realNow = clock.now;
  clock.now = () => room.round.endsAt;
  assert.equal(act(b, { type: 'place', bet: 'red', value: 5 }).code, 'bets-closed');
  clock.now = realNow;
  clock.advance(1);
  assert.equal(room.round.phase, 'spinning');
  assert.equal(act(b, { type: 'place', bet: 'red', value: 5 }).code, 'bets-closed');
});

test('stale messages from an earlier round are rejected', () => {
  const { room, clock, players: [a], act } = table();
  const oldRound = room.round.id;
  clock.advance(20_000 + TIMES.SPIN_MS + TIMES.RESULT_MS);
  assert.equal(room.round.phase, 'betting');
  const r = room.handle(a.id, { actionId: 'late', round: oldRound, type: 'place', bet: 'red', value: 5 });
  assert.equal(r.code, 'stale');
  assert.equal(a.balance, 100);
  assert.ok(act(a, { type: 'place', bet: 'red', value: 5 }).ok);
});

test('one draw per round; every player settled independently and exactly once', () => {
  const t = table({ players: 3, outcome: 17 });
  const { room, clock, players: [a, b, c], act } = t;
  act(a, { type: 'place', bet: 'straight:17', value: 5 });
  act(a, { type: 'place', bet: 'red', value: 10 });
  act(b, { type: 'place', bet: 'straight:17', value: 1 });
  act(b, { type: 'place', bet: 'odd', value: 25 });
  act(c, { type: 'placeCall', key: 'orphelins', value: 1 }); // 17 is covered twice in Orphelins
  b.ride = false;
  clock.advance(20_000);
  assert.equal(t.draws, 1);
  clock.advance(TIMES.SPIN_MS);
  assert.equal(room.round.phase, 'result');
  assert.equal(a.balance, 85 + 175); // straight wins 175 (stake rides), red loses
  assert.equal(a.lastResult.net, 175 - 10);
  assert.equal(b.balance, 74 + 35 + 25 + 1 + 25); // ride off: stakes come back too
  assert.equal(c.lastResult.net, 36 - 5); // Orphelins on 17: two splits pay 18 each, 3 chips lost... net +31
  room.settleRound(); // a second settle attempt
  assert.equal(a.balance, 260);
  assert.equal(t.draws, 1);
  assert.equal(room.history.length, 1);
  assert.equal(room.check(), null);
});

test('Ready resets when bets change; host can start early only when all connected players are ready', () => {
  const { room, players: [h, p], act } = table();
  assert.ok(act(p, { type: 'ready', on: true }).ok);
  act(p, { type: 'place', bet: 'red', value: 1 });
  assert.equal(p.ready, false, 'changing bets withdraws Ready');
  act(p, { type: 'ready', on: true });
  assert.equal(act(h, { type: 'start' }).code, 'not-ready');
  assert.equal(act(p, { type: 'start' }).code, 'not-host');
  act(h, { type: 'ready', on: true });
  assert.ok(act(h, { type: 'start' }).ok);
  assert.equal(room.round.phase, 'spinning');
});

test('manual mode: only the host spins', () => {
  const { room, clock, players: [h, p], act } = table({ settings: { mode: 'manual' } });
  clock.advance(10 * 60_000);
  assert.equal(room.round.phase, 'betting');
  assert.equal(act(p, { type: 'start' }).code, 'not-host');
  assert.ok(act(h, { type: 'start' }).ok);
  assert.equal(room.round.phase, 'spinning');
});

test('joining mid-spin waits for the next betting round', () => {
  const { room, clock } = table();
  clock.advance(20_000);
  const late = room.addPlayer('Late');
  assert.equal(late.waiting, true);
  const r = room.handle(late.id, { actionId: 'x', round: room.round.id, type: 'place', bet: 'red', value: 1 });
  assert.equal(r.ok, false);
  clock.advance(TIMES.SPIN_MS + TIMES.RESULT_MS);
  assert.equal(late.waiting, false);
});

test('disconnected players keep their seat, bets and payouts; host passes on after the grace period', () => {
  const { room, clock, players: [h, p], act } = table({ outcome: 0 });
  act(h, { type: 'place', bet: 'straight:0', value: 5 });
  room.disconnect(h.id);
  clock.advance(TIMES.HOST_GRACE_MS - 1);
  assert.equal(room.hostId, h.id);
  clock.advance(1);
  assert.equal(room.hostId, p.id, 'host passes to the next connected player');
  clock.advance(20_000 + TIMES.SPIN_MS);
  assert.equal(h.balance, 95 + 175, 'a disconnected player is still paid');
  room.connect(h.id);
  assert.equal(room.hostId, p.id, 'reconnecting does not take the host role back');
  assert.equal(room.check(), null);
});

test('leaving during betting refunds; leaving during the spin settles first', () => {
  const { room, clock, players: [h, p, q], act } = table({ players: 3, outcome: 7 });
  act(p, { type: 'place', bet: 'red', value: 5 });
  act(p, { type: 'leave' });
  assert.ok(!room.players.has(p.id));
  act(q, { type: 'place', bet: 'straight:7', value: 1 });
  clock.advance(20_000);
  act(q, { type: 'leave' });
  assert.ok(room.players.has(q.id), 'kept until settled');
  clock.advance(TIMES.SPIN_MS);
  assert.equal(q.balance, 99 + 35);
  clock.advance(TIMES.RESULT_MS);
  assert.ok(!room.players.has(q.id), 'seat freed at the next round');
  assert.ok(room.playerByToken(q.token) === null);
});

test('repeat restores last round, undo removes whole racetrack bets', () => {
  const { room, clock, players: [a], act } = table({ outcome: 3 });
  act(a, { type: 'place', bet: 'straight:17', value: 25 });
  act(a, { type: 'place', bet: 'red', value: 5 });
  clock.advance(20_000 + TIMES.SPIN_MS + TIMES.RESULT_MS);
  assert.deepEqual(room.myChips(a).map((c) => c.bet), ['red'], 'red won and rides');
  const r = act(a, { type: 'repeat' });
  assert.equal(r.cost, 25);
  assert.equal(room.onTable(a), 30);
  act(a, { type: 'placeCall', key: 'voisins', value: 1 });
  assert.equal(room.onTable(a), 39);
  act(a, { type: 'undo' });
  assert.equal(room.onTable(a), 30);
  assert.equal(room.check(), null);
});

test('names are cleaned and validated', () => {
  const { room } = table();
  assert.equal(room.addPlayer('  <b>Ann</b>  ').name, 'bAnn/b');
  assert.throws(() => room.addPlayer('   '), /display name/);
  assert.equal(room.addPlayer('x'.repeat(50)).name.length, 20);
});

test('random play by 10 players keeps every balance conserved', () => {
  let k = 0;
  const { room, clock, players, act } = table({ players: 10, outcome: () => (k++ * 7) % 37 });
  const bets = ['red', 'black', 'straight:0', 'straight:17', 'split:14-17', 'corner:1-2-4-5', 'dozen:2', 'column:3', 'odd', 'sixline:31-32-33-34-35-36'];
  for (let round = 0; round < 60; round++) {
    for (let i = 0; i < 40; i++) {
      const p = players[(i * 3 + round) % 10];
      const choice = (i + round) % 7;
      if (choice < 4) act(p, { type: 'place', bet: bets[(i + round) % bets.length], value: [1, 5, 10, 25, 50][i % 5] });
      else if (choice === 4) act(p, { type: 'removeOne', bet: bets[i % bets.length] });
      else if (choice === 5) { const c = room.myChips(p)[0]; if (c) act(p, { type: 'move', chip: c.id, to: bets[(i + 1) % bets.length] }); }
      else act(p, { type: 'placeCall', key: ['voisins', 'tiers', 'orphelins', 'jeuzero'][i % 4], value: 1 });
      assert.equal(room.check(), null);
    }
    clock.advance(20_000 + TIMES.SPIN_MS + TIMES.RESULT_MS);
    assert.equal(room.check(), null, `round ${round}`);
  }
});

test('out of chips: a top-up adds €100, counts as received, keeps the result honest, and is announced', () => {
  const { room, clock, players: [a, b], act } = table({ outcome: 1 });
  assert.equal(act(a, { type: 'topUp' }).code, 'not-empty', 'not while you still have chips');
  act(a, { type: 'place', bet: 'straight:0', value: 50 });
  act(a, { type: 'place', bet: 'straight:0', value: 50 });
  assert.equal(act(a, { type: 'topUp' }).code, 'not-empty', 'not while chips are on the table');
  clock.advance(20_000 + TIMES.SPIN_MS);
  assert.equal(a.balance, 0);
  assert.ok(room.snapshot(a.id).me.outOfChips);
  const r = act(a, { type: 'topUp' }); // allowed in any phase once you have nothing
  assert.ok(r.ok);
  assert.equal(a.balance, 100);
  const snap = room.snapshot(b.id);
  const pa = snap.players.find((p) => p.id === a.id);
  assert.equal(pa.received, 200);
  assert.equal(pa.topUps, 1);
  assert.equal(pa.total, -100, 'result = chips now − received');
  assert.equal(snap.events.at(-1).type, 'topUp');
  assert.equal(snap.events.at(-1).name, a.name);
  assert.equal(room.check(), null);
});

test('the host can switch top-ups off', () => {
  const { room, players: [h, p], act } = table();
  assert.equal(act(p, { type: 'settings', settings: { allowTopUps: false } }).code, 'not-host');
  assert.ok(act(h, { type: 'settings', settings: { allowTopUps: false } }).ok);
  p.balance = 0;
  p.totalNet = -100; // keep the books consistent for this setup
  assert.equal(act(p, { type: 'topUp' }).code, 'no-top-ups');
  assert.equal(room.settings.allowTopUps, false);
  assert.throws(() => new Room({ hostName: 'H', settings: { allowTopUps: 'yes' } }), /on or off/);
});

test('host restart: chips back, everyone to €100, totals and history cleared, stale actions refused', () => {
  const { room, clock, players: [h, p], act } = table({ outcome: 7 });
  act(p, { type: 'place', bet: 'straight:7', value: 10 });
  clock.advance(20_000 + TIMES.SPIN_MS + TIMES.RESULT_MS);
  assert.equal(p.balance, 90 + 350);
  act(p, { type: 'place', bet: 'red', value: 25 });
  assert.equal(act(p, { type: 'restart' }).code, 'not-host');
  const oldRound = room.round.id;
  assert.ok(act(h, { type: 'restart' }).ok);
  for (const x of [h, p]) {
    assert.equal(x.balance, 100);
    assert.equal(x.received, 100);
    assert.equal(x.totalNet, 0);
  }
  assert.equal(room.chips.size, 0);
  assert.deepEqual(room.history, []);
  assert.ok(room.round.id > oldRound && room.round.phase === 'betting');
  assert.equal(room.handle(p.id, { actionId: 'late', round: oldRound, type: 'place', bet: 'red', value: 5 }).code, 'stale');
  assert.equal(room.snapshot(p.id).events.at(-1).type, 'restart');
  assert.equal(room.check(), null);
  clock.advance(20_000);
  assert.equal(act(h, { type: 'restart' }).code, 'bets-closed', 'never during a spin');
});
