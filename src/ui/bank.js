// The dealer's float: chip stacks on the table around the wheel, as at a real roulette table.
// Losing chips are swept into it, payouts are taken from it. It is a picture of the round
// only — the game's own accounting never reads it — and it starts afresh with each page.
//
// Four piles sit in the corners around the wheel. Each colour (a chip value in single player,
// a player's colour in multiplayer) gets its own stack; the house's own stacks start the float.

const PILES = [
  { x: 0.075, y: 0.93 }, // bottom left (the dealer's side on the wide table)
  { x: 0.925, y: 0.93 },
  { x: 0.075, y: 0.075 },
  { x: 0.925, y: 0.075 },
];
const PER_PILE = 4;
const MAX_CHIPS = 14;
const HOUSE = { color: '#C9A24A', edge: '#FBF0CF' };

/**
 * @param {HTMLElement} stage   the wheel's stage (positioned), the float is drawn inside it
 * @param {HTMLElement} wheelBox the element the wheel fills; the float follows its box
 */
export function createBank(stage, wheelBox) {
  const el = document.createElement('div');
  el.className = 'bank';
  el.setAttribute('aria-hidden', 'true');
  const piles = PILES.map((p) => {
    const pile = document.createElement('div');
    pile.className = 'bank-pile';
    pile.style.left = `${p.x * 100}%`;
    pile.style.top = `${p.y * 100}%`;
    el.appendChild(pile);
    return pile;
  });
  stage.appendChild(el);
  const stacks = new Map(); // key -> { el, chips }

  function sync() {
    Object.assign(el.style, {
      left: `${wheelBox.offsetLeft}px`, top: `${wheelBox.offsetTop}px`,
      width: `${wheelBox.offsetWidth}px`, height: `${wheelBox.offsetHeight}px`,
    });
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null;
  ro?.observe(wheelBox);
  ro?.observe(stage);
  sync();

  function paint(s) {
    s.el.style.setProperty('--n', String(Math.max(0, Math.min(MAX_CHIPS, s.chips))));
    s.el.classList.toggle('empty', s.chips <= 0);
  }

  /** The stack for a colour, created in the emptiest pile the first time it is needed. */
  function stackFor(key, color, edge) {
    let s = stacks.get(key);
    if (!s) {
      const pile = [...piles].sort((a, b) => a.childElementCount - b.childElementCount)[0];
      const node = document.createElement('span');
      node.className = 'bank-stack';
      node.style.setProperty('--pc', color);
      node.style.setProperty('--pfg', edge);
      if (pile.childElementCount < PER_PILE) pile.appendChild(node);
      s = { el: node, chips: 0, floor: 0 };
      stacks.set(key, s);
      paint(s);
    }
    return s;
  }

  function reset() {
    stacks.clear();
    for (const p of piles) p.replaceChildren();
    // The house float: one stack per pile, so the first payouts have something to come from.
    piles.forEach((_, i) => { const s = stackFor(`house${i}`, HOUSE.color, HOUSE.edge); s.chips = 9; s.floor = 6; paint(s); });
  }
  reset();

  return {
    element: el,
    sync,
    reset,
    /** Where chips of this colour land (the top of its stack). */
    target(key, color, edge) {
      return stackFor(key, color, edge).el;
    },
    /** Chips have landed on a colour's stack. */
    add(key, chips) {
      const s = stacks.get(key);
      if (!s) return;
      s.chips = Math.min(MAX_CHIPS, s.chips + chips);
      paint(s);
    },
    /**
     * The dealer takes `chips` for a payout from the fullest stack (lost chips are paid out
     * again first, as at a real table); returns that stack. The house's own stacks are topped
     * up from the cash box, so the float never runs dry.
     */
    take(chips) {
      const s = [...stacks.values()].filter((x) => x.el.isConnected).sort((a, b) => (b.chips - b.floor) - (a.chips - a.floor))[0];
      if (!s) return el;
      s.chips = Math.max(s.floor || 1, s.chips - chips);
      paint(s);
      return s.el;
    },
    destroy() {
      ro?.disconnect();
      el.remove();
    },
  };
}

/** How many chips a stake of `amount` adds to a stack (bigger stakes, a few more chips). */
export const chipsFor = (amount) => 1 + (amount >= 10) + (amount >= 25) + (amount >= 100);
