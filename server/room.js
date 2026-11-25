// One multiplayer roulette table, held entirely in server memory.
//
// The room is authoritative for everything: rounds and deadlines, the winning number,
// every chip on the layout, every balance and every payout. Clients only send requests.
// It reuses the validated single-player modules unchanged:
//   spinWheel()       -> one winning number per round (crypto + rejection sampling)
//   settle()          -> per-player payouts
//   expandAnnounced() -> racetrack bets as standard chip patterns
//
// Time and randomness are injected so the whole room can be tested deterministically.

import { randomBytes } from 'node:crypto';
import { spinWheel } from '../src/rng.js';
import { isValidBetId, getBet } from '../src/bets.js';
import { settle } from '../src/payout.js';
import { expandAnnounced } from '../src/announced.js';
import { CHIP_VALUES } from '../src/game.js';
import { colorOf } from '../src/wheel.js';

export const START_BALANCE = 100;
export const TOP_UP = 100; // "Get €100 more chips" (virtual, no value outside the game)
export const LIMITS = Object.freeze({
  MAX_PLAYERS: 10,
  MIN_BET_SECONDS: 10,
  MAX_BET_SECONDS: 60,
  NAME_MAX: 20,
  MAX_CHIPS_PER_PLAYER: 150, // bounds snapshot size (10 players × 150 chips ≈ 90 KB)
  ACTION_MEMORY: 400,
  HISTORY: 50,
  EVENTS: 20,
});
export const TIMES = Object.freeze({
  SPIN_MS: 5_000, // ball launch + drop, the same on every screen
  RESULT_MS: 7_500, // result, chips swept and winners paid, before the next betting round
  HOST_GRACE_MS: 15_000, // host away this long -> host passes to the next player
  SEAT_TTL_MS: 10 * 60_000, // disconnected players without chips are removed after this
});

export const PALETTE = Object.freeze([
  { color: '#3B82F6', fg: '#FFFFFF', name: 'blue' },
  { color: '#EC4899', fg: '#FFFFFF', name: 'pink' },
  { color: '#A855F7', fg: '#FFFFFF', name: 'purple' },
  { color: '#F59E0B', fg: '#1A1A1A', name: 'amber' },
  { color: '#14B8A6', fg: '#1A1A1A', name: 'teal' },
  { color: '#84CC16', fg: '#1A1A1A', name: 'lime' },
  { color: '#F97316', fg: '#1A1A1A', name: 'orange' },
  { color: '#06B6D4', fg: '#1A1A1A', name: 'cyan' },
  { color: '#E5E7EB', fg: '#1A1A1A', name: 'silver' },
  { color: '#B45309', fg: '#FFFFFF', name: 'bronze' },
]);

export const secureId = (bytes = 16) => randomBytes(bytes).toString('base64url');

export class RoomError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (t) => clearTimeout(t),
};

export function cleanName(raw) {
  const name = String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.NAME_MAX);
  if (!name) throw new RoomError('bad-name', 'Enter a display name.');
  return name;
}

export function cleanSettings(s = {}, current = { mode: 'live', bettingSeconds: 20, maxPlayers: 10, allowTopUps: true }) {
  const out = { allowTopUps: true, ...current };
  if (s.allowTopUps !== undefined) {
    if (typeof s.allowTopUps !== 'boolean') throw new RoomError('bad-settings', 'Top-ups must be on or off.');
    out.allowTopUps = s.allowTopUps;
  }
  if (s.mode !== undefined) {
    if (s.mode !== 'live' && s.mode !== 'manual') throw new RoomError('bad-settings', 'Mode must be live or manual.');
    out.mode = s.mode;
  }
  if (s.bettingSeconds !== undefined) {
    const v = Number(s.bettingSeconds);
    if (!Number.isInteger(v) || v < LIMITS.MIN_BET_SECONDS || v > LIMITS.MAX_BET_SECONDS) {
      throw new RoomError('bad-settings', `Betting time must be ${LIMITS.MIN_BET_SECONDS}–${LIMITS.MAX_BET_SECONDS} seconds.`);
    }
    out.bettingSeconds = v;
  }
  if (s.maxPlayers !== undefined) {
    const v = Number(s.maxPlayers);
    if (!Number.isInteger(v) || v < 1 || v > LIMITS.MAX_PLAYERS) throw new RoomError('bad-settings', `Players must be 1–${LIMITS.MAX_PLAYERS}.`);
    out.maxPlayers = v;
  }
  return out;
}

