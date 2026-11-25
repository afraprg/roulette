// The chip tray: your balance as stacks of chips on a small wooden rail, like the stacks in
// front of you at a real wheel. A full stack is a round amount (€20 to start with); a shorter
// stack holds the rest. When the balance grows past what a few stacks can show, each stack
// is worth more, so the tray never overflows. The exact amount is always written beside it.

const UNITS = [20, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];
export const MAX_STACKS = 6;

const euro = (n) => `€${Math.round(n).toLocaleString('en-US')}`;

/** How `amount` is shown: stacks worth `unit` each, `full` of them, then `rest` in a short one. */
export function trayPlan(amount, maxStacks = MAX_STACKS) {
  const a = Math.max(0, Math.round(amount));
  const unit = UNITS.find((u) => Math.ceil(a / u) <= maxStacks) ?? UNITS[UNITS.length - 1];
  return { unit, full: Math.min(maxStacks, Math.floor(a / unit)), rest: a % unit };
}

/**
 * @param {HTMLElement} root   element with .tray-amount and .tray-rail inside
 */
export function createTray(root) {
  const amountEl = root.querySelector('.tray-amount');
  const rail = root.querySelector('.tray-rail');
  let shown = null;
  return {
    set(amount) {
      if (amount === shown) return;
      shown = amount;
      const { unit, full, rest } = trayPlan(amount);
      const heights = [...Array(full).fill(1), ...(rest > 0 ? [rest / unit] : [])];
      // Reuse stacks so a change animates (heights transition) instead of redrawing.
      while (rail.childElementCount > heights.length) rail.lastElementChild.remove();
      while (rail.childElementCount < heights.length) {
        const s = document.createElement('span');
        s.className = 'tray-stack';
        s.style.setProperty('--fill', '0');
        rail.appendChild(s);
      }
      // Next frame, so new stacks grow from the rail rather than appearing at full height.
      const apply = () => heights.forEach((h, i) => rail.children[i]?.style.setProperty('--fill', String(Math.max(0.12, h))));
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
      else apply();
      rail.dataset.empty = String(heights.length === 0);
      if (amountEl) amountEl.textContent = euro(amount);
      const parts = [full ? `${full} stack${full === 1 ? '' : 's'} of ${euro(unit)}` : '', rest ? `${euro(rest)} more` : ''].filter(Boolean).join(' and ');
      root.setAttribute('aria-label', `Your chips: ${euro(amount)}${parts ? `, ${parts}` : ''}`);
      root.title = `1 stack = ${euro(unit)}`;
    },
  };
}
