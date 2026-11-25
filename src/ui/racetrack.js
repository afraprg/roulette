// Geometry of the racetrack (the oval of call bets), independent of the DOM.
//
// Logical units: u in [0, 17] runs along the oval (left cap 0..1, 15 cells, right cap 16..17),
// v in [0, 5] across it (top row 0..1, inner sectors 1..4, bottom row 4..5).
// Numbers run clockwise in wheel order: top row left -> right, right cap top -> bottom,
// bottom row right -> left, left cap bottom -> top.
// Horizontal (desktop): x = u, y = v (17 x 5).  Vertical (mobile, zero on top): x = v, y = 17 - u (5 x 17).

export const TRACK = Object.freeze({
  top: [16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3],
  right: [26, 0, 32],
  bottom: [8, 30, 11, 36, 13, 27, 6, 34, 17, 25, 2, 21, 4, 19, 15], // listed left -> right
  left: [24, 5, 10, 23], // listed top -> bottom
});

// Inner sectors as polygons in (u, v); boundaries follow the numbers on each side.
const SECTOR_POLYS = {
  tiers: [[1, 1], [3, 1], [7, 4], [1, 4]],
  orphelins: [[3, 1], [8, 1], [10, 4], [7, 4]],
  voisins: [[8, 1], [16, 1], [16, 4], [10, 4]],
  jeuzero: [[13, 1], [16, 1], [16, 4], [15, 4]], // drawn on top of Voisins
};
const SECTOR_LABELS = {
  tiers: { text: 'TIERS', u: 3.4, v: 2.5 },
  orphelins: { text: 'ORPHELINS', u: 7, v: 2.5 },
  voisins: { text: 'VOISINS', u: 11.4, v: 2.5 },
  jeuzero: { text: 'ZÉRO', u: 14.9, v: 2.5 },
};

export function trackSize(orientation) {
  return orientation === 'vertical' ? { w: 5, h: 17 } : { w: 17, h: 5 };
}

function mapRect(o, u0, u1, v0, v1) {
  return o === 'vertical'
    ? { x: v0, y: 17 - u1, w: v1 - v0, h: u1 - u0 }
    : { x: u0, y: v0, w: u1 - u0, h: v1 - v0 };
}

function mapPoint(o, u, v) {
  return o === 'vertical' ? { x: v, y: 17 - u } : { x: u, y: v };
}

/** Cells, sectors (with clip-path polygons relative to the inner box) and labels. */
export function buildTrack(orientation) {
  const o = orientation;
  const cells = [];
  TRACK.top.forEach((n, j) => cells.push({ n, rect: mapRect(o, 1 + j, 2 + j, 0, 1) }));
  TRACK.bottom.forEach((n, j) => cells.push({ n, rect: mapRect(o, 1 + j, 2 + j, 4, 5) }));
  TRACK.left.forEach((n, k) => cells.push({ n, rect: mapRect(o, 0, 1, k * 1.25, (k + 1) * 1.25) }));
  TRACK.right.forEach((n, k) => cells.push({ n, rect: mapRect(o, 16, 17, (k * 5) / 3, ((k + 1) * 5) / 3) }));

  const inner = mapRect(o, 1, 16, 1, 4);
  const pct = ([u, v]) => (o === 'vertical'
    ? `${(((v - 1) / 3) * 100).toFixed(3)}% ${(((16 - u) / 15) * 100).toFixed(3)}%`
    : `${(((u - 1) / 15) * 100).toFixed(3)}% ${(((v - 1) / 3) * 100).toFixed(3)}%`);
  const sectors = Object.entries(SECTOR_POLYS).map(([key, pts]) => ({
    key,
    clip: `polygon(${pts.map(pct).join(', ')})`,
    label: SECTOR_LABELS[key].text,
    labelAt: mapPoint(o, SECTOR_LABELS[key].u, SECTOR_LABELS[key].v),
  }));
  return { cells, inner, sectors };
}
