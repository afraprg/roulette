// The roulette wheel: layered SVG rendering and an honest animation.
//
// The animation only *shows* an outcome that was already drawn; it never decides it.
// The wheel turns counter-clockwise and the ball travels clockwise, as dealt. The ball's
// path is computed relative to the wheel, so it always settles in the drawn pocket.
//
// Layers (bottom to top), all sharing one 400×400 coordinate system:
//   bowl   static wooden bowl, ball track and deflectors
//   rotor  pockets, numbers, cone and turret; rotated with a CSS transform (GPU-composited)
//   glow   the winning-pocket highlight; rotates with the rotor
//   light  static lighting, so reflections stay put while the wheel turns
//   ball   the ball and its shadow

import { WHEEL_ORDER, colorOf } from '../wheel.js';
import { STEP, pocketAt, dropTarget } from './wheelMath.js';

const NS = 'http://www.w3.org/2000/svg';
const C = 200;
const R = { bowl: 198, track: 178, rotor: 156, num: 140, mid: 124, pocket: 111, cone: 98, ballTrack: 167 };
const POCKET = {
  red: ['#BC1F2C', '#7C101A'],
  black: ['#1B1D21', '#0A0B0D'],
  green: ['#10904F', '#0A5F35'],
};
const IDLE_SPEED = -9; // deg/s, slow drift
const SPIN_SPEED = -62;

let uid = 0;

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

