// Pure geometry for the wheel animation, so "the ball shows the drawn number" can be tested
// without a browser. Angles in degrees, clockwise from the top; pocket i of WHEEL_ORDER is
// centred at i * STEP in the wheel's own frame.

import { WHEEL_ORDER } from '../wheel.js';

export const STEP = 360 / 37;

const mod = (a, m) => ((a % m) + m) % m;

/** Which pocket is under a ball at absolute angle `ballAbs` when the wheel is rotated by `wheelAngle`. */
export function pocketAt(wheelAngle, ballAbs) {
  const rel = mod(ballAbs - wheelAngle, 360);
  return WHEEL_ORDER[mod(Math.round(rel / STEP), 37)];
}

/**
 * Final ball angle relative to the wheel for a drop that ends in pocket `n`, travelling
 * clockwise (increasing) from `rel0` for at least `minLaps` laps relative to the wheel.
 */
export function dropTarget(rel0, n, minLaps) {
  const idx = WHEEL_ORDER.indexOf(n);
  if (idx < 0) throw new RangeError(`Not a pocket: ${n}`);
  let rel1 = rel0 - mod(rel0, 360) + idx * STEP;
  while (rel1 - rel0 < minLaps * 360) rel1 += 360;
  return rel1;
}

/** Ease-out used for the drop; exported so tests use the same curve as the animation. */
export const easeOut = (p) => 1 - (1 - p) ** 3;
