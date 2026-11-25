import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WHEEL_ORDER, RED_NUMBERS, colorOf, neighbours, describeNumber } from '../src/wheel.js';
import { BET_CATALOG, PAYOUTS, getBet } from '../src/bets.js';
import { settle, expectedReturn } from '../src/payout.js';
import { secureRandomInt, spinWheel } from '../src/rng.js';

test('wheel has 37 distinct pockets in the European order', () => {
  assert.equal(WHEEL_ORDER.length, 37);
  assert.equal(new Set(WHEEL_ORDER).size, 37);
  assert.deepEqual(WHEEL_ORDER.slice(0, 10), [0, 32, 15, 19, 4, 21, 2, 25, 17, 34]);
  assert.deepEqual(WHEEL_ORDER.slice(-4), [12, 35, 3, 26]);
  assert.deepEqual([...WHEEL_ORDER].sort((a, b) => a - b), Array.from({ length: 37 }, (_, i) => i));
});

test('wheel colours alternate red/black with 0 green', () => {
  assert.equal(colorOf(0), 'green');
  assert.equal(RED_NUMBERS.size, 18);
  for (let i = 1; i < 37; i++) {
    const c = colorOf(WHEEL_ORDER[i]);
    assert.equal(c, i % 2 === 1 ? 'red' : 'black', `pocket ${WHEEL_ORDER[i]}`);
  }
  // Layout colours: 1 red, 2 black, 10 black, 11 black, 19 red, 28 black, 29 black.
  assert.deepEqual([1, 2, 10, 11, 19, 28, 29].map(colorOf), ['red', 'black', 'black', 'black', 'red', 'black', 'black']);
});

test('neighbours wrap around the wheel', () => {
  assert.deepEqual(neighbours(29, 1), [18, 29, 7]);
  assert.deepEqual(neighbours(0, 1), [26, 0, 32]);
  assert.deepEqual(neighbours(5, 1), [10, 5, 24]);
  assert.deepEqual(describeNumber(14), { color: 'red', parity: 'even', half: 'low', dozen: 2, column: 2 });
});

test('bet catalog has every standard bet exactly once', () => {
  const counts = {};
  for (const b of BET_CATALOG.values()) counts[b.type] = (counts[b.type] ?? 0) + 1;
  assert.deepEqual(counts, {
    straight: 37, split: 60, street: 12, sixline: 11, trio: 2, firstfour: 1, corner: 22,
    dozen: 3, column: 3, red: 1, black: 1, odd: 1, even: 1, low: 1, high: 1,
  });
  assert.equal(BET_CATALOG.size, 157);
  const sizes = { straight: 1, split: 2, street: 3, trio: 3, corner: 4, firstfour: 4, sixline: 6, dozen: 12, column: 12, red: 18, black: 18, odd: 18, even: 18, low: 18, high: 18 };
  for (const b of BET_CATALOG.values()) assert.equal(b.numbers.length, sizes[b.type], b.id);
});

test('payout ratios match the casino table', () => {
  assert.deepEqual({ ...PAYOUTS }, {
    straight: 35, split: 17, street: 11, trio: 11, corner: 8, firstfour: 8, sixline: 5,
    dozen: 2, column: 2, red: 1, black: 1, odd: 1, even: 1, low: 1, high: 1,
  });
});

test('specific bets cover the right numbers', () => {
  assert.deepEqual(getBet('split:14-17').numbers, [14, 17]);
  assert.deepEqual(getBet('split:0-2').numbers, [0, 2]);
  assert.deepEqual(getBet('corner:13-14-16-17').numbers, [13, 14, 16, 17]);
  assert.deepEqual(getBet('trio:0-1-2').numbers, [0, 1, 2]);
  assert.deepEqual(getBet('trio:0-2-3').numbers, [0, 2, 3]);
  assert.deepEqual(getBet('firstfour:0-1-2-3').numbers, [0, 1, 2, 3]);
  assert.deepEqual(getBet('sixline:31-32-33-34-35-36').numbers, [31, 32, 33, 34, 35, 36]);
  assert.deepEqual(getBet('column:1').numbers.slice(0, 3), [1, 4, 7]);
  assert.deepEqual(getBet('column:3').numbers.slice(-2), [33, 36]);
  assert.deepEqual(getBet('dozen:3').numbers[0], 25);
  assert.throws(() => getBet('split:3-4')); // not adjacent on the layout
  assert.throws(() => getBet('corner:3-4-6-7'));
});