function wedge(r1, r2, a1, a2) {
  const [x1, y1] = polar(r2, a1);
  const [x2, y2] = polar(r2, a2);
  const [x3, y3] = polar(r1, a2);
  const [x4, y4] = polar(r1, a1);
  return `M${x1.toFixed(2)} ${y1.toFixed(2)} A${r2} ${r2} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L${x3.toFixed(2)} ${y3.toFixed(2)} A${r1} ${r1} 0 0 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;
}

function gradient(defs, kind, id, attrs, stops) {
  const g = el(kind, { id, ...attrs }, defs);
  for (const [offset, color, opacity] of stops) el('stop', { offset, 'stop-color': color, ...(opacity === undefined ? {} : { 'stop-opacity': opacity }) }, g);
  return `url(#${id})`;
}

function layer(cls) {
  return el('svg', { viewBox: '0 0 400 400', class: `wheel-layer ${cls}`, 'aria-hidden': 'true', focusable: 'false' });
}

const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const lerp = (a, b, t) => a + (b - a) * t;
const easeOutCubic = (p) => 1 - (1 - p) ** 3;
/** Deceleration of the ball relative to the wheel. */
const decel = (p) => 1 - (1 - p) ** 2.6;
function bounceOut(x) {
  const n = 7.5625;
  const d = 2.75;
  if (x < 1 / d) return n * x * x;
  if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
  if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
  return n * (x -= 2.625 / d) * x + 0.984375;
}

/**
 * @param {HTMLElement} container
 * @param {{ decorative?: boolean, onTick?: (strength: number) => void, onLand?: () => void, onRoll?: (level: number) => void }} [opts]
 */
export function createWheelView(container, opts = {}) {
  const id = `w${++uid}`;
  const root = document.createElement('div');
  root.className = 'wheel';
  if (opts.decorative) root.setAttribute('aria-hidden', 'true');
  else { root.setAttribute('role', 'img'); root.setAttribute('aria-label', 'Roulette wheel'); }

  // ---- bowl (static)
  const bowl = layer('wheel-bowl');
  const bd = el('defs', {}, bowl);
  const user = { gradientUnits: 'userSpaceOnUse', cx: C, cy: C };
  const wood = gradient(bd, 'radialGradient', `${id}wood`, { ...user, r: R.bowl }, [
    [0.895, '#120904'], [0.915, '#5E3D21'], [0.95, '#8A5C32'], [0.975, '#4A2E17'], [1, '#160C05'],
  ]);
  const track = gradient(bd, 'radialGradient', `${id}track`, { ...user, r: R.track }, [
    [0.86, '#040405'], [0.9, '#17181B'], [0.955, '#2D3035'], [0.99, '#101113'], [1, '#050506'],
  ]);
  const brassLin = gradient(bd, 'linearGradient', `${id}brass`, { x1: 0, y1: 0, x2: 1, y2: 1 }, [
    [0, '#F7E6AE'], [0.35, '#D8B25A'], [0.7, '#8C6A26'], [1, '#E3C678'],
  ]);
  el('circle', { cx: C, cy: C, r: R.bowl, fill: wood }, bowl);
  el('circle', { cx: C, cy: C, r: R.bowl - 0.75, fill: 'none', stroke: 'rgba(255,236,190,0.28)', 'stroke-width': 1.5 }, bowl);
  el('circle', { cx: C, cy: C, r: R.track, fill: track }, bowl);
  el('circle', { cx: C, cy: C, r: R.track, fill: 'none', stroke: brassLin, 'stroke-width': 1.6 }, bowl);
  // Deflectors on the ball track, alternating orientation as on a real wheel.
  for (let i = 0; i < 8; i++) {
    const a = i * 45 + 22.5;
    const [x, y] = polar(R.ballTrack + 1, a);
    const long = i % 2 === 0;
    el('rect', {
      x: x - (long ? 2.2 : 5.5), y: y - (long ? 5.5 : 2.2), width: long ? 4.4 : 11, height: long ? 11 : 4.4, rx: 2,
      fill: brassLin, transform: `rotate(${a} ${x} ${y})`, opacity: 0.9,
    }, bowl);
  }

  // ---- rotor (rotates)
  const rotor = layer('wheel-rotor');
  const rd = el('defs', {}, rotor);
  const cone = gradient(rd, 'radialGradient', `${id}cone`, { ...user, r: R.cone }, [
    [0, '#7A5029'], [0.22, '#5E3B1D'], [0.75, '#34200F'], [1, '#1D1108'],
  ]);
  const brass = gradient(rd, 'linearGradient', `${id}rb`, { x1: 0, y1: 0, x2: 1, y2: 1 }, [
    [0, '#F7E6AE'], [0.35, '#D8B25A'], [0.7, '#8C6A26'], [1, '#E3C678'],
  ]);
  const hub = gradient(rd, 'radialGradient', `${id}hub`, { cx: 0.38, cy: 0.34, r: 0.75 }, [
    [0, '#FFF3C4'], [0.4, '#DDB95F'], [1, '#7A5A1E'],
  ]);
  WHEEL_ORDER.forEach((n, i) => {
    const [outer, inner] = POCKET[colorOf(n)];
    const a1 = i * STEP - STEP / 2;
    const a2 = i * STEP + STEP / 2;
    el('path', { d: wedge(R.mid, R.rotor, a1, a2), fill: outer }, rotor);
    el('path', { d: wedge(R.cone, R.mid, a1, a2), fill: inner }, rotor);
  });
  WHEEL_ORDER.forEach((_, i) => {
    const a = i * STEP - STEP / 2;
    const [x1, y1] = polar(R.cone, a);
    const [x2, y2] = polar(R.mid, a);
    const [x3, y3] = polar(R.rotor, a);
    el('line', { x1, y1, x2, y2, stroke: brass, 'stroke-width': 1.7, 'stroke-linecap': 'round' }, rotor);
    el('line', { x1: x2, y1: y2, x2: x3, y2: y3, stroke: 'rgba(250,236,196,0.5)', 'stroke-width': 0.7 }, rotor);
  });
  el('circle', { cx: C, cy: C, r: R.rotor, fill: 'none', stroke: brass, 'stroke-width': 2.4 }, rotor);
  el('circle', { cx: C, cy: C, r: R.mid, fill: 'none', stroke: brass, 'stroke-width': 1.1 }, rotor);
  const labels = WHEEL_ORDER.map((n, i) => {
    const t = el('text', { x: C, y: C - R.num, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'wheel-num' }, rotor);
    t.textContent = String(n);
    return { t, m: i * STEP };
  });
  el('circle', { cx: C, cy: C, r: R.cone, fill: cone, stroke: brass, 'stroke-width': 2.4 }, rotor);
  el('circle', { cx: C, cy: C, r: 62, fill: 'none', stroke: 'rgba(240,214,150,0.22)', 'stroke-width': 1 }, rotor);
  // Turret: four arms with knobs, and a domed hub.
  for (let i = 0; i < 4; i++) {
    const g = el('g', { transform: `rotate(${i * 90 + 45} ${C} ${C})` }, rotor);
    el('rect', { x: C - 3.2, y: C - 66, width: 6.4, height: 66, rx: 3.2, fill: brass }, g);
    el('circle', { cx: C, cy: C - 66, r: 7.5, fill: hub }, g);
  }
  el('circle', { cx: C, cy: C, r: 25, fill: hub, stroke: 'rgba(60,40,10,0.6)', 'stroke-width': 1 }, rotor);
  el('circle', { cx: C, cy: C, r: 14, fill: 'none', stroke: 'rgba(70,48,12,0.55)', 'stroke-width': 1.4 }, rotor);
  el('circle', { cx: C - 5, cy: C - 6, r: 5, fill: 'rgba(255,250,225,0.75)' }, rotor);

  // ---- winning-pocket glow (rotates with the rotor)
  const glow = layer('wheel-glow');
  const glowPath = el('path', { class: 'wheel-win', d: '', fill: 'rgba(255,224,140,0.26)', stroke: '#FFE08C', 'stroke-width': 3, 'stroke-linejoin': 'round' }, glow);

  // ---- static lighting
  const light = layer('wheel-light');
  const ld = el('defs', {}, light);
  const sheen = gradient(ld, 'linearGradient', `${id}sheen`, { x1: 0.15, y1: 0.05, x2: 0.85, y2: 0.95 }, [
    [0, '#FFFFFF', 0.2], [0.42, '#FFFFFF', 0], [0.6, '#000000', 0], [1, '#000000', 0.34],
  ]);
  const vign = gradient(ld, 'radialGradient', `${id}vign`, { ...user, r: R.rotor }, [
    [0.6, '#000000', 0], [0.93, '#000000', 0], [1, '#000000', 0.42],
  ]);
  el('circle', { cx: C, cy: C, r: R.rotor, fill: sheen }, light);
  el('circle', { cx: C, cy: C, r: R.rotor, fill: vign }, light);

  // ---- ball
  const ballLayer = layer('wheel-ball-layer');
  const bld = el('defs', {}, ballLayer);
  const ballFill = gradient(bld, 'radialGradient', `${id}ball`, { cx: 0.36, cy: 0.32, r: 0.8 }, [
    [0, '#FFFFFF'], [0.55, '#ECEBE4'], [1, '#9D9C94'],
  ]);
  const shadow = el('ellipse', { rx: 7.5, ry: 6, fill: 'rgba(0,0,0,0.5)' }, ballLayer);
  const ball = el('circle', { r: 7, fill: ballFill, class: 'wheel-ball' }, ballLayer);

  root.append(bowl, rotor, glow, light, ballLayer);
  container.replaceChildren(root);

  // ---------------------------------------------------------------- numbers orientation
  let radial = null;
  function setRadial(on) {
    if (on === radial) return;
    radial = on;
    root.classList.toggle('radial', on);
    for (const { t, m } of labels) {
      t.setAttribute('transform', on ? `rotate(${m} ${C} ${C}) rotate(90 ${C} ${C - R.num})` : `rotate(${m} ${C} ${C})`);
    }
  }
  setRadial(false);
  // Small wheels read numbers along the spokes so they can be larger.
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(([e]) => { if (e.contentRect.width > 0) setRadial(e.contentRect.width < 236); }) : null;
  ro?.observe(root);

  // ---------------------------------------------------------------- animation state
  let wheelAngle = opts.decorative ? 0 : -14;
  let wheelSpeed = IDLE_SPEED;
  let wheelTarget = IDLE_SPEED;
  let ballAbs = 0;
  let ballR = R.pocket;
  let mode = 'rest'; // rest | spin | drop
  let restIndex = 0;
  let spinT = 0;
  let spinR0 = R.pocket;
  let drop = null;
  let last = null;
  let raf = null;
  let winIndex = null;

  function draw() {
    const rot = `rotate(${wheelAngle.toFixed(3)}deg)`;
    rotor.style.transform = rot;
    glow.style.transform = rot;
    const [bx, by] = polar(ballR, ballAbs);
    ball.setAttribute('cx', bx.toFixed(2));
    ball.setAttribute('cy', by.toFixed(2));
    shadow.setAttribute('cx', (bx + 2.2).toFixed(2));
    shadow.setAttribute('cy', (by + 3.2).toFixed(2));
  }

  function frame(t) {
    const dt = last == null ? 0 : Math.min(0.1, (t - last) / 1000);
    last = t;
    wheelSpeed += (wheelTarget - wheelSpeed) * Math.min(1, dt * 1.5);
    wheelAngle += wheelSpeed * dt;
    if (mode === 'rest') {
      ballAbs = wheelAngle + restIndex * STEP;
      ballR = R.pocket;
    } else if (mode === 'spin') {
      // Ball on the track while bets are still open: quick launch, then it slowly loses speed.
      spinT += dt;
      const k = clamp01(spinT / 0.5);
      const speed = (390 + 150 * Math.exp(-spinT / 5)) * easeOutCubic(k);
      ballAbs += speed * dt;
      ballR = lerp(spinR0, R.ballTrack, easeOutCubic(k));
      spin.speed = speed;
      opts.onRoll?.(clamp01(speed / 540));
    } else if (mode === 'drop') {
      const p = clamp01((t - drop.start) / drop.duration);
      // Relative to the wheel: decelerate to the drawn pocket, with a little rattle as it settles.
      const q = clamp01((p - 0.72) / 0.28);
      const rattle = Math.sin(q * Math.PI * 5) * (1 - q) ** 2 * 2.4;
      const rel = drop.rel0 + (drop.rel1 - drop.rel0) * decel(p) + rattle;
      ballAbs = wheelAngle + rel;
      if (p < 0.08) ballR = lerp(drop.r0, R.ballTrack, easeOutCubic(p / 0.08));
      else if (p < 0.56) ballR = R.ballTrack;
      else ballR = lerp(R.ballTrack, R.pocket, bounceOut((p - 0.56) / 0.44));
      opts.onRoll?.(p < 0.56 ? clamp01((1 - p) * 1.3) : 0);
      const cell = Math.floor(rel / STEP);
      if (p > 0.5 && cell !== drop.cell) opts.onTick?.(clamp01(1.15 - p));
      drop.cell = cell;
      if (p >= 1) {
        mode = 'rest';
        wheelTarget = IDLE_SPEED;
        opts.onRoll?.(0);
        opts.onLand?.();
      }
    }
    draw();
    raf = requestAnimationFrame(frame);
  }
  const spin = { speed: 0 };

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

  function place(n) {
    if (mode !== 'rest') opts.onRoll?.(0); // the ball stops here, and so does its sound
    restIndex = WHEEL_ORDER.indexOf(n);
    mode = 'rest';
    wheelTarget = IDLE_SPEED;
    if (!ensureRunning()) {
      wheelAngle = -restIndex * STEP; // reduced motion: the pocket with the ball sits at the top
      ballAbs = 0;
      ballR = R.pocket;
      draw();
    }
  }

  function showWin() {
    if (winIndex == null) { glow.classList.remove('on'); return; }
    glowPath.setAttribute('d', wedge(R.cone + 1, R.rotor - 1, winIndex * STEP - STEP / 2, winIndex * STEP + STEP / 2));
    glow.classList.add('on');
  }

  place(0);
  draw();

  return {
    element: root,
    /** Kept for callers; the wheel now picks the number orientation from its own size. */
    setRadial() {},
    /** Ball resting in pocket `n`, wheel drifting slowly. */
    rest(n) {
      // The table may announce the number a frame before the ball's last bounce is drawn:
      // let that bounce finish (and the landing be heard) instead of snapping the ball.
      if (mode === 'drop' && restIndex === WHEEL_ORDER.indexOf(n) && drop.start + drop.duration - performance.now() < 400) return;
      place(n);
      if (!opts.decorative) root.setAttribute('aria-label', `Roulette wheel, ball in ${n}`);
    },
    /** Lights up (or clears, with null) the winning pocket. */
    highlight(n) {
      winIndex = n == null ? null : WHEEL_ORDER.indexOf(n);
      showWin();
    },
    /** Dealer launches the ball: wheel counter-clockwise, ball clockwise on the track. */
    launch() {
      if (!ensureRunning()) return;
      if (mode === 'spin') return;
      wheelTarget = SPIN_SPEED;
      spinT = 0;
      spinR0 = ballR;
      mode = 'spin';
      if (!opts.decorative) root.setAttribute('aria-label', 'Roulette wheel spinning');
    },
    /** The ball leaves the track and settles in the (already drawn) pocket `n`. */
    drop(n, durationMs, { minLaps = 1.5 } = {}) {
      const idx = WHEEL_ORDER.indexOf(n);
      if (!ensureRunning()) {
        place(n);
        return;
      }
      const rel0 = ballAbs - wheelAngle;
      let rel1 = dropTarget(rel0, n, minLaps);
      if (mode === 'spin') {
        // Keep the ball's speed continuous: pick the lap count whose starting speed is closest.
        const current = spin.speed - wheelSpeed;
        const startSpeed = (r) => (2.6 * (r - rel0)) / (durationMs / 1000);
        while (Math.abs(startSpeed(rel1 + 360) - current) < Math.abs(startSpeed(rel1) - current)) rel1 += 360;
      }
      wheelTarget = SPIN_SPEED * 0.8;
      drop = { start: performance.now(), duration: Math.max(200, durationMs), rel0, rel1, r0: ballR, cell: Math.floor(rel0 / STEP) };
      restIndex = idx;
      mode = 'drop';
      if (!opts.decorative) root.setAttribute('aria-label', 'Roulette wheel spinning');
    },
    /** Pocket currently under the ball and whether the ball is seated (for tests and audits). */
    inspect() {
      return { pocket: pocketAt(wheelAngle, ballAbs), seated: ballR === R.pocket && mode === 'rest', mode };
    },
    destroy() {
      if (mode !== 'rest') opts.onRoll?.(0);
      cancelAnimationFrame(raf);
      raf = null;
      ro?.disconnect();
      root.remove();
    },
  };
}
