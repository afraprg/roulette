// Small synthesized sound effects (Web Audio, no audio files).
// Sounds start only after the player's first tap or key press, never fail loudly, and can
// be muted; the choice is remembered on this device.

const KEY = 'roulette.muted';

let ctx = null;
let master = null;
let noiseBuf = null;
let roll = null;
let rollWatch = null;
let unlocked = false;
let muted = false;
try { muted = localStorage.getItem(KEY) === '1'; } catch { /* storage blocked */ }
const listeners = new Set();

function ensure() {
  if (!unlocked || muted) return null;
  try {
    if (!ctx) {
      const AC = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.55;
      master.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1; // audio texture only
    }
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

function unlock() {
  unlocked = true;
  removeEventListener('pointerdown', unlock, true);
  removeEventListener('keydown', unlock, true);
}
if (typeof addEventListener === 'function') {
  addEventListener('pointerdown', unlock, true);
  addEventListener('keydown', unlock, true);
}
// A hidden tab stops drawing the wheel; its sound stops too.
globalThis.document?.addEventListener('visibilitychange', () => { if (document.hidden) sound.hush(); });

function burst({ at = 0, dur = 0.04, freq = 3000, q = 1.2, gain = 0.2, type = 'bandpass' }) {
  const c = ensure();
  if (!c) return;
  const t = c.currentTime + at;
  const src = c.createBufferSource();
  src.buffer = noiseBuf;
  const f = c.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.5, dur + 0.02);
}

function tone({ at = 0, dur = 0.25, freq = 440, gain = 0.12, type = 'sine', attack = 0.008 }) {
  const c = ensure();
  if (!c) return;
  const t = c.currentTime + at;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

export const sound = {
  get muted() { return muted; },
  setMuted(on) {
    muted = Boolean(on);
    try { localStorage.setItem(KEY, muted ? '1' : '0'); } catch { /* storage blocked */ }
    if (muted) this.roll(0);
    for (const fn of listeners) fn(muted);
  },
  toggle() { this.setMuted(!muted); return muted; },
  onChange(fn) { listeners.add(fn); },

  /** A chip set down on the felt. */
  chip() {
    burst({ dur: 0.035, freq: 3400, q: 2.2, gain: 0.26 });
    burst({ at: 0.028, dur: 0.05, freq: 1900, q: 1.4, gain: 0.14 });
  },
  /** A chip picked back up. */
  lift() {
    burst({ dur: 0.05, freq: 1500, q: 1.2, gain: 0.16 });
  },
  /** Several chips swept or returned at once. */
  sweep() {
    for (let i = 0; i < 4; i++) burst({ at: i * 0.035, dur: 0.04, freq: 1700 + i * 350, q: 1.6, gain: 0.12 });
  },
  /** Ball clacking over a fret; `strength` 0..1. */
  tick(strength = 0.5) {
    burst({ dur: 0.022, freq: 2600 + strength * 900, q: 3, gain: 0.05 + strength * 0.1 });
  },
  /** Ball settling into its pocket. */
  land() {
    burst({ dur: 0.07, freq: 900, q: 1, gain: 0.22 });
    tone({ dur: 0.12, freq: 170, gain: 0.16 });
  },
  /**
   * Continuous rolling noise; `level` 0..1 (0 stops it at once). The wheel feeds it on every
   * animation frame: if the frames stop (ball settled, tab hidden, wheel removed) the sound
   * stops with them, so it can never outlast the ball's movement.
   */
  roll(level) {
    clearTimeout(rollWatch);
    const c = level > 0 ? ensure() : ctx;
    if (!c || !master) return;
    try {
      if (!roll) {
        if (level <= 0) return;
        const src = c.createBufferSource();
        src.buffer = noiseBuf;
        src.loop = true;
        const f = c.createBiquadFilter();
        f.type = 'bandpass';
        f.Q.value = 0.9;
        const g = c.createGain();
        g.gain.value = 0;
        src.connect(f).connect(g).connect(master);
        src.start();
        roll = { src, f, g };
      }
      const now = c.currentTime;
      roll.f.frequency.setTargetAtTime(500 + level * 1100, now, 0.05);
      if (level <= 0) {
        const r = roll;
        roll = null;
        r.g.gain.cancelScheduledValues(now);
        r.g.gain.setTargetAtTime(0, now, 0.012); // about 50 ms: stops with the ball, without a click
        setTimeout(() => { try { r.src.stop(); } catch { /* already stopped */ } }, 120);
        return;
      }
      roll.g.gain.setTargetAtTime(muted ? 0 : level * 0.11, now, 0.04);
      rollWatch = setTimeout(() => this.roll(0), 150);
    } catch { /* audio unavailable */ }
  },
  /** Stops anything continuous at once (ball noise). */
  hush() { this.roll(0); },
  /** Dealer's call: betting opens. */
  open() {
    tone({ dur: 0.18, freq: 660, gain: 0.07, type: 'triangle' });
    tone({ at: 0.09, dur: 0.22, freq: 880, gain: 0.07, type: 'triangle' });
  },
  /** Dealer's call: no more bets. */
  close() {
    tone({ dur: 0.5, freq: 523.25, gain: 0.1, type: 'triangle' });
    tone({ dur: 0.5, freq: 1046.5, gain: 0.03 });
  },
  /** Winning result; bigger wins get a longer flourish. */
  win(big = false) {
    const notes = big ? [523.25, 659.25, 783.99, 1046.5, 1318.5] : [523.25, 659.25, 783.99];
    notes.forEach((f, i) => {
      tone({ at: i * 0.09, dur: 0.45, freq: f, gain: 0.1, type: 'triangle' });
      tone({ at: i * 0.09, dur: 0.3, freq: f * 2, gain: 0.025 });
    });
  },
  /** Losing result: quiet and short. */
  lose() {
    tone({ dur: 0.28, freq: 233, gain: 0.07, type: 'triangle' });
    tone({ at: 0.12, dur: 0.34, freq: 196, gain: 0.07, type: 'triangle' });
  },
  /** Light click for toggles. */
  click() {
    burst({ dur: 0.018, freq: 2400, q: 2, gain: 0.08 });
  },
};

/** Wires a mute button: icon state, label, and persistence. */
export function bindSoundButton(btn) {
  if (!btn) return;
  const paint = (m) => {
    btn.setAttribute('aria-pressed', String(!m));
    btn.setAttribute('aria-label', m ? 'Turn sound on' : 'Turn sound off');
    btn.title = m ? 'Sound is off' : 'Sound is on';
    btn.classList.toggle('is-muted', m);
  };
  paint(muted);
  sound.onChange(paint);
  btn.addEventListener('click', () => {
    const m = sound.toggle();
    if (!m) sound.click();
  });
}
