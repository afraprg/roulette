// Cryptographically secure, unbiased random integers.
//
// Uses crypto.getRandomValues (browser and Node 19+) and rejection sampling, so every
// value in [0, n) has exactly the same probability: no modulo bias, no Math.random.

const UINT32_RANGE = 2 ** 32;

function defaultSource(array) {
  return globalThis.crypto.getRandomValues(array);
}

/**
 * Uniform integer in [0, n).
 * @param {number} n exclusive upper bound, 1 <= n <= 2^32
 * @param {(a: Uint32Array) => Uint32Array} [source] random source (injectable for tests)
 */
export function secureRandomInt(n, source = defaultSource) {
  if (!Number.isInteger(n) || n < 1 || n > UINT32_RANGE) {
    throw new RangeError(`Bound must be an integer in [1, 2^32], got ${n}`);
  }
  // Largest multiple of n that fits in 32 bits; values at or above it are rejected.
  const limit = UINT32_RANGE - (UINT32_RANGE % n);
  const buf = new Uint32Array(1);
  for (;;) {
    source(buf);
    const x = buf[0];
    if (x < limit) return x % n;
  }
}

/** Uniform integer in [min, max] (inclusive). */
export function secureRandomBetween(min, max, source = defaultSource) {
  if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
    throw new RangeError(`Invalid range [${min}, ${max}]`);
  }
  return min + secureRandomInt(max - min + 1, source);
}

/**
 * The winning pocket of one spin: 0..36, each with probability exactly 1/37.
 * Takes no game state, so it cannot be influenced by bets, balance or history.
 */
export function spinWheel(source = defaultSource) {
  return secureRandomInt(37, source);
}
