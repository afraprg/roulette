// European single-zero wheel: pocket order, colours and neighbours.

/** Pocket order clockwise around a European wheel, starting at 0. */
export const WHEEL_ORDER = Object.freeze([
  0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10,
  5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26,
]);

export const POCKET_COUNT = 37;

export const RED_NUMBERS = Object.freeze(
  new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]),
);

/** @returns {'green'|'red'|'black'} */
export function colorOf(n) {
  assertPocket(n);
  if (n === 0) return 'green';
  return RED_NUMBERS.has(n) ? 'red' : 'black';
}

export function assertPocket(n) {
  if (!Number.isInteger(n) || n < 0 || n > 36) {
    throw new RangeError(`Not a roulette pocket: ${n}`);
  }
}

/** Index of a number in the wheel order. */
export function wheelIndex(n) {
  assertPocket(n);
  return WHEEL_ORDER.indexOf(n);
}

/** The `count` pockets on each side of `n` on the wheel, e.g. neighbours(29, 1) -> [18, 29, 7]. */
export function neighbours(n, count = 1) {
  const i = wheelIndex(n);
  const out = [];
  for (let k = -count; k <= count; k++) {
    out.push(WHEEL_ORDER[(i + k + POCKET_COUNT) % POCKET_COUNT]);
  }
  return out;
}

/** Short description of a number's outside-bet properties. */
export function describeNumber(n) {
  assertPocket(n);
  if (n === 0) return { color: 'green', parity: null, half: null, dozen: null, column: null };
  return {
    color: colorOf(n),
    parity: n % 2 === 0 ? 'even' : 'odd',
    half: n <= 18 ? 'low' : 'high',
    dozen: Math.ceil(n / 12),
    column: ((n - 1) % 3) + 1,
  };
}
