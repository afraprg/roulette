// The dealer's hands at the end of a round, as presentation only: losing chips are swept off
// the layout, winners are paid next to their stakes, and the money then travels to its
// owner. Amounts always come from the round the game (or the server) already settled.
//
// Every step is timed with setTimeout, so a sequence follows the page clock (and the test
// clock); the Web Animations API only draws the movement and is never waited on.

const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Pacing of the end of a round, in ms from the moment the ball lands. */
export const SHOW = Object.freeze({
  HOLD: 1300, // number announced, marker placed, every chip still on the table
  SWEEP: 620, // one losing chip's trip to the dealer
  SWEEP_SPREAD: 320, // the sweep moves across the table rather than all at once
  GAP: 260,
  PAY: 460, // a payout stack slides in next to its winning stake
  PAY_STEP: 170,
  PAY_SPREAD_MAX: 700,
  ADMIRE: 520, // winners and their payouts side by side
  COLLECT: 680, // chips travel to the owner's balance
  COLLECT_STEP: 70,
  COLLECT_SPREAD_MAX: 320,
});

/** A cancellable timeline. After cancel(), pending waits never resolve and the sequence stops. */
export function createRun() {
  const timers = new Set();
  let cancelled = false;
  return {
    get cancelled() { return cancelled; },
    wait(ms) {
      return new Promise((resolve) => {
        if (cancelled) return;
        const id = setTimeout(() => { timers.delete(id); if (!cancelled) resolve(); }, Math.max(0, ms));
        timers.add(id);
      });
    },
    at(ms, fn) {
      if (cancelled) return;
      const id = setTimeout(() => { timers.delete(id); if (!cancelled) fn(); }, Math.max(0, ms));
      timers.add(id);
    },
    cancel() {
      cancelled = true;
      for (const id of timers) clearTimeout(id);
      timers.clear();
    },
  };
}

/** Spread `n` starts over at most `max` ms, `step` apart. */
export const stagger = (n, step, max) => (n <= 1 ? 0 : Math.min(step, max / (n - 1)));

const shown = (el) => Boolean(el?.isConnected && el.getClientRects().length && !reduced() && el.animate);

/** Moves a chip by (dx, dy) px and fades it out: a losing chip raked to the dealer. */
export function sweep(el, dx, dy, { duration = SHOW.SWEEP, delay = 0 } = {}) {
  if (!shown(el)) return;
  el.animate([
    { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 0 },
    { transform: `translate(${dx * 0.18}px, ${dy * 0.18}px) scale(1.04)`, opacity: 1, offset: 0.22 },
    { transform: `translate(${dx}px, ${dy}px) scale(0.78)`, opacity: 0, offset: 1 },
  ], { duration, delay, easing: 'cubic-bezier(.45,0,.35,1)', fill: 'both' });
}

/** A chip arrives from (dx, dy) px away: the dealer sets a payout down. */
export function arrive(el, dx, dy, { duration = SHOW.PAY, delay = 0 } = {}) {
  if (!shown(el)) return;
  el.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(0.9)`, opacity: 0, offset: 0 },
    { transform: `translate(${dx * 0.75}px, ${dy * 0.75}px) scale(0.95)`, opacity: 1, offset: 0.2 },
    { transform: 'translate(0, -3px) scale(1.04)', opacity: 1, offset: 0.85 },
    { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 1 },
  ], { duration, delay, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'both' });
}

/** A full-screen layer above the table for chips travelling between parts of the page. */
export function overlay() {
  let o = document.getElementById('fx-layer');
  if (!o) {
    o = document.createElement('div');
    o.id = 'fx-layer';
    o.className = 'fx-layer';
    o.setAttribute('aria-hidden', 'true');
    document.body.appendChild(o);
  }
  return o;
}

/**
 * Lifts a chip off the table and flies it to `target` (a balance, a seat). The chip leaves
 * the table at once; a copy makes the trip in the overlay.
 */
export function flyTo(el, target, { duration = SHOW.COLLECT, delay = 0 } = {}) {
  const ok = shown(el) && target?.getClientRects().length;
  const from = ok ? el.getBoundingClientRect() : null;
  el.remove();
  if (!ok) return;
  const to = target.getBoundingClientRect();
  const copy = el.cloneNode(true);
  copy.classList.remove('pop', 'winner');
  copy.removeAttribute('data-bet');
  Object.assign(copy.style, {
    position: 'fixed', left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`,
    margin: '0', fontSize: getComputedStyle(el).fontSize,
  });
  overlay().appendChild(copy);
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = to.top + to.height / 2 - (from.top + from.height / 2);
  const lift = Math.min(70, 20 + Math.hypot(dx, dy) * 0.12);
  copy.animate([
    { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 0 },
    { transform: `translate(${dx * 0.45}px, ${dy * 0.45 - lift}px) scale(1.12)`, opacity: 1, offset: 0.45 },
    { transform: `translate(${dx}px, ${dy}px) scale(0.5)`, opacity: 0.15, offset: 1 },
  ], { duration, delay, easing: 'cubic-bezier(.45,0,.25,1)', fill: 'both' });
  setTimeout(() => copy.remove(), delay + duration + 60);
}

/** Removes chips still travelling (a round ended early, the table was redrawn). */
export function clearOverlay() {
  document.getElementById('fx-layer')?.replaceChildren();
}

/**
 * Scrolls the page just enough to show `el` between the top bar and whatever covers the
 * bottom of the window (the dock, a result sheet), as a camera following the dealer's hands.
 */
export function bringIntoView(el) {
  if (!el?.isConnected || !el.getClientRects().length) return;
  const r = el.getBoundingClientRect();
  const hud = document.querySelector('.hud');
  const top = (hud ? hud.getBoundingClientRect().bottom : 0) + 12;
  let bottom = window.innerHeight - 12;
  for (const sel of ['.dock', 'body.show-result .slip-card']) {
    const c = document.querySelector(sel);
    if (c && c.getClientRects().length && getComputedStyle(c).position === 'fixed') bottom = Math.min(bottom, c.getBoundingClientRect().top - 12);
  }
  if (r.top >= top && r.bottom <= bottom) return;
  const target = r.top - (top + (bottom - top) * 0.4);
  window.scrollBy({ top: target, behavior: reduced() ? 'auto' : 'smooth' });
}