/** Splits an amount into chip denominations, largest first (used by Repeat). */
function toChips(amount) {
  const out = [];
  let left = amount;
  for (const v of [...CHIP_VALUES].reverse()) while (left >= v) { out.push(v); left -= v; }
  return out;
}

export class Room {
  constructor({ hostName, settings, clock = realClock, drawOutcome = spinWheel, idGen = secureId, onChange = () => {}, times = {} } = {}) {
    this.clock = clock;
    this.times = { ...TIMES, ...times }; // tests may shorten the spin/result; production uses TIMES
    this.drawOutcome = drawOutcome;
    this.idGen = idGen;
    this.onChange = onChange;
    this.id = idGen(16); // internal
    this.invite = idGen(16); // public: goes in the invitation URL
    this.settings = cleanSettings(settings);
    this.players = new Map(); // playerId -> player
    this.tokens = new Map(); // private session token -> playerId
    this.chips = new Map(); // chipId -> { id, owner, bet, value, seq }
    this.chipSeq = 0;
    this.version = 0;
    this.history = [];
    this.events = []; // recent table announcements: top-ups, restarts
    this.eventSeq = 0;
    this.roundNo = 0;
    this.round = null;
    this.timer = null;
    this.hostTimer = null;
    this.createdAt = clock.now();
    this.emptySince = null;
    this.destroyed = false;
    this.hostId = null;
    const host = this.addPlayer(hostName);
    this.hostId = host.id;
    this.startBetting();
  }

  // ---------------------------------------------------------------- players

  addPlayer(rawName) {
    const name = cleanName(rawName);
    const active = [...this.players.values()].filter((p) => !p.left);
    if (active.length >= this.settings.maxPlayers) throw new RoomError('table-full', 'This table is full.');
    const used = new Set(active.map((p) => p.colorIndex));
    const colorIndex = PALETTE.findIndex((_, i) => !used.has(i));
    const id = this.idGen(9);
    const token = this.idGen(24);
    const bettingOpen = this.round?.phase === 'betting';
    const p = {
      id, name, token, colorIndex, joinedAt: this.clock.now(), joinSeq: this.players.size,
      balance: START_BALANCE, totalNet: 0, connected: false, lastSeen: this.clock.now(),
      received: START_BALANCE, topUps: 0, // chips received (start + top-ups), kept apart from the result
      ready: false, ride: true,
      // Joining while the ball is in play: seated from the next betting round.
      waiting: !bettingOpen,
      left: false,
      groups: [], // undo stack: arrays of chip ids placed together
      actions: new Map(), // actionId -> cached reply (duplicate protection)
      lastRoundChips: [], lastResult: null,
    };
    this.players.set(id, p);
    this.tokens.set(token, id);
    this.changed();
    return p;
  }

  playerByToken(token) {
    if (typeof token !== 'string') return null;
    const id = this.tokens.get(token);
    const p = id ? this.players.get(id) : null;
    return p && !p.left ? p : null;
  }

  connect(playerId) {
    const p = this.players.get(playerId);
    if (!p) return;
    p.connected = true;
    p.lastSeen = this.clock.now();
    this.emptySince = null;
    if (playerId === this.hostId) this.clock.clearTimeout(this.hostTimer);
    this.changed();
  }

  disconnect(playerId) {
    const p = this.players.get(playerId);
    if (!p || !p.connected) return;
    p.connected = false;
    p.lastSeen = this.clock.now();
    if (playerId === this.hostId) {
      this.clock.clearTimeout(this.hostTimer);
      this.hostTimer = this.clock.setTimeout(() => this.transferHostIfAway(), this.times.HOST_GRACE_MS);
    }
    if (![...this.players.values()].some((x) => x.connected)) this.emptySince = this.clock.now();
    this.changed();
  }

