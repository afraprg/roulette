// Exhaustive check of every betting position against every pocket, with the expected
// results derived independently of src/bets.js:
//   - the layout is rebuilt from grid geometry (column = ceil(n/3), row = (n-1) % 3),
//   - payouts come from the rulebook identity for single-zero roulette:
//       payout(k numbers) = 36 / k - 1   (35, 17, 11, 8, 5, 2, 1 for k = 1, 2, 3, 4, 6, 12, 18)
//   - colours come from the printed rulebook list of red numbers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BET_CATALOG } from '../src/bets.js';
import { settle } from '../src/payout.js';
import { WHEEL_ORDER } from '../src/wheel.js';

const RULEBOOK_RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
const col = (n) => Math.ceil(n / 3); // 1..12 along the layout
const row = (n) => (n - 1) % 3; // 0 = 1-4-7 row, 2 = 3-6-9 row
const key = (nums) => [...nums].sort((a, b) => a - b).join('-');

/** Every legal coverage set, built from the grid without looking at bets.js. */
function independentLayout() {
  const sets = new Map(); // key -> { kind, numbers }
  const add = (kind, nums) => sets.set(`${kind}|${key(nums)}`, { kind, numbers: [...nums].sort((a, b) => a - b) });
  const N = Array.from({ length: 36 }, (_, i) => i + 1);
  for (let n = 0; n <= 36; n++) add('straight', [n]);
  for (const a of N) {
    for (const b of N) {
      if (a >= b) continue;
      const adjacent = (col(a) === col(b) && Math.abs(row(a) - row(b)) === 1) || (row(a) === row(b) && Math.abs(col(a) - col(b)) === 1);
      if (adjacent) add('split', [a, b]);
    }
  }
  for (const n of [1, 2, 3]) add('split', [0, n]);
  for (let c = 1; c <= 12; c++) add('street', N.filter((n) => col(n) === c));
  for (let c = 1; c <= 11; c++) add('sixline', N.filter((n) => col(n) === c || col(n) === c + 1));
  for (let c = 1; c <= 11; c++) {
    for (let r = 0; r <= 1; r++) add('corner', N.filter((n) => (col(n) === c || col(n) === c + 1) && (row(n) === r || row(n) === r + 1)));
  }
  add('trio', [0, 1, 2]);
  add('trio', [0, 2, 3]);
  add('firstfour', [0, 1, 2, 3]);
  for (let d = 0; d < 3; d++) add('dozen', N.filter((n) => n > 12 * d && n <= 12 * (d + 1)));
  for (let r = 0; r < 3; r++) add('column', N.filter((n) => row(n) === r));
  add('red', RULEBOOK_RED);
  add('black', N.filter((n) => !RULEBOOK_RED.includes(n)));
  add('odd', N.filter((n) => n % 2 === 1));
  add('even', N.filter((n) => n % 2 === 0));
  add('low', N.filter((n) => n <= 18));
  add('high', N.filter((n) => n >= 19));
  return sets;
}

const rulebookPayout = (k) => 36 / k - 1;

test('the catalog contains exactly the independently derived set of betting positions', () => {
  const indep = independentLayout();
  const fromCatalog = new Set([...BET_CATALOG.values()].map((b) => `${b.type}|${key(b.numbers)}`));
  assert.equal(indep.size, 157);
  assert.deepEqual([...fromCatalog].sort(), [...indep.keys()].sort());
});

test('every position x every pocket x several stakes settles as the rulebook says', () => {
  const byKey = new Map([...BET_CATALOG.values()].map((b) => [`${b.type}|${key(b.numbers)}`, b]));
  let checks = 0;
  for (const [k, def] of independentLayout()) {
    const bet = byKey.get(k);
    const payout = rulebookPayout(def.numbers.length);
    assert.ok(Number.isInteger(payout), k);
    assert.equal(bet.payout, payout, `${k} payout`);
    for (let n = 0; n <= 36; n++) {
      for (const stake of [1, 5, 13, 50, 250]) {
        const r = settle({ [bet.id]: stake }, n);
        const wins = def.numbers.includes(n);
        assert.equal(r.lines[0].won, wins, `${k} on ${n}`);
        assert.equal(r.net, wins ? stake * payout : -stake, `${k} on ${n} net`);
        assert.equal(r.totalWinnings + r.winningStake, wins ? stake * (payout + 1) : 0, `${k} on ${n} return`);
        checks++;
      }
    }
  }
  assert.equal(checks, 157 * 37 * 5);
});

test('zero: only bets that include 0 win; every outside bet loses (no La Partage / En Prison)', () => {
  for (const b of BET_CATALOG.values()) {
    const r = settle({ [b.id]: 10 }, 0);
    assert.equal(r.lines[0].won, b.numbers.includes(0), b.id);
    if (['dozen', 'column', 'red', 'black', 'odd', 'even', 'low', 'high'].includes(b.type)) assert.equal(r.net, -10, b.id);
  }
});

test('wheel sequence matches the rulebook and colours alternate around it', () => {
  // Rulebook sequence read clockwise from zero.
  const rulebook = '0 32 15 19 4 21 2 25 17 34 6 27 13 36 11 30 8 23 10 5 24 16 33 1 20 14 31 9 22 18 29 7 28 12 35 3 26';
  assert.equal(WHEEL_ORDER.join(' '), rulebook);
  for (let i = 1; i < 37; i++) assert.equal(RULEBOOK_RED.includes(WHEEL_ORDER[i]), i % 2 === 1);
});

test('expected return of every position is exactly 36/37 (house edge 2.7027%)', () => {
  for (const [k, def] of independentLayout()) {
    const payout = rulebookPayout(def.numbers.length);
    const ret = (def.numbers.length * (payout + 1)) / 37;
    assert.equal(ret, 36 / 37, k);
  }
});
