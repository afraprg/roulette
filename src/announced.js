// Racetrack ("announced" / "call") bets. Each is a fixed pattern of ordinary layout bets,
// placed as chips on the layout exactly as a dealer would. Settlement therefore uses the
// standard payouts and the house edge stays 1/37.
//
// Chip patterns follow the standard French/European rulebook:
//   Voisins du Zéro  (17 numbers, 9 chips): 0/2/3 trio x2, 4/7, 12/15, 18/21, 19/22, 32/35, 25/26/28/29 corner x2
//   Tiers du Cylindre (12 numbers, 6 chips): 5/8, 10/11, 13/16, 23/24, 27/30, 33/36
//   Orphelins         (8 numbers, 5 chips): 1 straight, 6/9, 14/17, 17/20, 31/34
//   Jeu Zéro          (7 numbers, 4 chips): 0/3, 12/15, 26 straight, 32/35
//   Neighbours of n   (5 numbers, 5 chips): n and the two pockets either side on the wheel

import { neighbours, assertPocket } from './wheel.js';
import { getBet } from './bets.js';

export const ANNOUNCED = Object.freeze({
  voisins: {
    name: 'Voisins du Zéro',
    chips: [['trio:0-2-3', 2], ['split:4-7', 1], ['split:12-15', 1], ['split:18-21', 1], ['split:19-22', 1], ['split:32-35', 1], ['corner:25-26-28-29', 2]],
  },
  tiers: {
    name: 'Tiers du Cylindre',
    chips: [['split:5-8', 1], ['split:10-11', 1], ['split:13-16', 1], ['split:23-24', 1], ['split:27-30', 1], ['split:33-36', 1]],
  },
  orphelins: {
    name: 'Orphelins',
    chips: [['straight:1', 1], ['split:6-9', 1], ['split:14-17', 1], ['split:17-20', 1], ['split:31-34', 1]],
  },
  jeuzero: {
    name: 'Jeu Zéro',
    chips: [['split:0-3', 1], ['split:12-15', 1], ['straight:26', 1], ['split:32-35', 1]],
  },
});

export const NEIGHBOUR_RANGE = Object.freeze({ min: 1, max: 4, standard: 2 });

/**
 * Expands an announced bet into layout bets.
 * @param {'voisins'|'tiers'|'orphelins'|'jeuzero'|'neighbours'} key
 * @param {{ number?: number, count?: number }} [opts] for neighbours
 * @returns {{ key: string, label: string, chips: Array<{betId: string, units: number}>, units: number, numbers: number[] }}
 */
export function expandAnnounced(key, opts = {}) {
  let label;
  let chips;
  if (key === 'neighbours') {
    const n = opts.number;
    const count = opts.count ?? NEIGHBOUR_RANGE.standard;
    assertPocket(n);
    if (!Number.isInteger(count) || count < NEIGHBOUR_RANGE.min || count > NEIGHBOUR_RANGE.max) {
      throw new RangeError(`Neighbour count must be ${NEIGHBOUR_RANGE.min}–${NEIGHBOUR_RANGE.max}`);
    }
    const nums = neighbours(n, count);
    label = `${n} and ${count} neighbours`;
    chips = nums.map((x) => ({ betId: `straight:${x}`, units: 1 }));
  } else {
    const def = ANNOUNCED[key];
    if (!def) throw new Error(`Unknown announced bet: ${key}`);
    label = def.name;
    chips = def.chips.map(([betId, units]) => ({ betId, units }));
  }
  const numbers = [...new Set(chips.flatMap((c) => getBet(c.betId).numbers))].sort((a, b) => a - b);
  return { key, label, chips, units: chips.reduce((s, c) => s + c.units, 0), numbers };
}

/** The pockets of each racetrack sector, in wheel order (for drawing the racetrack). */
export const SECTORS = Object.freeze({
  voisins: [22, 18, 29, 7, 28, 12, 35, 3, 26, 0, 32, 15, 19, 4, 21, 2, 25],
  tiers: [27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33],
  orphelins: [1, 20, 14, 31, 9, 17, 34, 6],
  jeuzero: [12, 35, 3, 26, 0, 32, 15],
});