  transferHostIfAway() {
    const host = this.players.get(this.hostId);
    if (host && host.connected && !host.left) return;
    const next = [...this.players.values()]
      .filter((p) => p.connected && !p.left && p.id !== this.hostId)
      .sort((a, b) => a.joinSeq - b.joinSeq)[0];
    if (next) {
      this.hostId = next.id;
      this.changed();
    }
  }

  removePlayer(p) {
    for (const c of [...this.chips.values()]) if (c.owner === p.id) this.chips.delete(c.id);
    this.players.delete(p.id);
    this.tokens.delete(p.token);
  }

  /** Housekeeping, called periodically by the server. Returns true if the room can be deleted. */
  sweep(roomTtlMs) {
    const now = this.clock.now();
    if (this.round?.phase === 'betting') {
      for (const p of [...this.players.values()]) {
        const hasChips = [...this.chips.values()].some((c) => c.owner === p.id);
        if (p.left || (!p.connected && !hasChips && now - p.lastSeen > this.times.SEAT_TTL_MS)) {
          if (p.left) this.refundAll(p);
          this.removePlayer(p);
          if (p.id === this.hostId) this.transferHostIfAway();
          this.changed();
        }
      }
    }
    return this.emptySince !== null && now - this.emptySince > roomTtlMs;
  }

  destroy() {
    this.destroyed = true;
    this.clock.clearTimeout(this.timer);
    this.clock.clearTimeout(this.hostTimer);
  }

  // ---------------------------------------------------------------- rounds

  startBetting() {
    this.roundNo += 1;
    const now = this.clock.now();
    const live = this.settings.mode === 'live';
    this.round = {
      id: this.roundNo, phase: 'betting', startedAt: now,
      endsAt: live ? now + this.settings.bettingSeconds * 1000 : null,
      outcome: null, settled: false,
    };
    for (const p of [...this.players.values()]) {
      p.ready = false;
      p.groups = [];
      if (p.left) { this.refundAll(p); this.removePlayer(p); continue; }
      p.waiting = false;
    }
    this.schedule(live ? this.settings.bettingSeconds * 1000 : null, () => this.closeBets());
    this.changed();
  }

  schedule(ms, fn) {
    this.clock.clearTimeout(this.timer);
    this.timer = ms == null ? null : this.clock.setTimeout(() => { this.timer = null; if (!this.destroyed) fn(); }, ms);
  }

  /** "No more bets": the one and only draw for this round. */
  closeBets() {
    if (this.round.phase !== 'betting') return;
    const now = this.clock.now();
    this.round = { ...this.round, phase: 'spinning', outcome: this.drawOutcome(), startedAt: now, endsAt: now + this.times.SPIN_MS };
    this.schedule(this.times.SPIN_MS, () => this.settleRound());
    this.changed();
  }

  settleRound() {
    if (this.round.phase !== 'spinning' || this.round.settled) return;
    const n = this.round.outcome;
    for (const p of this.players.values()) {
      const mine = [...this.chips.values()].filter((c) => c.owner === p.id);
      p.lastRoundChips = mine.map((c) => ({ bet: c.bet, value: c.value }));
      const layout = {};
      for (const c of mine) layout[c.bet] = (layout[c.bet] ?? 0) + c.value;
      const r = settle(layout, n);
      const winningBets = new Set(r.lines.filter((l) => l.won).map((l) => l.betId));
      for (const c of mine) {
        const won = winningBets.has(c.bet);
        if (!won || !p.ride) this.chips.delete(c.id); // losers swept; winners ride or come back
      }
      p.balance += r.totalWinnings + (p.ride ? 0 : r.winningStake);
      p.totalNet += r.net;
      p.lastResult = r.lines.length ? {
        roundId: this.round.id, outcome: n, net: r.net, rode: p.ride,
        totalStake: r.totalStake, totalWinnings: r.totalWinnings, winningStake: r.winningStake,
        lines: r.lines.map((l) => ({ betId: l.betId, label: l.label, stake: l.stake, won: l.won, winnings: l.winnings })),
      } : { roundId: this.round.id, outcome: n, net: 0, rode: p.ride, totalStake: 0, totalWinnings: 0, winningStake: 0, lines: [] };
    }
    this.history = [n, ...this.history].slice(0, LIMITS.HISTORY);
    const now = this.clock.now();
    this.round = { ...this.round, phase: 'result', settled: true, startedAt: now, endsAt: now + this.times.RESULT_MS };
    this.schedule(this.times.RESULT_MS, () => this.startBetting());
    this.changed();
  }

