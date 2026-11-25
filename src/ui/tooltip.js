// Bet tooltips float above the page, so the edge of the felt (which scrolls on narrow
// screens) can never cut them off. They sit below the hovered bet, or above it when there is
// no room below, and always stay inside the window.

const GAP = 10;

// A floating tooltip belongs to the spot under the pointer: hide it when the page moves.
let watching = false;
function hideOnScroll(tip) {
  if (watching) return;
  watching = true;
  addEventListener('scroll', () => { tip.hidden = true; }, { passive: true, capture: true });
}
const MARGIN = 8;

export function placeTooltip(tip, anchor) {
  if (!tip || !anchor) return;
  if (tip.parentElement !== document.body) document.body.appendChild(tip);
  tip.classList.add('floating');
  hideOnScroll(tip);
  tip.hidden = false;
  const a = anchor.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  // Keep clear of the fixed dock at the bottom of the window.
  const dock = document.querySelector('.dock');
  const bottom = dock && dock.getClientRects().length ? Math.min(vh, dock.getBoundingClientRect().top) : vh;
  let top = a.bottom + GAP;
  let below = true;
  if (top + t.height > bottom - MARGIN && a.top - GAP - t.height >= MARGIN) {
    top = a.top - GAP - t.height;
    below = false;
  }
  const left = Math.min(Math.max(a.left + a.width / 2 - t.width / 2, MARGIN), vw - t.width - MARGIN);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
  tip.dataset.side = below ? 'below' : 'above';
}
