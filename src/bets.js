// Every legal bet on a European single-zero layout, with its covered numbers and payout.
//
// A bet id is stable text, e.g. "straight:14", "split:14-17", "corner:13-14-16-17",
// "dozen:2", "column:3", "red". Payouts are net odds ("35" means 35 to 1): a winning
// bet returns its stake plus stake * payout.

import { RED_NUMBERS } from './wheel.js';

export const PAYOUTS = Object.freeze({
  straight: 35,
  split: 17,
  street: 11,
  trio: 11,
  corner: 8,
  firstfour: 8,
  sixline: 5,
  dozen: 2,
  column: 2,
  red: 1,
  black: 1,
  odd: 1,
  even: 1,
  low: 1,
  high: 1,
});

export const INSIDE_TYPES = Object.freeze(['straight', 'split', 'street', 'trio', 'corner', 'firstfour', 'sixline']);

const TYPE_NAMES = {
  straight: 'Straight up',
  split: 'Split',
  street: 'Street',
  trio: 'Trio',
  corner: 'Corner',
  firstfour: 'First four',
  sixline: 'Six line',
  dozen: 'Dozen',
  column: 'Column',
  red: 'Red',
  black: 'Black',
  odd: 'Odd',
  even: 'Even',
  low: 'Low (1–18)',
  high: 'High (19–36)',
};

function range(a, b) {
  const out = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
}

function makeBet(type, numbers, id) {
  const sorted = [...numbers].sort((x, y) => x - y);
  const betId = id ?? `${type}:${sorted.join('-')}`;
  return Object.freeze({
    id: betId,
    type,
    numbers: Object.freeze(sorted),
    payout: PAYOUTS[type],
    label: describe(type, sorted, betId),
  });
}

function describe(type, nums, id) {
  switch (type) {
    case 'straight': return `Straight up ${nums[0]}`;
    case 'dozen': return `Dozen ${nums[0]}–${nums[nums.length - 1]}`;
    case 'column': return `Column ${id.split(':')[1]}`;
    case 'street':
    case 'sixline': return `${TYPE_NAMES[type]} ${nums[0]}–${nums[nums.length - 1]}`;
    case 'split':
    case 'trio':
    case 'corner':
    case 'firstfour': return `${TYPE_NAMES[type]} ${nums.join(' · ')}`;
    default: return TYPE_NAMES[type];
  }
}

function buildCatalog() {
  const bets = [];
  // Straight ups, 0 included.
  for (let n = 0; n <= 36; n++) bets.push(makeBet('straight', [n]));

  // Splits between numbers 1..36. Columns of the layout: n, n+1, n+2 for n = 1,4,...,34.
  for (let n = 1; n <= 36; n++) {
    if (n % 3 !== 0) bets.push(makeBet('split', [n, n + 1])); // across the street
    if (n <= 33) bets.push(makeBet('split', [n, n + 3])); // along the layout
  }
  // Splits with zero.
  for (const n of [1, 2, 3]) bets.push(makeBet('split', [0, n]));

  // Streets and six lines.
  for (let s = 1; s <= 34; s += 3) {
    bets.push(makeBet('street', [s, s + 1, s + 2]));
    if (s <= 31) bets.push(makeBet('sixline', range(s, s + 5)));
  }

  // Trios and first four.
  bets.push(makeBet('trio', [0, 1, 2]));
  bets.push(makeBet('trio', [0, 2, 3]));
  bets.push(makeBet('firstfour', [0, 1, 2, 3]));

  // Corners: n, n+1, n+3, n+4 where n is not in the top (third) row.
  for (let n = 1; n <= 32; n++) {
    if (n % 3 !== 0) bets.push(makeBet('corner', [n, n + 1, n + 3, n + 4]));
  }

  // Outside bets. Zero belongs to none of them.
  for (let d = 1; d <= 3; d++) bets.push(makeBet('dozen', range(12 * d - 11, 12 * d), `dozen:${d}`));
  for (let c = 1; c <= 3; c++) {
    bets.push(makeBet('column', range(1, 36).filter((n) => (n - 1) % 3 === c - 1), `column:${c}`));
  }
  const all = range(1, 36);
  bets.push(makeBet('red', all.filter((n) => RED_NUMBERS.has(n)), 'red'));
  bets.push(makeBet('black', all.filter((n) => !RED_NUMBERS.has(n)), 'black'));
  bets.push(makeBet('odd', all.filter((n) => n % 2 === 1), 'odd'));
  bets.push(makeBet('even', all.filter((n) => n % 2 === 0), 'even'));
  bets.push(makeBet('low', range(1, 18), 'low'));
  bets.push(makeBet('high', range(19, 36), 'high'));

  return new Map(bets.map((b) => [b.id, b]));
}

/** id -> bet definition, for all 157 legal bets. */
export const BET_CATALOG = buildCatalog();

export function getBet(id) {
  const bet = BET_CATALOG.get(id);
  if (!bet) throw new Error(`Unknown bet: ${id}`);
  return bet;
}

export function isValidBetId(id) {
  return BET_CATALOG.has(id);
}

export function typeName(type) {
  return TYPE_NAMES[type];
}

/** Does this bet win when `n` comes up? */
export function betWins(bet, n) {
  return bet.numbers.includes(n);
}