  // ---------------------------------------------------------------- chips

  myChips(p, bet) {
    return [...this.chips.values()].filter((c) => c.owner === p.id && (bet === undefined || c.bet === bet));
  }

  onTable(p) {
    return this.myChips(p).reduce((s, c) => s + c.value, 0);
  }

  addChip(p, bet, value) {
    const id = `c${++this.chipSeq}`;
    this.chips.set(id, { id, owner: p.id, bet, value, seq: this.chipSeq });
    p.balance -= value;
    return id;
  }

  removeChip(p, chip) {
    this.chips.delete(chip.id);
    p.balance += chip.value;
  }

  refundAll(p) {
    for (const c of this.myChips(p)) this.removeChip(p, c);
  }

  // ---------------------------------------------------------------- actions

  /**
   * Applies one client request. Never throws to the caller: returns { ok, ... } or
   * { ok: false, code, error }. Duplicate actionIds return the first reply unchanged.
   */
  handle(playerId, msg) {
    const p = this.players.get(playerId);
    if (!p || p.left) return { ok: false, code: 'not-seated', error: 'You are not at this table.' };
    const actionId = typeof msg?.actionId === 'string' && msg.actionId.length <= 64 ? msg.actionId : null;
    if (!actionId) return { ok: false, code: 'bad-action', error: 'Missing action id.' };
    if (p.actions.has(actionId)) return { ...p.actions.get(actionId), duplicate: true };
    let reply;
    try {
      reply = { ok: true, ...(this.apply(p, msg) ?? {}) };
    } catch (e) {
      if (!(e instanceof RoomError)) throw e;
      reply = { ok: false, code: e.code, error: e.message };
    }
    p.actions.set(actionId, reply);
    if (p.actions.size > LIMITS.ACTION_MEMORY) p.actions.delete(p.actions.keys().next().value);
    if (reply.ok) this.changed();
    return reply;
  }

  requireBetting(p, msg) {
    const r = this.round;
    // The authoritative deadline is the server clock, not just the phase flag.
    if (r.phase !== 'betting' || (r.endsAt !== null && this.clock.now() >= r.endsAt)) throw new RoomError('bets-closed', 'No more bets.');
    if (msg.round !== r.id) throw new RoomError('stale', 'That was for an earlier round.');
    if (p.waiting) throw new RoomError('waiting', 'You join the next betting round.');
  }

  requireHost(p) {
    if (p.id !== this.hostId) throw new RoomError('not-host', 'Only the host can do that.');
  }

  betting(p) {
    p.ready = false; // any change to your bets withdraws your Ready
  }