test('every bet has an exact house edge of 1/37 (2.7027%)', () => {
  for (const id of BET_CATALOG.keys()) {
    const rtp = expectedReturn(id);
    assert.ok(Math.abs(rtp - 36 / 37) < 1e-12, `${id}: ${rtp}`);
    // Brute force over all 37 outcomes as an independent check.
    let back = 0;
    for (let n = 0; n <= 36; n++) {
      const r = settle({ [id]: 1 }, n);
      back += r.lines[0].won ? 1 + r.totalWinnings : 0;
    }
    assert.equal(back, 36, id);
  }
});

test('each bet type pays stake * payout and keeps the stake', () => {
  const cases = [
    ['straight:14', 14, 35], ['split:14-17', 17, 17], ['street:13-14-15', 15, 11], ['trio:0-1-2', 0, 11],
    ['corner:13-14-16-17', 16, 8], ['firstfour:0-1-2-3', 3, 8], ['sixline:13-14-15-16-17-18', 18, 5],
    ['dozen:2', 24, 2], ['column:2', 14, 2], ['red', 14, 1], ['black', 13, 1], ['odd', 13, 1],
    ['even', 14, 1], ['low', 18, 1], ['high', 19, 1],
  ];
  for (const [id, n, odds] of cases) {
    const r = settle({ [id]: 10 }, n);
    assert.equal(r.totalWinnings, 10 * odds, id);
    assert.equal(r.winningStake, 10, id);
    assert.equal(r.lostStake, 0, id);
    assert.equal(r.net, 10 * odds, id);
  }
});

test('zero: every outside bet loses, zero-inclusive inside bets win (no La Partage)', () => {
  const outside = ['red', 'black', 'odd', 'even', 'low', 'high', 'dozen:1', 'dozen:2', 'dozen:3', 'column:1', 'column:2', 'column:3'];
  const layout = Object.fromEntries(outside.map((id) => [id, 10]));
  const r = settle(layout, 0);
  assert.equal(r.totalWinnings, 0);
  assert.equal(r.lostStake, 120);
  assert.equal(r.net, -120);
  const inside = settle({ 'straight:0': 1, 'split:0-1': 1, 'trio:0-2-3': 1, 'firstfour:0-1-2-3': 1, 'straight:1': 1 }, 0);
  assert.equal(inside.totalWinnings, 35 + 17 + 11 + 8);
  assert.equal(inside.lostStake, 1);
});

test('overlapping bets are settled independently', () => {
  // 14 is covered by six of these bets; 26/27/29/30 corner and odd lose.
  const layout = { 'straight:14': 1, 'split:14-17': 5, 'corner:26-27-29-30': 5, red: 10, 'dozen:2': 10, odd: 5, 'corner:13-14-16-17': 2, 'column:2': 3 };
  const r = settle(layout, 14);
  assert.equal(r.totalWinnings, 35 + 85 + 10 + 20 + 16 + 6);
  assert.equal(r.winningStake, 1 + 5 + 10 + 10 + 2 + 3);
  assert.equal(r.lostStake, 10);
  assert.equal(r.net, 172 - 10);
});

test('settle rejects bad input', () => {
  assert.throws(() => settle({ red: 0 }, 1));
  assert.throws(() => settle({ red: 1.5 }, 1));
  assert.throws(() => settle({ nope: 1 }, 1));
  assert.throws(() => settle({ red: 1 }, 37));
});

test('secureRandomInt uses rejection sampling (no modulo bias)', () => {
  // A fake source that first returns values in the rejection zone, then a valid one.
  const limit = 2 ** 32 - (2 ** 32 % 37);
  const seq = [limit, 2 ** 32 - 1, 74];
  let i = 0;
  const src = (a) => { a[0] = seq[i++]; return a; };
  assert.equal(secureRandomInt(37, src), 0); // 74 % 37
  assert.equal(i, 3, 'rejected the two biased draws');
  assert.throws(() => secureRandomInt(0));
  assert.throws(() => secureRandomInt(1.5));
});

test('spinWheel returns integers 0..36 from the real CSPRNG', () => {
  const seen = new Set();
  for (let k = 0; k < 20000; k++) {
    const n = spinWheel();
    assert.ok(Number.isInteger(n) && n >= 0 && n <= 36);
    seen.add(n);
  }
  assert.equal(seen.size, 37);
});
