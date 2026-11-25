// The dealer's hands at the end of a round, as presentation only: losing chips are swept off
// the layout into the float beside the wheel, winners are paid from it next to their stakes,
// and the money then travels to its owner. Amounts always come from the round the game (or the server) already settled.
//
// Every step is timed with setTimeout, so a sequence follows the page clock (and the test
// clock); the Web Animations API only draws the movement and is never waited on.

const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Pacing of the end of a round, in ms from the moment the ball lands. */
export const SHOW = Object.freeze({
  HOLD: 1300, // number announced, marker placed, every chip still on the table
  SWEEP: 700, // one losing chip's trip to the dealer's float by the wheel
  SWEEP_SPREAD: 320, // the sweep moves across the table rather than all at once
  GAP: 260,
  PAY: 620, // a payout travels from the float to its winning stake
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

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A copy of `el` in the overlay, placed over `rect` (the original stays where it is). */
function copyOver(el, rect) {
  const copy = el.cloneNode(true);
  copy.classList.remove('pop', 'winner');
  copy.removeAttribute('data-bet');
  copy.removeAttribute('data-payout');
  Object.assign(copy.style, {
    position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
    margin: '0', fontSize: getComputedStyle(el).fontSize, visibility: 'visible',
  });
  overlay().appendChild(copy);
  return copy;
}

/**
 * Lifts a chip off the table and flies it to `target`. The chip leaves the table at once; a
 * copy makes the trip in the overlay. `land: true` sets it down on top of a stack (the
 * dealer's float, which then grows); otherwise it shrinks into the target (a balance, a seat).
 */
export function flyTo(el, target, { duration = SHOW.COLLECT, delay = 0, land = false } = {}) {
  const ok = shown(el) && target?.isConnected && target.getClientRects().length;
  const from = ok ? el.getBoundingClientRect() : null;
  el.remove();
  if (!ok) return;
  const to = target.getBoundingClientRect();
  const copy = copyOver(el, from);
  const dx = to.left + to.width / 2 - (from.left + from.width / 2);
  const dy = (land ? to.top : to.top + to.height / 2) - (from.top + from.height / 2);
  const lift = Math.min(70, 20 + Math.hypot(dx, dy) * 0.12);
  const end = land ? clamp(to.width / from.width, 0.3, 1) : 0.5;
  copy.animate([
    { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 0 },
    { transform: `translate(${dx * 0.45}px, ${dy * 0.45 - lift}px) scale(1.1)`, opacity: 1, offset: 0.45 },
    { transform: `translate(${dx}px, ${dy}px) scale(${end})`, opacity: land ? 1 : 0.15, offset: 1 },
  ], { duration, delay, easing: 'cubic-bezier(.45,0,.25,1)', fill: 'both' });
  setTimeout(() => copy.remove(), delay + duration + 40);
}

/**
 * The dealer brings `el` (already in its place on the table, e.g. a payout) from the top of
 * `source` (a stack in the float). `el` stays hidden until the copy arrives.
 */
export function flyFrom(source, el, { duration = SHOW.PAY, delay = 0 } = {}) {
  if (!shown(el) || !source?.isConnected || !source.getClientRects().length) { el.style.visibility = ''; return; }
  const to = el.getBoundingClientRect();
  const from = source.getBoundingClientRect();
  el.style.visibility = 'hidden';
  const copy = copyOver(el, to);
  const dx = from.left + from.width / 2 - (to.left + to.width / 2);
  const dy = from.top - (to.top + to.height / 2);
  const lift = Math.min(70, 20 + Math.hypot(dx, dy) * 0.12);
  copy.animate([
    { transform: `translate(${dx}px, ${dy}px) scale(${clamp(from.width / to.width, 0.3, 1)})`, opacity: 1, offset: 0 },
    { transform: `translate(${dx * 0.55}px, ${dy * 0.55 - lift}px) scale(1.1)`, opacity: 1, offset: 0.5 },
    { transform: 'translate(0, -3px) scale(1.03)', opacity: 1, offset: 0.88 },
    { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 1 },
  ], { duration, delay, easing: 'cubic-bezier(.3,.6,.25,1)', fill: 'both' });
  setTimeout(() => { el.style.visibility = ''; copy.remove(); }, delay + duration);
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