  apply(p, msg) {
    switch (msg.type) {
      case 'place': {
        this.requireBetting(p, msg);
        if (!isValidBetId(msg.bet)) throw new RoomError('bad-bet', 'Not a betting position.');
        if (!CHIP_VALUES.includes(msg.value)) throw new RoomError('bad-chip', 'Not a chip value.');
        if (msg.value > p.balance) throw new RoomError('insufficient', 'Not enough balance for that chip.');
        if (this.myChips(p).length >= LIMITS.MAX_CHIPS_PER_PLAYER) throw new RoomError('too-many', 'Too many chips on the table.');
        const id = this.addChip(p, msg.bet, msg.value);
        p.groups.push([id]);
        this.betting(p);
        return { chips: [id] };
      }
      case 'placeCall': {
        this.requireBetting(p, msg);
        if (!CHIP_VALUES.includes(msg.value)) throw new RoomError('bad-chip', 'Not a chip value.');
        let call;
        try {
          const opts = msg.key === 'neighbours' ? { number: msg.number, count: msg.count } : {};
          call = expandAnnounced(msg.key, opts);
        } catch {
          throw new RoomError('bad-bet', 'Not a racetrack bet.');
        }
        const total = call.units * msg.value;
        if (total > p.balance) throw new RoomError('insufficient', `${call.label} needs €${total}.`);
        if (this.myChips(p).length + call.units > LIMITS.MAX_CHIPS_PER_PLAYER) throw new RoomError('too-many', 'Too many chips on the table.');
        const ids = [];
        for (const c of call.chips) for (let u = 0; u < c.units; u++) ids.push(this.addChip(p, c.betId, msg.value));
        p.groups.push(ids);
        this.betting(p);
        return { chips: ids, label: call.label };
      }
      case 'remove': {
        this.requireBetting(p, msg);
        const chip = this.chips.get(msg.chip);
        if (!chip) throw new RoomError('gone', 'That chip is no longer on the table.');
        if (chip.owner !== p.id) throw new RoomError('not-yours', 'You can only touch your own chips.');
        this.removeChip(p, chip);
        this.betting(p);
        return { removed: chip.value, bet: chip.bet };
      }
      case 'removeOne': {
        this.requireBetting(p, msg);
        if (!isValidBetId(msg.bet)) throw new RoomError('bad-bet', 'Not a betting position.');
        let mine = this.myChips(p, msg.bet);
        if (msg.value !== undefined) mine = mine.filter((c) => c.value === msg.value);
        if (!mine.length) throw new RoomError('none-here', 'You have no chip there.');
        const chip = mine.reduce((a, b) => (b.seq > a.seq ? b : a)); // the most recently placed
        this.removeChip(p, chip);
        this.betting(p);
        return { removed: chip.value, bet: chip.bet };
      }
      case 'removeBet': {
        this.requireBetting(p, msg);
        const mine = this.myChips(p, msg.bet);
        if (!mine.length) throw new RoomError('none-here', 'You have no chips there.');
        for (const c of mine) this.removeChip(p, c);
        this.betting(p);
        return { removed: mine.reduce((s, c) => s + c.value, 0), bet: msg.bet };
      }
      case 'move': {
        // Atomic: every check happens before anything changes.
        this.requireBetting(p, msg);
        const chip = this.chips.get(msg.chip);
        if (!chip) throw new RoomError('gone', 'That chip is no longer on the table.');
        if (chip.owner !== p.id) throw new RoomError('not-yours', 'You can only touch your own chips.');
        if (!isValidBetId(msg.to)) throw new RoomError('bad-bet', 'Not a betting position.');
        if (msg.to === chip.bet) throw new RoomError('same-spot', 'The chip is already there.');
        chip.bet = msg.to;
        chip.seq = ++this.chipSeq;
        this.betting(p);
        return { moved: chip.value, to: msg.to };
      }
      case 'moveBet': {
        this.requireBetting(p, msg);
        if (!isValidBetId(msg.from) || !isValidBetId(msg.to)) throw new RoomError('bad-bet', 'Not a betting position.');
        if (msg.from === msg.to) throw new RoomError('same-spot', 'Choose a different spot.');
        const mine = this.myChips(p, msg.from);
        if (!mine.length) throw new RoomError('none-here', 'You have no chips there.');
        for (const c of mine) { c.bet = msg.to; c.seq = ++this.chipSeq; }
        this.betting(p);
        return { moved: mine.reduce((s, c) => s + c.value, 0), to: msg.to };
      }
      case 'undo': {
        this.requireBetting(p, msg);
        while (p.groups.length) {
          const ids = p.groups.pop().filter((id) => this.chips.get(id)?.owner === p.id);
          if (!ids.length) continue;
          let refund = 0;
          for (const id of ids) { refund += this.chips.get(id).value; this.removeChip(p, this.chips.get(id)); }
          this.betting(p);
          return { removed: refund };
        }
        throw new RoomError('nothing', 'Nothing to undo.');
      }
      case 'clear': {
        this.requireBetting(p, msg);
        const total = this.onTable(p);
        if (!total) throw new RoomError('nothing', 'You have no chips on the table.');
        this.refundAll(p);
        this.betting(p);
        return { removed: total };
      }
      case 'repeat': {
        this.requireBetting(p, msg);
        const want = {};
        for (const c of p.lastRoundChips) want[c.bet] = (want[c.bet] ?? 0) + c.value;
        const adds = [];
        for (const [bet, amount] of Object.entries(want)) {
          const have = this.myChips(p, bet).reduce((s, c) => s + c.value, 0);
          if (amount > have) for (const v of toChips(amount - have)) adds.push([bet, v]);
        }
        if (!adds.length) throw new RoomError('nothing', 'Nothing to repeat.');
        const cost = adds.reduce((s, a) => s + a[1], 0);
        if (cost > p.balance) throw new RoomError('insufficient', `Repeat needs €${cost}.`);
        const ids = adds.map(([bet, v]) => this.addChip(p, bet, v));
        p.groups.push(ids);
        this.betting(p);
        return { chips: ids, cost };
      }
      case 'ready': {
        this.requireBetting(p, msg);
        p.ready = Boolean(msg.on);
        return {};
      }
      case 'ride': {
        if (this.round.phase === 'spinning') throw new RoomError('bets-closed', 'Change this after the spin.');
        p.ride = Boolean(msg.on);
        return {};
      }
      case 'start': {
        // Host closes betting early: only when every connected, seated player is ready.
        this.requireHost(p);
        if (this.round.phase !== 'betting' || msg.round !== this.round.id) throw new RoomError('bets-closed', 'Betting is not open.');
        if (this.settings.mode === 'manual') { this.closeBets(); return {}; }
        const seated = [...this.players.values()].filter((x) => x.connected && !x.waiting && !x.left);
        if (!seated.length || !seated.every((x) => x.ready)) throw new RoomError('not-ready', 'Not everyone is ready yet.');
        this.closeBets();
        return {};
      }
      case 'settings': {
        this.requireHost(p);
        if (this.round.phase !== 'betting') throw new RoomError('bets-closed', 'Change settings while betting is open.');
        const next = cleanSettings(msg.settings ?? {}, this.settings);
        const seated = [...this.players.values()].filter((x) => !x.left).length;
        if (next.maxPlayers < seated) throw new RoomError('bad-settings', `There are already ${seated} players.`);
        const modeChanged = next.mode !== this.settings.mode;
        this.settings = next;
        if (modeChanged) {
          const now = this.clock.now();
          const live = next.mode === 'live';
          this.round = { ...this.round, startedAt: now, endsAt: live ? now + next.bettingSeconds * 1000 : null };
          this.schedule(live ? next.bettingSeconds * 1000 : null, () => this.closeBets());
        }
        return {};
      }
      case 'topUp': {
        // Out of chips: nothing in hand and nothing on the table.
        if (!this.settings.allowTopUps) throw new RoomError('no-top-ups', 'The host has turned off extra chips at this table.');
        if (p.balance >= 1 || this.onTable(p) > 0) throw new RoomError('not-empty', 'You can take more chips when you have run out.');
        p.balance += TOP_UP;
        p.received += TOP_UP;
        p.topUps += 1;
        this.announce({ type: 'topUp', player: p.id, name: p.name, count: p.topUps, amount: TOP_UP });
        return { balance: p.balance };
      }
      case 'restart': {
        // Host resets the whole table: chips back to owners, everyone to €100, totals and history cleared.
        this.requireHost(p);
        if (this.round.phase !== 'betting' || msg.round !== this.round.id) throw new RoomError('bets-closed', 'Restart while betting is open.');
        this.chips.clear();
        for (const x of this.players.values()) {
          Object.assign(x, { balance: START_BALANCE, received: START_BALANCE, topUps: 0, totalNet: 0, ready: false, groups: [], lastRoundChips: [], lastResult: null });
        }
        this.history = [];
        this.announce({ type: 'restart', player: p.id, name: p.name });
        this.startBetting(); // a new round id: anything sent before the restart is stale
        return {};
      }
      case 'leave': {
        if (this.round.phase === 'betting') {
          this.refundAll(p);
          this.removePlayer(p);
        } else {
          p.left = true; // chips already in play are settled first, then the seat is freed
          this.tokens.delete(p.token);
        }
        if (p.id === this.hostId) { this.hostId = null; this.transferHostIfAway(); if (!this.hostId) this.hostId = p.id; }
        return {};
      }
      default:
        throw new RoomError('bad-action', 'Unknown action.');
    }
  }

