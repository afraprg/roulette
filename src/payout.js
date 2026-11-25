// Settlement of a layout of bets against a winning number.
// All amounts are whole euros (chips are €1..€50), so integer arithmetic is exact.

import { getBet, betWins } from './bets.js';
import { assertPocket } from './wheel.js';

/**
 * @param {Record<string, number>} layout betId -> stake
 * @param {number} winning winning pocket 0..36
 * @returns {{
 *   lines: Array<{betId: string, label: string, type: string, stake: number, won: boolean, winnings: number}>,
 *   totalStake: number,
 *   totalWinnings: number, // profit on winning bets, excluding their stakes
 *   winningStake: number,  // stakes of winning bets (they stay on the table)
 *   lostStake: number,     // stakes collected by the house
 *   net: number            // totalWinnings - lostStake
 * }}
 */
export function settle(layout, winning) {
  assertPocket(winning);
  const lines = [];
  let totalStake = 0;
  let totalWinnings = 0;
  let winningStake = 0;
  let lostStake = 0;
  for (const [betId, stake] of Object.entries(layout)) {
    if (!Number.isInteger(stake) || stake <= 0) throw new RangeError(`Bad stake on ${betId}: ${stake}`);
    const bet = getBet(betId);
    const won = betWins(bet, winning);
    const winnings = won ? stake * bet.payout : 0;
    totalStake += stake;
    if (won) {
      totalWinnings += winnings;
      winningStake += stake;
    } else {
      lostStake += stake;
    }
    lines.push({ betId, label: bet.label, type: bet.type, stake, won, winnings });
  }
  return { lines, totalStake, totalWinnings, winningStake, lostStake, net: totalWinnings - lostStake };
}

/** Expected return per €1 staked on a bet, computed exactly over the 37 pockets. */
export function expectedReturn(betId) {
  const bet = getBet(betId);
  const wins = bet.numbers.length;
  // P(win) * (payout + 1) = wins/37 * (payout + 1)
  return (wins * (bet.payout + 1)) / 37;
}
