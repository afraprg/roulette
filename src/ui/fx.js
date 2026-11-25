// Small presentation helpers shared by single player and multiplayer.

const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const euro = (n) => `€${Math.round(n).toLocaleString('en-US')}`;

/**
 * Shows a money amount in `el`, counting from the previous value when it changes.
 * The final text is always exact; with reduced motion the change is instant.
 */
export function setMoney(el, value, { animate = true } = {}) {
  const prev = el.dataset.value === undefined ? null : Number(el.dataset.value);
  if (prev === value) return;
  el.dataset.value = String(value);
  cancelAnimationFrame(el._raf ?? 0);
  if (prev === null || !animate || reduced()) {
    el.textContent = euro(value);
    return;
  }
  const start = performance.now();
  const dur = Math.min(900, 280 + Math.abs(value - prev) * 4);
  el.classList.remove('tick-up', 'tick-down');
  void el.offsetWidth; // restart the CSS flash
  el.classList.add(value > prev ? 'tick-up' : 'tick-down');
  const step = (t) => {
    const p = Math.min(1, (t - start) / dur);
    const e = 1 - (1 - p) ** 3;
    el.textContent = euro(prev + (value - prev) * e);
    if (p < 1) el._raf = requestAnimationFrame(step);
    else el.textContent = euro(value);
  };
  el._raf = requestAnimationFrame(step);
}

/** Phone layout: bring the wheel to the front while the ball is in play and just after it lands. */
export function createWheelFocus(holdMs = 1500) {
  let timer = null;
  return (phase) => {
    clearTimeout(timer);
    if (phase === 'spinning') document.body.classList.add('wheel-focus');
    else if (phase === 'result' && document.body.classList.contains('wheel-focus')) {
      timer = setTimeout(() => document.body.classList.remove('wheel-focus'), holdMs);
    } else document.body.classList.remove('wheel-focus');
  };
}