  // ---------------------------------------------------------------- views

  announce(e) {
    this.events = [...this.events, { ...e, seq: ++this.eventSeq, at: this.clock.now() }].slice(-LIMITS.EVENTS);
  }

  changed() {
    this.version += 1;
    this.onChange(this);
  }

  /** What one player sees. Never contains any session token. */
  snapshot(forPlayerId, publicUrl) {
    const me = this.players.get(forPlayerId);
    const host = this.players.get(this.hostId);
    const showOutcome = this.round.phase !== 'betting';
    const players = [...this.players.values()].filter((p) => !p.left).sort((a, b) => a.joinSeq - b.joinSeq).map((p) => ({
      id: p.id, name: p.name, color: PALETTE[p.colorIndex].color, fg: PALETTE[p.colorIndex].fg, colorName: PALETTE[p.colorIndex].name,
      balance: p.balance, onTable: this.onTable(p), connected: p.connected, ready: p.ready, waiting: p.waiting,
      received: p.received, topUps: p.topUps, total: p.balance + this.onTable(p) - p.received,
      host: p.id === this.hostId,
      result: this.round.phase === 'result' && p.lastResult?.roundId === this.round.id ? { net: p.lastResult.net, staked: p.lastResult.totalStake } : null,
    }));
    return {
      type: 'state',
      version: this.version,
      serverNow: this.clock.now(),
      you: me ? me.id : null,
      room: {
        invite: this.invite,
        inviteUrl: publicUrl ? `${publicUrl.replace(/\/$/, '')}/t/${this.invite}` : null,
        name: host ? `${host.name}’s table` : 'Roulette table',
        hostId: this.hostId,
        settings: this.settings,
      },
      round: {
        id: this.round.id, phase: this.round.phase, startedAt: this.round.startedAt, endsAt: this.round.endsAt,
        outcome: showOutcome ? this.round.outcome : null,
        outcomeColor: showOutcome ? colorOf(this.round.outcome) : null,
      },
      history: this.history,
      events: this.events,
      players,
      chips: [...this.chips.values()].map((c) => ({ id: c.id, owner: c.owner, bet: c.bet, value: c.value, seq: c.seq })),
      me: me ? {
        ride: me.ride, ready: me.ready, waiting: me.waiting, balance: me.balance,
        received: me.received, topUps: me.topUps,
        outOfChips: me.balance < 1 && this.onTable(me) === 0,
        lastResult: me.lastResult,
        canUndo: me.groups.some((g) => g.some((id) => this.chips.get(id)?.owner === me.id)),
        lastRoundChips: me.lastRoundChips,
      } : null,
    };
  }

