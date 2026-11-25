// Geometry of the betting layout, independent of the DOM.
//
// Logical units: "along" a in [-1, 13] runs 0 -> numbers -> "2 to 1"; "across" b in [0, 4.6]
// runs from the 3-6-9 row (b = 0) to the 1-4-7 row (b = 2..3), then the dozens band
// (3..3.8) and the even-money band (3.8..4.6).
// Horizontal (desktop): x = a + 1, y = b.            Board is 14 x 4.6.
// Vertical (mobile):    x = 4.6 - b, y = a + 1.      Board is 4.6 x 14 (0 on top,
//                       1-2-3 left to right, dozens and even-money on the left).

import { BET_CATALOG } from '../bets.js';

export const ACROSS = 4.6;
export const ALONG = 14;

const A = (n) => Math.ceil(n / 3) - 1; // 0..11
const B = (n) => 2 - ((n - 1) % 3); // 2 for 1,4,7..; 1 for 2,5..; 0 for 3,6..

export function boardSize(orientation) {
  return orientation === 'vertical' ? { w: ACROSS, h: ALONG } : { w: ALONG, h: ACROSS };
}

function mapRect(o, { a0, a1, b0, b1 }) {
  return o === 'vertical'
    ? { x: ACROSS - b1, y: a0 + 1, w: b1 - b0, h: a1 - a0 }
    : { x: a0 + 1, y: b0, w: a1 - a0, h: b1 - b0 };
}

function mapPoint(o, a, b) {
  return o === 'vertical' ? { x: ACROSS - b, y: a + 1 } : { x: a + 1, y: b };
}

function center(r) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

const OUTSIDE = [
  { id: 'dozen:1', label: '1st 12', a0: 0, a1: 4, b0: 3, b1: 3.8 },
  { id: 'dozen:2', label: '2nd 12', a0: 4, a1: 8, b0: 3, b1: 3.8 },
  { id: 'dozen:3', label: '3rd 12', a0: 8, a1: 12, b0: 3, b1: 3.8 },
  { id: 'low', label: '1–18', a0: 0, a1: 2, b0: 3.8, b1: 4.6 },
  { id: 'even', label: 'EVEN', a0: 2, a1: 4, b0: 3.8, b1: 4.6 },
  { id: 'red', label: 'RED', diamond: 'red', a0: 4, a1: 6, b0: 3.8, b1: 4.6 },
  { id: 'black', label: 'BLACK', diamond: 'black', a0: 6, a1: 8, b0: 3.8, b1: 4.6 },
  { id: 'odd', label: 'ODD', a0: 8, a1: 10, b0: 3.8, b1: 4.6 },
  { id: 'high', label: '19–36', a0: 10, a1: 12, b0: 3.8, b1: 4.6 },
  // Columns: column c holds numbers with (n-1) % 3 === c-1, i.e. b = 3 - c.
  { id: 'column:3', label: '2 to 1', a0: 12, a1: 13, b0: 0, b1: 1 },
  { id: 'column:2', label: '2 to 1', a0: 12, a1: 13, b0: 1, b1: 2 },
  { id: 'column:1', label: '2 to 1', a0: 12, a1: 13, b0: 2, b1: 3 },
];

/** Logical anchor point and half-size of every inside bet that sits on a line or corner. */
function spotGeometry(bet) {
  const nums = bet.numbers;
  const LINE = { da: 0.16, db: 0.3 }; // on a line between two numbers along the layout
  const EDGE = { da: 0.27, db: 0.16 }; // on a line across the layout
  const DOT = { da: 0.17, db: 0.17 };
  switch (bet.type) {
    case 'split': {
      const [p, q] = nums;
      if (p === 0) return { a: 0, b: B(q) + 0.5, ...LINE };
      if (q === p + 3) return { a: A(p) + 1, b: B(p) + 0.5, ...LINE };
      return { a: A(p) + 0.5, b: B(p), ...EDGE }; // q = p + 1, p sits below q
    }
    case 'corner':
      return { a: A(nums[0]) + 1, b: B(nums[0]), ...DOT };
    case 'street':
      return { a: A(nums[0]) + 0.5, b: 3, ...EDGE };
    case 'sixline':
      return { a: A(nums[0]) + 1, b: 3, ...DOT };
    case 'trio':
      return { a: 0, b: nums.includes(1) ? 2 : 1, ...DOT };
    case 'firstfour':
      return { a: 0, b: 3, ...DOT };
    default:
      return null;
  }
}

/**
 * Every clickable bet position for an orientation, in board units.
 * kind: 'zero' | 'cell' | 'outside' | 'spot'
 */
export function buildLayout(orientation) {
  const o = orientation;
  const items = [];
  const zero = mapRect(o, { a0: -1, a1: 0, b0: 0, b1: 3 });
  items.push({ kind: 'zero', betId: 'straight:0', n: 0, rect: zero, anchor: center(zero) });
  for (let n = 1; n <= 36; n++) {
    const r = mapRect(o, { a0: A(n), a1: A(n) + 1, b0: B(n), b1: B(n) + 1 });
    items.push({ kind: 'cell', betId: `straight:${n}`, n, rect: r, anchor: center(r) });
  }
  for (const out of OUTSIDE) {
    const r = mapRect(o, out);
    items.push({ kind: 'outside', betId: out.id, label: out.label, diamond: out.diamond ?? null, rect: r, anchor: center(r) });
  }
  // Touch targets on a phone are short along the layout, so widen spots in that axis.
  const alongBoost = o === 'vertical' ? 1.3 : 1;
  for (const bet of BET_CATALOG.values()) {
    const g = spotGeometry(bet);
    if (!g) continue;
    const da = g.da < 0.2 ? g.da * alongBoost : g.da; // never widen the long edge spots
    const r = mapRect(o, { a0: g.a - da, a1: g.a + da, b0: g.b - g.db, b1: g.b + g.db });
    items.push({ kind: 'spot', betId: bet.id, rect: r, anchor: mapPoint(o, g.a, g.b) });
  }
  return items;
}

/**
 * Where chips sit on a betting position. Inside bets use the exact anchor; wide outside
 * bets (dozens, even-money) put chips toward one end so the printed label stays readable.
 */
export function chipAnchor(item) {
  if (item.kind !== 'outside') return item.anchor;
  const { x, y, w, h } = item.rect;
  if (w >= 1.9 * h) return { x: x + w * 0.84, y: y + h / 2 };
  if (h >= 1.9 * w) return { x: x + w / 2, y: y + h * 0.84 };
  return item.anchor;
}

/**
 * Where the dealer stands, in board units: just past the zero end of the layout (the wheel
 * side). Losing chips are swept there and payouts come from there.
 */
export function dealerPoint(orientation) {
  return mapPoint(orientation, -0.75, 1.5);
}
