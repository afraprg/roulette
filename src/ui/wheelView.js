// SVG roulette wheel with a simple, honest animation.
// The animation only *shows* an outcome that was already drawn; it never decides it.
// Wheel turns counter-clockwise, ball travels clockwise (opposite directions, as dealt),
// and the ball makes several laps before it drops.

import { WHEEL_ORDER, colorOf } from '../wheel.js';
import { STEP, pocketAt, dropTarget, easeOut } from './wheelMath.js';

const NS = 'http://www.w3.org/2000/svg';
const C = 150;
const R_OUT = 146;
const R_IN = 104;
const R_TRACK = 136; // ball while spinning
const R_POCKET = 112; // ball at rest
const FILL = { red: '#B3232B', black: '#17191B', green: '#11804A' };

function el(name, attrs = {}, parent) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (parent) parent.appendChild(node);
  return node;
}

function polar(r, deg) {
  const t = (deg * Math.PI) / 180;
  return [C + r * Math.sin(t), C - r * Math.cos(t)];
}

const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function createWheelView(container) {
  const svg = el('svg', { viewBox: '0 0 300 300', role: 'img', 'aria-label': 'Roulette wheel', class: 'wheel-svg' });
  el('circle', { cx: C, cy: C, r: 149, fill: '#2A1E12', stroke: '#B8913A', 'stroke-width': 2 }, svg);
  const rotor = el('g', {}, svg);
  const labels = [];
  WHEEL_ORDER.forEach((n, i) => {
    const m = i * STEP;
    const [x1, y1] = polar(R_OUT, m - STEP / 2);
    const [x2, y2] = polar(R_OUT, m + STEP / 2);
    const [x3, y3] = polar(R_IN, m + STEP / 2);
    const [x4, y4] = polar(R_IN, m - STEP / 2);
    el('path', {
      d: `M${x1} ${y1} A${R_OUT} ${R_OUT} 0 0 1 ${x2} ${y2} L${x3} ${y3} A${R_IN} ${R_IN} 0 0 0 ${x4} ${y4} Z`,
      fill: FILL[colorOf(n)],
      stroke: 'rgba(255,255,255,0.35)',
      'stroke-width': 0.8,
    }, rotor);
    const t = el('text', {
      x: C, y: C - 129, transform: `rotate(${m} ${C} ${C})`,
      'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'wheel-num',
    }, rotor);
    t.textContent = String(n);
    labels.push({ t, m });
  });
  el('circle', { cx: C, cy: C, r: R_IN, fill: '#13201B', stroke: '#B8913A', 'stroke-width': 1.5 }, rotor);
  el('circle', { cx: C, cy: C, r: 64, fill: '#1C2C25', stroke: '#2F4038', 'stroke-width': 1 }, rotor);
  el('path', { d: 'M150 96 L150 204 M96 150 L204 150', stroke: '#B8913A', 'stroke-width': 3, 'stroke-linecap': 'round' }, rotor);
  el('circle', { cx: C, cy: C, r: 13, fill: '#E8B84A' }, rotor);
  const ball = el('circle', { cx: C, cy: C - R_POCKET, r: 6.5, fill: '#FAFAF7', stroke: '#8C8C86', 'stroke-width': 1, class: 'wheel-ball' }, svg);
  container.replaceChildren(svg);

  // Animation state (degrees, clockwise positive).
  let wheelAngle = 0;
  let wheelSpeed = -14; // deg/s, idle drift, counter-clockwise
  let ballAbs = 0;
  let ballRadius = R_POCKET;
  let mode = 'rest'; // rest | spin | drop
  let restIndex = 0;
  let drop = null;
  let last = null;
  let raf = null;

  function draw() {
    rotor.setAttribute('transform', `rotate(${wheelAngle.toFixed(2)} ${C} ${C})`);
    const [bx, by] = polar(ballRadius, ballAbs);
    ball.setAttribute('cx', bx.toFixed(2));
    ball.setAttribute('cy', by.toFixed(2));
  }

  function frame(t) {
    const dt = last == null ? 0 : Math.min(0.1, (t - last) / 1000);
    last = t;
    wheelAngle += wheelSpeed * dt;
    if (mode === 'rest') {
      ballAbs = wheelAngle + restIndex * STEP;
      ballRadius = R_POCKET;
    } else if (mode === 'spin') {
      ballAbs += 470 * dt; // ~1.3 laps per second, clockwise
      ballRadius = R_TRACK;
    } else if (mode === 'drop') {
      const p = Math.min(1, (t - drop.start) / drop.duration);
      const e = easeOut(p);
      const rel = drop.rel0 + (drop.rel1 - drop.rel0) * e;
      ballAbs = wheelAngle + rel;
      ballRadius = p < 0.55 ? R_TRACK : R_TRACK + (R_POCKET - R_TRACK) * ((p - 0.55) / 0.45);
      if (p >= 1) {
        mode = 'rest';
        wheelSpeed = -14;
      }
    }
    draw();
    raf = requestAnimationFrame(frame);
  }

  function ensureRunning() {
    if (reducedMotion()) {
      cancelAnimationFrame(raf);
      raf = null;
      return false;
    }
    if (raf == null) {
      last = null;
      raf = requestAnimationFrame(frame);
    }
    return true;
  }

  function restOn(n) {
    restIndex = WHEEL_ORDER.indexOf(n);
    mode = 'rest';
    if (!ensureRunning()) {
      wheelAngle = -restIndex * STEP; // reduced motion: winning pocket at the top
      ballAbs = 0;
      ballRadius = R_POCKET;
      draw();
    }
  }

  return {
    element: svg,
    /**
     * Small wheels (phones) read numbers along the spokes, like a real wheel's pocket
     * labels, so each number can be much larger than when written across the narrow pocket.
     */
    setRadial(on) {
      svg.classList.toggle('radial', on);
      for (const { t, m } of labels) {
        t.setAttribute('transform', on ? `rotate(${m} ${C} ${C}) rotate(90 ${C} ${C - 125})` : `rotate(${m} ${C} ${C})`);
        t.setAttribute('y', String(on ? C - 125 : C - 129));
      }
    },
    /** Ball resting in pocket `n` (last result), wheel drifting slowly. */
    rest(n) {
      wheelSpeed = -14;
      restOn(n);
      svg.setAttribute('aria-label', `Roulette wheel, ball in ${n}`);
    },
    /** Dealer launches the ball: wheel counter-clockwise, ball clockwise on the track. */
    launch() {
      wheelSpeed = -60;
      mode = 'spin';
      svg.setAttribute('aria-label', 'Roulette wheel spinning');
      if (!ensureRunning()) draw();
    },
    /** Ball leaves the track and settles in the (already drawn) winning pocket. */
    drop(n, durationMs, { minLaps = 1.5 } = {}) {
      const idx = WHEEL_ORDER.indexOf(n);
      if (!ensureRunning()) {
        restOn(n);
        return;
      }
      if (mode !== 'spin') this.launch();
      const rel0 = ballAbs - wheelAngle;
      // Ball must still travel `minLaps` laps relative to the wheel before it settles
      // (manual spins launch and drop in one go, so they ask for more laps).
      const rel1 = dropTarget(rel0, n, minLaps);
      wheelSpeed = -45;
      drop = { start: performance.now(), duration: durationMs, rel0, rel1 };
      restIndex = idx;
      mode = 'drop';
    },
    /** Pocket currently under the ball and whether the ball is seated (for tests/audits). */
    inspect() {
      return { pocket: pocketAt(wheelAngle, ballAbs), seated: ballRadius === R_POCKET && mode === 'rest', mode };
    },
    destroy() {
      cancelAnimationFrame(raf);
      raf = null;
    },
  };
}