  /** Public preview for the join page (no tokens, no chips). */
  preview() {
    const host = this.players.get(this.hostId);
    const active = [...this.players.values()].filter((p) => !p.left);
    return {
      name: host ? `${host.name}’s table` : 'Roulette table',
      players: active.map((p) => ({ name: p.name, color: PALETTE[p.colorIndex].color, fg: PALETTE[p.colorIndex].fg })),
      full: active.length >= this.settings.maxPlayers,
      phase: this.round.phase,
      maxPlayers: this.settings.maxPlayers,
      mode: this.settings.mode,
    };
  }

  /** Bookkeeping invariant: every player's money is conserved. Used by tests. */
  check() {
    for (const p of this.players.values()) {
      if (p.balance < 0) return `${p.name}: negative balance`;
      if (p.balance + this.onTable(p) !== p.received + p.totalNet) return `${p.name}: money not conserved`;
      if (p.received !== START_BALANCE + p.topUps * TOP_UP) return `${p.name}: received total wrong`;
    }
    for (const c of this.chips.values()) {
      if (!this.players.has(c.owner)) return `orphan chip ${c.id}`;
      if (!isValidBetId(c.bet) || !CHIP_VALUES.includes(c.value)) return `bad chip ${c.id}`;
    }
    return null;
  }
}

export { getBet };
