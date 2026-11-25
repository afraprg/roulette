// Multiplayer client. Renders whatever the server says; every change is a request.

import { createConnection, randomId } from './net.js';
import { buildLayout, boardSize, chipAnchor } from '../ui/layout.js';
import { buildTrack, trackSize } from '../ui/racetrack.js';
import { createWheelView } from '../ui/wheelView.js';
import { sound, bindSoundButton } from '../ui/sound.js';
import { setMoney, createWheelFocus } from '../ui/fx.js';
import { SHOW, createRun, stagger, flyTo, flyFrom, clearOverlay, bringIntoView } from '../ui/croupier.js';
import { createBank, chipsFor } from '../ui/bank.js';
import { placeTooltip } from '../ui/tooltip.js';
import { createTray } from '../ui/tray.js';
import { getBet, betWins } from '../bets.js';
import { expandAnnounced, NEIGHBOUR_RANGE } from '../announced.js';
import { colorOf, describeNumber } from '../wheel.js';

const $ = (id) => document.getElementById(id);
const euro = (n) => `€${n.toLocaleString('en-US')}`;
const signed = (n) => (n > 0 ? `+${euro(n)}` : n < 0 ? `−${euro(-n)}` : '€0');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const CHIPS = [1, 5, 10, 25, 50];
const COLOR_HEX = { red: '#B81D2A', black: '#15171A', green: '#0F8A50' };
const SESSION_KEY = (invite) => `roulette.mp.${invite}`;
const LONG_PRESS_MS = 500;

const path = location.pathname;
const inviteFromUrl = (path.match(/^\/t\/([\w-]{8,64})$/) ?? [])[1] ?? null;

let S = null; // latest server state
let invite = inviteFromUrl;
let selectedChip = 5;
let mineOnly = false;
let nbCount = NEIGHBOUR_RANGE.standard;
let orientation = null;
let itemByBet = new Map();
let wheel = null;
let wheelKey = '';
let prevPhase = null;
let shownHistory = null;
// The table as it stood when the ball was launched, kept to show the end of the round: every
// chip stays until the dealer sweeps the losers and pays the winners (the server has already
// settled; this is presentation only).
let spinView = null; // { round, chips, players }
let show = null; // { round, run, myTable }
let paidRound = null; // the last round whose payout has been shown
let tray = null;
let bank = null; // the dealer's float beside the wheel
let mobileTab = 'table';
let moveFrom = null; // "Move to…" mode: bet id we are moving from
let inspectBet = null;
let toastTimer = null;
let joining = false;
// Chips shown at once while the server confirms them (slow mobile connections).
let pending = [];
let pendingSeq = 0;
let topupDismissed = false; // "Just watch for now"
let lastEventSeq = null; // table announcements already shown
// Phone layout (vertical table); must match the phone media query in styles.css.
const mq = matchMedia('(max-width: 760px) and (min-height: 521px), (max-width: 559px)');
const wheelFocus = createWheelFocus(1200);
let stackTotals = new Map(); // bet -> total shown last time, to animate only what changed
// The browser fires 'contextmenu' after a touch long-press too; only a real right-click removes.
let lastPointerType = 'mouse';
document.addEventListener('pointerdown', (e) => { lastPointerType = e.pointerType; }, true);
const isTouchContext = (e) => e.pointerType === 'touch' || lastPointerType === 'touch';

// ---------------------------------------------------------------- connection

const conn = createConnection({
  onState(m) {
    const first = !S;
    if (m.round.phase === 'spinning') spinView = { round: m.round.id, chips: m.chips, players: m.players };
    S = m;
    pending = pending.filter((p) => p.until === undefined || m.version < p.until);
    announceEvents(m);
    if (!m.me?.outOfChips) topupDismissed = false;
    if (first || $('table').hidden) showTable();
    render();
  },
  onSession(m) {
    invite = m.invite;
    try { localStorage.setItem(SESSION_KEY(m.invite), JSON.stringify({ token: m.token, playerId: m.playerId })); } catch { /* private mode */ }
    if (location.pathname !== `/t/${m.invite}`) history.replaceState(null, '', `/t/${m.invite}`);
    conn.rememberHello({ type: 'resume', invite: m.invite, token: m.token }); // what to send after a reconnect
  },
  onError(m) {
    switch (m.code) {
      case 'no-room':
        forgetSession();
        showNotice('This table has closed', 'Tables close after everyone has been away for a while. Open a new one and share its link.', null);
        break;
      case 'no-seat':
        forgetSession();
        conn.rememberHello(null);
        S = null;
        showJoin();
        break;
      case 'replaced':
        showNotice('This seat is open somewhere else', 'You opened this table in another tab or on another device. Only one place can play a seat at a time.', { label: 'Play here instead', fn: () => { conn.reopen(); } });
        break;
      case 'table-full':
        $('join-error').textContent = m.error;
        joining = false;
        break;
      default:
        if (joining) { $('join-error').textContent = m.error; $('create-error').textContent = m.error; joining = false; }
        else toast(m.error);
    }
  },
  onStatus(s) {
    $('conn-banner').hidden = s === 'open' || !S;
  },
  onPreview(p) {
    $('join-sub').textContent = `${p.players.map((x) => x.name).join(', ')} ${p.players.length === 1 ? 'is' : 'are'} playing · ${p.players.length} of ${p.maxPlayers} seats · ${p.mode === 'live' ? 'Live dealer' : 'Manual spin'}`;
    $('join-title').textContent = `${p.name.replace('’s table', '')} invited you to a roulette table`;
    $('join-avatars').replaceChildren(...p.players.map((x) => avatar(x.name, x.color, x.fg)));
    $('join-spinning').hidden = p.phase === 'betting';
    $('join-btn').disabled = p.full;
    $('join-error').textContent = p.full ? 'This table is full.' : '';
  },
});

function savedSession() {
  try { return invite ? JSON.parse(localStorage.getItem(SESSION_KEY(invite))) : null; } catch { return null; }
}
function forgetSession() {
  try { if (invite) localStorage.removeItem(SESSION_KEY(invite)); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- screens

function screen(id) {
  for (const s of ['lobby', 'join', 'notice', 'table']) $(s).hidden = s !== id;
}

function showNotice(title, text, action) {
  screen('notice');
  $('notice-title').textContent = title;
  $('notice-text').textContent = text;
  const b = $('notice-action');
  b.hidden = !action;
  if (action) { b.textContent = action.label; b.onclick = action.fn; }
}

function showJoin() {
  screen('join');
  conn.peek(invite);
  const last = localStorage.getItem('roulette.mp.name');
  if (last && !$('join-name').value) $('join-name').value = last;
  $('join-name').focus();
}

function showTable() {
  screen('table');
  wheel ??= createWheelView($('wheel'), {
    onTick: (strength) => sound.tick(strength),
    onLand: () => sound.land(),
    onRoll: (level) => sound.roll(level),
  });
  bank ??= createBank($('wheel').parentElement, $('wheel'));
  buildBoard(true);
}

function start() {
  if (!invite) {
    screen('lobby');
    const last = localStorage.getItem('roulette.mp.name');
    if (last) $('host-name').value = last;
    $('host-name').focus();
    return;
  }
  const saved = savedSession();
  if (saved?.token) {
    showNotice('Taking your seat…', '', null);
    conn.setHello({ type: 'resume', invite, token: saved.token });
  } else {
    showJoin();
  }
}

$('create-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('host-name').value.trim();
  if (!name) { $('create-error').textContent = 'Enter a display name.'; return; }
  const bettingSeconds = Number($('bet-seconds').value);
  if (!Number.isInteger(bettingSeconds) || bettingSeconds < 10 || bettingSeconds > 60) { $('create-error').textContent = 'Betting time must be 10–60 seconds.'; return; }
  localStorage.setItem('roulette.mp.name', name);
  joining = true;
  conn.setHello({ type: 'create', key: randomId(16), name, settings: { mode: document.querySelector('[name="mode"]:checked').value, bettingSeconds, maxPlayers: Number($('max-players').value) } });
});

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('join-name').value.trim();
  if (!name) { $('join-error').textContent = 'Enter a display name.'; return; }
  localStorage.setItem('roulette.mp.name', name);
  joining = true;
  conn.setHello({ type: 'join', key: randomId(16), invite, name }); // the key makes a retried join reuse the same seat
});

/** Shows table announcements (top-ups, restarts) once, to everyone. */
function announceEvents(m) {
  const evs = m.events ?? [];
  const max = evs.reduce((a, e) => Math.max(a, e.seq), 0);
  if (lastEventSeq === null) { lastEventSeq = max; return; } // don't replay history on join
  for (const e of evs) {
    if (e.seq <= lastEventSeq) continue;
    const you = e.player === m.you;
    if (e.type === 'topUp') {
      const n = e.count;
      const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
      const nth = n === 1 ? '' : ` (${n}${suffix} time)`;
      toast(you ? `You took €${e.amount} more chips${nth}.` : `${e.name} took €${e.amount} more chips${nth}.`, 3500);
    } else if (e.type === 'restart') {
      pending = [];
      closeInspector?.();
      bank?.reset(); // a fresh table: the dealer's float starts again too
      toast(you ? 'You restarted the table — everyone has €100 again.' : `${e.name} restarted the table — everyone has €100 again.`, 4500);
    }
  }
  lastEventSeq = Math.max(lastEventSeq, max);
}

// ---------------------------------------------------------------- helpers over state

const me = () => S?.players.find((p) => p.id === S.you);
const isHost = () => S && S.room.hostId === S.you;
const bettingOpen = () => S && S.round.phase === 'betting' && !S.me?.waiting && (S.round.endsAt === null || conn.serverNow() < S.round.endsAt);
const playerById = (id) => S.players.find((p) => p.id === id);
const myChipsOn = (bet) => S.chips.filter((c) => c.owner === S.you && c.bet === bet).sort((a, b) => b.seq - a.seq);

async function act(type, payload = {}, { quiet = false } = {}) {
  if (!S) return { ok: false };
  const r = await conn.act({ type, round: S.round.id, ...payload });
  if (!r.ok && !quiet && r.error) toast(r.error);
  return r;
}

function avatar(name, color, fg) {
  const s = document.createElement('span');
  s.className = 'avatar';
  s.style.setProperty('--pc', color);
  s.style.setProperty('--pfg', fg);
  s.textContent = (name[0] ?? '?').toUpperCase();
  return s;
}

function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

function betName(id) {
  const b = getBet(id);
  return b.label.replace(' up', '');
}

// ---------------------------------------------------------------- board

function buildBoard(force = false) {
  const o = mq.matches ? 'vertical' : 'horizontal';
  if (!force && o === orientation) return;
  orientation = o;
  endShow();
  const board = $('board');
  board.className = `board ${o}`;
  board.parentElement.classList.toggle('scroll-x', o === 'horizontal');
  const { w, h } = boardSize(o);
  const pct = (v, t) => `${(v / t) * 100}%`;
  board.replaceChildren();
  itemByBet = new Map();
  for (const item of buildLayout(o)) {
    const bet = getBet(item.betId);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `bet bet-${item.kind}`;
    btn.dataset.bet = item.betId;
    btn.setAttribute('aria-label', `${bet.label}, pays ${bet.payout} to 1`);
    Object.assign(btn.style, { left: pct(item.rect.x, w), top: pct(item.rect.y, h), width: pct(item.rect.w, w), height: pct(item.rect.h, h) });
    if (item.kind === 'cell' || item.kind === 'zero') {
      btn.classList.add(`c-${colorOf(item.n)}`);
      btn.dataset.n = String(item.n);
      const s = document.createElement('span');
      s.textContent = String(item.n);
      btn.appendChild(s);
    } else if (item.kind === 'outside') {
      const s = document.createElement('span');
      if (item.diamond) { s.className = `diamond d-${item.diamond}`; s.setAttribute('aria-hidden', 'true'); } else s.textContent = item.label;
      btn.appendChild(s);
    }
    attachBetHandlers(btn, item.betId);
    btn.addEventListener('pointerenter', () => preview(item));
    btn.addEventListener('focus', () => preview(item));
    btn.addEventListener('pointerleave', hidePreview);
    btn.addEventListener('blur', hidePreview);
    board.appendChild(btn);
    itemByBet.set(item.betId, item);
  }
  const layer = document.createElement('div');
  layer.className = 'chips-layer';
  layer.id = 'stacks';
  board.appendChild(layer);
  buildTrackView();
  render();
}

/** Click/tap places; right-click removes one of your chips; long-press (touch) inspects. */
function attachBetHandlers(el, betId) {
  let press = null;
  let longFired = false;
  el.addEventListener('pointerdown', (e) => {
    longFired = false;
    if (e.pointerType !== 'touch') return;
    press = { x: e.clientX, y: e.clientY, timer: setTimeout(() => { longFired = true; openInspector(betId); }, LONG_PRESS_MS) };
  });
  const cancelPress = (e) => {
    if (!press) return;
    if (e.type === 'pointermove' && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10) return;
    clearTimeout(press.timer);
    press = null;
  };
  el.addEventListener('pointermove', cancelPress);
  el.addEventListener('pointerup', cancelPress);
  el.addEventListener('pointercancel', cancelPress);
  el.addEventListener('click', (e) => {
    if (longFired) { e.preventDefault(); longFired = false; return; }
    onBetClick(betId);
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (isTouchContext(e) || longFired) return;
    removeOne(betId);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeOne(betId); }
  });
}

async function onBetClick(betId) {
  if (moveFrom) {
    const from = moveFrom;
    moveFrom = null;
    document.body.classList.remove('moving');
    if (from === betId) { toast('Move cancelled — your bet is unchanged.'); return; }
    const r = await act('moveBet', { from, to: betId });
    if (r.ok) toast(`Moved your ${euro(r.moved)} from ${betName(from)} to ${betName(betId)}.`);
    return;
  }
  if (!bettingOpen()) { toast(S?.me?.waiting ? 'You join at the next betting round.' : 'No more bets — wait for the next round.'); return; }
  if (selectedChip > me().balance) { toast('Not enough balance for that chip.'); return; }
  sound.chip();
  await withPending([{ bet: betId, value: selectedChip }], () => act('place', { bet: betId, value: selectedChip }));
}

/** Shows chips immediately as pending; keeps them until the confirming snapshot or drops them on refusal. */
async function withPending(chips, send) {
  const items = chips.map((c) => ({ ...c, id: `p${++pendingSeq}` }));
  pending.push(...items);
  renderStacks();
  const r = await send();
  const ids = new Set(items.map((i) => i.id));
  if (r.ok && Number.isFinite(r.version) && (!S || S.version < r.version)) {
    for (const p of pending) if (ids.has(p.id)) p.until = r.version;
  } else {
    pending = pending.filter((p) => !ids.has(p.id));
  }
  renderStacks();
  return r;
}

async function removeOne(betId, value) {
  if (!myChipsOn(betId).length) { toast(`You have no chips on ${betName(betId)}.`); return; }
  if (!bettingOpen()) { toast('No more bets — chips are locked.'); return; }
  const r = await act('removeOne', { bet: betId, ...(value ? { value } : {}) });
  if (r.ok) { sound.lift(); toast(`Removed your ${euro(r.removed)} chip from ${betName(betId)}.`); }
}

function preview(item) {
  if (!S || lastPointerType === 'touch') return; // touch has no hover: details come from long-press
  const bet = getBet(item.betId);
  highlight(bet.numbers);
  const tip = $('tooltip');
  tip.replaceChildren();
  const t = document.createElement('strong');
  t.textContent = `${bet.label} · pays ${bet.payout}:1`;
  tip.appendChild(t);
  for (const [owner, total] of ownersOn(item.betId)) {
    const p = playerById(owner);
    if (!p) continue;
    const row = document.createElement('span');
    row.className = 'tip-row';
    const dot = document.createElement('i');
    dot.style.background = p.color;
    row.append(dot, `${p.id === S.you ? 'You' : p.name} ${euro(total)}`);
    tip.appendChild(row);
  }
  const sub = document.createElement('span');
  sub.className = 'muted small';
  sub.textContent = bettingOpen() ? (myChipsOn(item.betId).length ? `Click adds ${euro(selectedChip)} · right-click removes one · drag moves one (Shift: all)` : `Click to add a ${euro(selectedChip)} chip`) : 'No more bets';
  tip.appendChild(sub);
  placeTooltip(tip, $('board').querySelector(`.bet[data-bet="${CSS.escape(item.betId)}"]`));
}

function hidePreview() {
  for (const el of document.querySelectorAll('.hl')) el.classList.remove('hl');
  $('tooltip').hidden = true;
}

function highlight(nums) {
  const set = new Set(nums);
  for (const el of document.querySelectorAll('.bet-cell, .bet-zero, .track-cell')) el.classList.toggle('hl', set.has(Number(el.dataset.n)));
}

/** Map owner -> total on one bet, in seat order. */
function ownersOn(betId) {
  const totals = new Map();
  for (const c of S.chips) if (c.bet === betId) totals.set(c.owner, (totals.get(c.owner) ?? 0) + c.value);
  return S.players.filter((p) => totals.has(p.id)).map((p) => [p.id, totals.get(p.id)]);
}

// ---------------------------------------------------------------- racetrack

function buildTrackView() {
  const o = orientation;
  const track = $('track');
  track.className = `track ${o}`;
  const { w, h } = trackSize(o);
  const pct = (v, t) => `${(v / t) * 100}%`;
  const { cells, inner, sectors } = buildTrack(o);
  const nodes = [];
  for (const s of sectors) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `track-sector sector-${s.key}`;
    b.dataset.call = s.key;
    const bet = expandAnnounced(s.key);
    b.setAttribute('aria-label', `${bet.label}: ${bet.units} chips`);
    Object.assign(b.style, { left: pct(inner.x, w), top: pct(inner.y, h), width: pct(inner.w, w), height: pct(inner.h, h), clipPath: s.clip });
    nodes.push(b);
    const l = document.createElement('span');
    l.className = `track-label label-${s.key}`;
    l.setAttribute('aria-hidden', 'true');
    l.textContent = s.label;
    l.style.left = pct(s.labelAt.x, w);
    l.style.top = pct(s.labelAt.y, h);
    nodes.push(l);
  }
  for (const c of cells) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `track-cell c-${colorOf(c.n)}`;
    b.dataset.n = String(c.n);
    b.textContent = String(c.n);
    b.setAttribute('aria-label', `${c.n} and neighbours`);
    Object.assign(b.style, { left: pct(c.rect.x, w), top: pct(c.rect.y, h), width: pct(c.rect.w, w), height: pct(c.rect.h, h) });
    b.addEventListener('click', () => placeCall('neighbours', { number: c.n, count: nbCount }));
    b.addEventListener('pointerenter', () => highlight(expandAnnounced('neighbours', { number: c.n, count: nbCount }).numbers));
    b.addEventListener('pointerleave', hidePreview);
    nodes.push(b);
  }
  track.replaceChildren(...nodes);
  for (const b of document.querySelectorAll('[data-call]')) {
    if (b.dataset.bound) continue;
    b.dataset.bound = '1';
    b.addEventListener('click', () => placeCall(b.dataset.call));
    b.addEventListener('pointerenter', () => highlight(expandAnnounced(b.dataset.call).numbers));
    b.addEventListener('pointerleave', hidePreview);
  }
}

async function placeCall(key, opts = {}) {
  if (!bettingOpen()) { toast('No more bets — wait for the next round.'); return; }
  const call = expandAnnounced(key, opts);
  if (call.units * selectedChip > me().balance) { toast(`${call.label} needs ${euro(call.units * selectedChip)}.`); return; }
  const chips = call.chips.flatMap((c) => Array.from({ length: c.units }, () => ({ bet: c.betId, value: selectedChip })));
  sound.sweep();
  const r = await withPending(chips, () => act('placeCall', { key, value: selectedChip, ...opts }));
  if (r.ok) toast(`${r.label}: ${r.chips.length} chips × ${euro(selectedChip)}.`);
}

// ---------------------------------------------------------------- render

function render() {
  if (!S || $('table').hidden) return;
  const m = me();
  if (!m) return;
  const phase = S.round.phase;
  const open = bettingOpen();
  document.body.dataset.phase = phase;
  document.body.classList.toggle('show-track', mobileTab === 'track');
  document.body.classList.toggle('is-host', isHost());
  document.body.classList.toggle('show-result', phase === 'result');

  // Header
  $('table-name').textContent = S.room.name;
  const seated = S.players.length;
  $('table-sub').textContent = `${S.room.settings.mode === 'live' ? `Live dealer · ${S.room.settings.bettingSeconds} s` : 'Manual spin'} · ${seated} of ${S.room.settings.maxPlayers} players`;
  // Once the round is settled, balances move when the dealer pays, not before. The values held
  // until then are the ones from when the ball was launched.
  const holding = phase === 'result' && spinView?.round === S.round.id && spinView.chips.length > 0 && paidRound !== S.round.id;
  document.body.classList.toggle('dealing', holding);
  const heldOf = (id) => spinView.players.find((p) => p.id === id);
  const heldTable = (id) => spinView.chips.filter((c) => c.owner === id).reduce((a, c) => a + c.value, 0);
  const myHeldTable = holding ? (show?.myTable ?? heldTable(S.you)) : 0;
  const shownBalance = holding ? heldOf(S.you)?.balance ?? m.balance : m.balance;
  setMoney($('my-balance'), shownBalance);
  (tray ??= createTray($('tray'))).set(shownBalance);
  setMoney($('my-table'), holding ? myHeldTable : m.onTable, { animate: false });
  const res = phase === 'result' ? S.me.lastResult : null;
  $('my-delta').textContent = res && res.roundId === S.round.id && res.net && !holding ? signed(res.net) : '';
  $('my-delta').className = `delta ${res?.net > 0 ? 'pos' : 'neg'}`;
  document.body.dataset.outcome = res && res.roundId === S.round.id ? (res.net > 0 ? 'win' : res.net < 0 ? 'lose' : 'even') : '';
  $('settings-btn').hidden = !isHost();
  const myTotal = holding ? (heldOf(S.you)?.balance ?? m.balance) + myHeldTable - m.received : m.balance + m.onTable - m.received;
  $('my-result').textContent = signed(myTotal);
  $('my-result').className = `stat-value ${myTotal > 0 ? 'pos' : myTotal < 0 ? 'neg' : ''}`;
  const out = Boolean(S.me.outOfChips);
  const allowed = S.room.settings.allowTopUps !== false;
  $('topup').hidden = !out || topupDismissed;
  $('topup-open').hidden = !(out && allowed && topupDismissed);
  if (out) {
    $('topup-title').textContent = 'You’re out of chips';
    $('topup-text').textContent = allowed
      ? 'Take another €100 in virtual chips and keep playing at this table. Your seat and colour stay the same.'
      : 'The host has turned off extra chips at this table. You can keep watching, or ask the host to restart the table.';
    $('topup-btn').hidden = !allowed;
    $('tu-now').textContent = euro(m.balance + m.onTable);
    $('tu-received').textContent = euro(m.received);
    $('tu-result').textContent = signed(myTotal);
    $('tu-result').className = myTotal > 0 ? 'pos' : myTotal < 0 ? 'neg' : '';
  }

  // Players
  const readyable = S.players.filter((p) => p.connected && !p.waiting);
  const readyN = readyable.filter((p) => p.ready).length;
  $('ready-count').textContent = phase === 'betting' ? `${readyN} of ${readyable.length} ready` : '';
  $('players').replaceChildren(...S.players.map((p) => {
    const li = document.createElement('li');
    const seatWon = phase === 'result' && p.result?.net > 0;
    li.dataset.player = p.id;
    li.className = `player${p.id === S.you ? ' you' : ''}${p.connected ? '' : ' away'}${p.ready && phase === 'betting' && p.connected && !p.waiting ? ' is-ready' : ''}${seatWon ? ' won' : ''}`;
    const av = avatar(p.name, p.color, p.fg);
    const mid = document.createElement('div');
    mid.className = 'player-mid';
    const nm = document.createElement('span');
    nm.className = 'player-name';
    nm.append(Object.assign(document.createElement('span'), { className: 'pn', textContent: p.id === S.you ? 'You' : p.name, title: p.name }));
    if (p.host) nm.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: 'HOST' }));
    const st = document.createElement('span');
    st.className = 'player-status';
    if (!p.connected) { st.textContent = 'Reconnecting… seat kept'; st.classList.add('warn'); }
    else if (p.waiting) { st.textContent = 'Joins next round'; st.classList.add('warn'); }
    else if (phase === 'result' && p.result) { st.textContent = p.result.net > 0 ? `Won ${signed(p.result.net)}` : p.result.net < 0 ? `Lost ${euro(-p.result.net)}` : (p.result.staked ? 'Even' : 'No bets'); st.classList.add(p.result.net > 0 ? 'pos' : p.result.net < 0 ? 'neg' : 'muted'); }
    else if (p.balance < 1 && !p.onTable) { st.textContent = 'Out of chips'; st.classList.add('warn'); }
    else if (p.ready && phase === 'betting') { st.textContent = 'Ready'; st.classList.add('pos'); }
    else st.textContent = phase === 'betting' ? 'Betting' : 'Watching the wheel';
    const rec = document.createElement('span');
    rec.className = 'player-received';
    rec.textContent = `received ${euro(p.received)}${p.topUps ? ` · ${p.topUps} top-up${p.topUps > 1 ? 's' : ''}` : ''}`;
    mid.append(nm, st, rec);
    const right = document.createElement('div');
    right.className = 'player-right';
    right.dataset.name = p.id === S.you ? 'You' : p.name;
    const bal = document.createElement('strong');
    const held = holding ? heldOf(p.id) : null;
    bal.textContent = euro(held ? held.balance : p.balance);
    const sub = document.createElement('span');
    // Cumulative result (chips now − received); the round's own result shows in the status line.
    const total = held ? held.balance + heldTable(p.id) - p.received : p.total;
    sub.textContent = `result ${signed(total)}`;
    sub.className = total > 0 ? 'pos' : total < 0 ? 'neg' : 'muted';
    sub.title = p.onTable ? `${euro(p.onTable)} on table` : '';
    right.append(bal, sub);
    li.append(av, mid, right);
    return li;
  }));

  // Countdown and host controls
  const live = S.room.settings.mode === 'live';
  $('start-btn').hidden = !(isHost() && live && phase === 'betting');
  $('start-btn').disabled = !(readyable.length && readyN === readyable.length);
  $('start-btn').replaceChildren('Start now', Object.assign(document.createElement('span'), { className: 'start-count', textContent: ` · ${readyN} of ${readyable.length} ready` }));
  $('spin-btn').hidden = !(isHost() && !live && phase === 'betting');
  $('ride-switch').checked = S.me.ride;
  $('ride-switch').disabled = phase === 'spinning';
  $('mine-only').checked = mineOnly;

  // Rack in my colour
  const rack = $('rack');
  if (rack.childElementCount !== CHIPS.length) {
    rack.replaceChildren(...CHIPS.map((v) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rack-chip player-chip';
      b.dataset.value = String(v);
      b.textContent = euro(v);
      b.setAttribute('aria-label', `${euro(v)} chip`);
      b.addEventListener('click', () => { selectedChip = v; sound.click(); render(); });
      return b;
    }));
  }
  for (const el of [rack, $('tray')]) {
    el.style.setProperty('--pc', m.color);
    el.style.setProperty('--pfg', m.fg);
  }
  $('rack-label').textContent = `My chips · ${S.players.find((p) => p.id === S.you).colorName}`;
  if (selectedChip > m.balance && m.balance >= 1) selectedChip = [...CHIPS].reverse().find((v) => v <= m.balance);
  for (const b of rack.children) {
    const v = Number(b.dataset.value);
    const on = v === selectedChip;
    b.disabled = !open || v > m.balance;
    b.setAttribute('aria-pressed', String(on));
    // How many of the selected chip the player can still place.
    const count = Math.floor(shownBalance / v);
    if (on) b.dataset.count = String(count);
    else delete b.dataset.count;
    b.setAttribute('aria-label', on ? `${euro(v)} chip, selected: you can place ${count}` : `${euro(v)} chip`);
  }
  $('undo-btn').disabled = !open || !S.me.canUndo;
  $('clear-btn').disabled = !open || !m.onTable;
  const want = {};
  for (const c of S.me.lastRoundChips) want[c.bet] = (want[c.bet] ?? 0) + c.value;
  let cost = 0;
  for (const [bet, amt] of Object.entries(want)) cost += Math.max(0, amt - myChipsOn(bet).reduce((s, c) => s + c.value, 0));
  $('repeat-btn').disabled = !open || !cost || cost > m.balance;
  $('repeat-btn').querySelector('span').textContent = cost ? `Repeat ${euro(cost)}` : 'Repeat';
  const rb = $('ready-btn');
  rb.disabled = !open;
  rb.setAttribute('aria-pressed', String(S.me.ready));
  rb.textContent = S.me.ready ? 'Ready ✓' : 'I’m ready';

  // Board
  $('board').classList.toggle('locked', !open);
  $('track').classList.toggle('locked', !open);
  const winN = phase === 'result' || phase === 'spinning' ? (phase === 'result' ? S.round.outcome : null) : null;
  for (const el of $('board').querySelectorAll('.bet')) {
    const n = el.dataset.n === undefined ? null : Number(el.dataset.n);
    let win = false;
    if (winN !== null) win = n !== null ? n === winN : (el.classList.contains('bet-outside') && getBet(el.dataset.bet).numbers.includes(winN));
    el.classList.toggle('win', win);
    el.classList.toggle('dim', winN !== null && n !== null && !win);
  }
  for (const el of document.querySelectorAll('.track-cell')) el.classList.toggle('win', winN !== null && Number(el.dataset.n) === winN);
  $('board').querySelector('.dolly')?.remove();
  if (winN !== null && itemByBet.has(`straight:${winN}`)) {
    const it = itemByBet.get(`straight:${winN}`);
    const { w, h } = boardSize(orientation);
    const d = document.createElement('span');
    d.className = 'dolly';
    d.style.left = `${((it.rect.x + it.rect.w * 0.82) / w) * 100}%`;
    d.style.top = `${((it.rect.y + it.rect.h * 0.2) / h) * 100}%`;
    $('board').appendChild(d);
  }
  renderStacks();

  // Wheel and history
  const key = `${S.round.id}:${phase}`;
  if (key !== wheelKey) {
    wheelKey = key;
    const hadKey = prevPhase !== null;
    hidePreview(); // its text ("click to add…") is out of date now
    wheelFocus(phase);
    if (phase === 'spinning') {
      const left = Math.max(300, S.round.endsAt - conn.serverNow());
      wheel.highlight(null);
      wheel.drop(S.round.outcome, left, { minLaps: 4.5 });
      if (hadKey) sound.close();
    } else if (phase === 'result') {
      wheel.rest(S.round.outcome);
      wheel.highlight(S.round.outcome);
      startShow();
    } else {
      endShow();
      wheel.highlight(null);
      wheel.rest(S.history[0] ?? 0);
      if (prevPhase === 'result') sound.open();
    }
    prevPhase = phase;
  }
  const histKey = S.history.slice(0, 12).join(',');
  if (histKey !== shownHistory) {
    shownHistory = histKey;
    for (const list of [$('history'), $('history-top')]) {
      list.replaceChildren(...S.history.slice(0, 12).map((n, i) => {
        const li = document.createElement('li');
        li.textContent = String(n);
        li.className = `hist c-${colorOf(n)}${i === 0 ? ' latest' : ''}`;
        return li;
      }));
    }
  }
  const st = { betting: ['Place your bets', '#4CC384'], spinning: ['No more bets', '#F19A9A'], result: [S.round.outcome !== null ? `${S.round.outcome} · ${cap(S.round.outcomeColor)}` : '', S.round.outcomeColor ? COLOR_HEX[S.round.outcomeColor] : '#A9B3AD'] }[phase];
  $('status-text').textContent = st[0];
  $('status-dot').style.background = st[1];

  // Result card
  $('result-card').hidden = phase !== 'result';
  if (phase === 'result') {
    const n = S.round.outcome;
    $('result-badge').textContent = String(n);
    $('result-badge').style.background = COLOR_HEX[colorOf(n)];
    const d = describeNumber(n);
    const myRes = S.me.lastResult && S.me.lastResult.roundId === S.round.id ? S.me.lastResult : null;
    const rn = $('result-net');
    rn.textContent = !myRes || !myRes.lines?.length ? (S.me.waiting ? 'You join next round' : 'No bets this round') : myRes.net > 0 ? `You won ${euro(myRes.net)}` : myRes.net < 0 ? `You lost ${euro(-myRes.net)}` : 'You broke even';
    rn.className = `result-net ${myRes?.net > 0 ? 'pos' : myRes?.net < 0 ? 'neg' : ''}`;
    $('result-props').textContent = n === 0 ? '0 Green · all outside bets lose' : `${n} ${cap(d.color)} · ${cap(d.parity)} · ${d.half === 'low' ? '1–18' : '19–36'} · ${['1st', '2nd', '3rd'][d.dozen - 1]} dozen · Column ${d.column}`;
    $('results').replaceChildren(...S.players.map((p) => {
      const li = document.createElement('li');
      li.className = `result-row${p.id === S.you ? ' you' : ''}`;
      const name = document.createElement('span');
      name.className = 'result-name';
      name.textContent = p.id === S.you ? `${p.name} (you)` : p.name;
      const detail = document.createElement('span');
      detail.className = 'muted small';
      if (p.id === S.you && S.me.lastResult?.lines.length) detail.textContent = S.me.lastResult.lines.map((l) => `${betName(l.betId)} ${l.won ? `+${euro(l.winnings)}` : `−${euro(l.stake)}`}`).join(' · ');
      else detail.textContent = p.result?.staked ? `staked ${euro(p.result.staked)}` : 'no bets';
      const net = document.createElement('strong');
      net.textContent = p.result?.staked ? signed(p.result.net) : '—';
      net.className = p.result?.net > 0 ? 'pos' : p.result?.net < 0 ? 'neg' : 'muted';
      const left = document.createElement('div');
      left.className = 'stack-2';
      left.append(name, detail);
      li.append(avatar(p.name, p.color, p.fg), left, net);
      return li;
    }));
  }

  renderMyBets();
  if (inspectBet) renderInspector();
  tick(true);
}

function renderStacks() {
  const layer = $('stacks');
  if (!layer || (show && paidRound !== S.round.id && S.round.phase === 'result')) return;
  const { w, h } = boardSize(orientation);
  const byBet = new Map();
  const shown = [...S.chips, ...pending.map((p) => ({ ...p, owner: S.you, pending: true }))];
  for (const c of shown) {
    if (mineOnly && c.owner !== S.you) continue;
    if (!byBet.has(c.bet)) byBet.set(c.bet, []);
    byBet.get(c.bet).push(c);
  }
  const won = S.round.phase === 'result';
  const nodes = [];
  const nextTotals = new Map([['*', 1]]);
  for (const [bet, chips] of byBet) {
    const it = itemByBet.get(bet);
    if (!it) continue;
    const totals = new Map();
    for (const c of chips) totals.set(c.owner, (totals.get(c.owner) ?? 0) + c.value);
    const owners = S.players.filter((p) => totals.has(p.id));
    const total = chips.reduce((s, c) => s + c.value, 0);
    let acc = 0;
    const ring = owners.map((p) => { const a = (acc / total) * 100; acc += totals.get(p.id); return `${p.color} ${a.toFixed(2)}% ${((acc / total) * 100).toFixed(2)}%`; }).join(', ');
    const mine = totals.has(S.you);
    const el = document.createElement('div');
    const winner = won && getBet(bet).numbers.includes(S.round.outcome);
    const changed = !won && stackTotals.has('*') && stackTotals.get(bet) !== total;
    el.className = `stack${mine ? ' mine' : ''}${winner ? ' winner' : ''}${chips.some((c) => c.pending) ? ' pending' : ''}${changed ? ' pop' : ''}`;
    el.dataset.bet = bet;
    nextTotals.set(bet, total);
    const at = chipAnchor(it);
    el.style.left = `${(at.x / w) * 100}%`;
    el.style.top = `${(at.y / h) * 100}%`;
    el.style.background = `conic-gradient(${ring})`;
    const inner = document.createElement('span');
    inner.className = 'stack-total';
    inner.textContent = total >= 1000 ? `${Math.round(total / 100) / 10}k` : `€${total}`;
    el.appendChild(inner);
    el.setAttribute('aria-hidden', 'true');
    if (owners.length > 1 || mine) {
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'stack-badge';
      badge.textContent = String(owners.length);
      badge.title = 'Show who bet here';
      badge.tabIndex = -1;
      badge.addEventListener('click', (e) => { e.stopPropagation(); openInspector(bet); });
      el.appendChild(badge);
    }
    if (mine) attachDrag(el, bet);
    nodes.push(el);
  }
  layer.replaceChildren(...nodes);
  stackTotals = nextTotals;
}

/** A stack drawn for the end of the round: `entries` are { owner, value } in owner colours. */
function ringStack(bet, entries, { extra = '', payout = false } = {}) {
  const it = itemByBet.get(bet);
  const { w, h } = boardSize(orientation);
  const players = spinView?.players ?? S.players;
  const totals = new Map();
  for (const c of entries) totals.set(c.owner, (totals.get(c.owner) ?? 0) + c.value);
  const owners = players.filter((p) => totals.has(p.id));
  const total = entries.reduce((a, c) => a + c.value, 0);
  let acc = 0;
  const ring = owners.map((p) => { const a = (acc / total) * 100; acc += totals.get(p.id); return `${p.color} ${a.toFixed(2)}% ${((acc / total) * 100).toFixed(2)}%`; }).join(', ');
  const el = document.createElement('div');
  el.className = `stack show-stack${totals.has(S.you) ? ' mine' : ''} ${extra}`.trim();
  if (payout) el.dataset.payout = bet;
  else el.dataset.bet = bet;
  const at = chipAnchor(it);
  // Payouts sit beside the stake on the dealer's side (left on the wide table, above on phones).
  const [px, py] = !payout ? [0, 0] : orientation === 'vertical' ? [6, -26] : [-36, -6];
  el.style.left = px ? `calc(${(at.x / w) * 100}% + ${px}px)` : `${(at.x / w) * 100}%`;
  el.style.top = py ? `calc(${(at.y / h) * 100}% + ${py}px)` : `${(at.y / h) * 100}%`;
  el.style.background = `conic-gradient(${ring || '#888 0 100%'})`;
  const inner = document.createElement('span');
  inner.className = 'stack-total';
  inner.textContent = total >= 1000 ? `${Math.round(total / 100) / 10}k` : `€${total}`;
  el.appendChild(inner);
  el.setAttribute('aria-hidden', 'true');
  return el;
}

function endShow() {
  if (!show) return;
  show.run.cancel();
  paidRound = show.round;
  show = null;
  clearOverlay();
}

/**
 * The end of a round, as at a real table: every stack stays while the number is announced;
 * the dealer sweeps the losing stacks, sets each payout beside its winning stack, then pushes
 * each player's money to their seat (winning stakes that ride stay). Balances move when the
 * money arrives. Amounts follow the server's settlement; nothing here changes it.
 */
function startShow() {
  endShow();
  const v = spinView;
  if (!v || v.round !== S.round.id || !v.chips.length) return;
  const n = S.round.outcome;
  const chips = v.chips.filter((c) => itemByBet.has(c.bet) && (!mineOnly || c.owner === S.you));
  const byBet = new Map();
  for (const c of chips) {
    if (!byBet.has(c.bet)) byBet.set(c.bet, []);
    byBet.get(c.bet).push(c);
  }
  show = { round: S.round.id, run: createRun(), myTable: v.chips.filter((c) => c.owner === S.you).reduce((a, c) => a + c.value, 0) };
  const stakeEls = new Map([...byBet].map(([bet, list]) => [bet, ringStack(bet, list, { extra: betWins(getBet(bet), n) ? 'winner' : '' })]));
  $('stacks').replaceChildren(...stakeEls.values());
  playShow(show, byBet, stakeEls, n);
}

async function playShow(sh, byBet, stakeEls, n) {
  const { run } = sh;
  const layer = $('stacks');
  // Distance of a stack from the wheel, where the dealer's float is.
  const w = bank.element.getBoundingClientRect();
  const far = (bet) => {
    const c = stakeEls.get(bet).getBoundingClientRect();
    return Math.hypot(c.left - (w.left + w.width / 2), c.top - (w.top + w.height / 2));
  };
  const colourOf = (id) => (spinView?.players ?? S.players).find((p) => p.id === id) ?? { color: '#888', fg: '#fff' };
  const mine = S.me.lastResult?.roundId === S.round.id ? S.me.lastResult : null;
  const finish = () => {
    paidRound = sh.round;
    if (mine?.net > 0) sound.win(mine.net >= mine.totalStake * 5);
    else if (mine?.lines.length && mine.totalWinnings === 0) sound.lose();
    render();
  };
  await run.wait(SHOW.HOLD);

  // 1. Losing stacks go into the dealer's float by the wheel, farthest first; each player's
  //    chips join the stack of their colour there.
  const losers = [...byBet.keys()].filter((b) => !betWins(getBet(b), n)).sort((a, b) => far(b) - far(a));
  if (losers.length) {
    const step = stagger(losers.length, 60, SHOW.SWEEP_SPREAD);
    losers.forEach((bet, i) => {
      const perOwner = new Map();
      for (const c of byBet.get(bet)) perOwner.set(c.owner, (perOwner.get(c.owner) ?? 0) + c.value);
      const [first] = perOwner.keys();
      const p = colourOf(first);
      flyTo(stakeEls.get(bet), bank.target(first, p.color, p.fg), { duration: SHOW.SWEEP, delay: i * step, land: true });
      run.at(i * step + SHOW.SWEEP * 0.3, () => sound.lift());
      run.at(i * step + SHOW.SWEEP, () => {
        for (const [owner, amount] of perOwner) {
          const q = colourOf(owner);
          bank.target(owner, q.color, q.fg);
          bank.add(owner, chipsFor(amount));
        }
        sound.chip();
      });
    });
    sound.sweep();
    await run.wait(SHOW.SWEEP + step * (losers.length - 1));
    for (const bet of losers) {
      stakeEls.get(bet).remove();
      sh.myTable -= byBet.get(bet).filter((c) => c.owner === S.you).reduce((a, c) => a + c.value, 0);
    }
    render();
  }
  const winners = [...byBet.keys()].filter((b) => betWins(getBet(b), n));
  if (!winners.length) { finish(); return; }

  // 2. Each winning stack is paid beside it, in its owners' colours.
  bringIntoView(stakeEls.get(winners.find((b) => byBet.get(b).some((c) => c.owner === S.you)) ?? winners[0]));
  await run.wait(losers.length ? SHOW.GAP : 0);
  const step = stagger(winners.length, SHOW.PAY_STEP, SHOW.PAY_SPREAD_MAX);
  const pays = new Map(winners.map((bet, i) => {
    const payout = getBet(bet).payout;
    const el = ringStack(bet, byBet.get(bet).map((c) => ({ owner: c.owner, value: c.value * payout })), { extra: 'payout', payout: true });
    layer.appendChild(el);
    // The dealer takes the payout from the float and sets it beside the winning stack.
    el.style.visibility = 'hidden';
    const total = byBet.get(bet).reduce((a, c) => a + c.value * payout, 0);
    run.at(i * step, () => flyFrom(bank.take(chipsFor(total)), el));
    run.at(i * step + SHOW.PAY * 0.85, () => sound.chip());
    return [bet, el];
  }));
  await run.wait(SHOW.PAY + step * (winners.length - 1) + SHOW.ADMIRE);

  // 3. Each player's winnings (and stakes that do not ride) travel to their seat.
  const riding = new Set(S.chips.map((c) => c.id));
  const flights = [];
  for (const bet of winners) {
    const payout = getBet(bet).payout;
    const perOwner = new Map();
    for (const c of byBet.get(bet)) {
      const amount = c.value * payout + (riding.has(c.id) ? 0 : c.value);
      perOwner.set(c.owner, (perOwner.get(c.owner) ?? 0) + amount);
    }
    pays.get(bet).remove();
    for (const [owner, amount] of perOwner) {
      const el = ringStack(bet, [{ owner, value: amount }], { extra: 'payout', payout: true });
      layer.appendChild(el);
      const rail = $('tray-rail');
      const seat = owner === S.you ? (rail?.getClientRects().length ? rail : $('my-balance')) : document.querySelector(`#players li[data-player="${CSS.escape(owner)}"] .avatar`);
      flights.push([el, seat]);
    }
    const stay = byBet.get(bet).filter((c) => riding.has(c.id));
    const old = stakeEls.get(bet);
    if (stay.length) old.replaceWith(ringStack(bet, stay, { extra: 'winner' }));
    else old.remove();
  }
  const step2 = stagger(flights.length, SHOW.COLLECT_STEP, SHOW.COLLECT_SPREAD_MAX);
  flights.forEach(([el, seat], i) => flyTo(el, seat, { delay: i * step2 }));
  sound.sweep();
  await run.wait(SHOW.COLLECT * 0.92);
  finish();
}

function renderMyBets() {
  const mine = new Map();
  for (const c of S.chips) {
    if (c.owner !== S.you) continue;
    if (!mine.has(c.bet)) mine.set(c.bet, []);
    mine.get(c.bet).push(c);
  }
  const open = bettingOpen();
  $('mybets-empty').hidden = mine.size > 0;
  document.body.classList.toggle('has-bets', mine.size > 0);
  $('mybets').replaceChildren(...[...mine].map(([bet, chips]) => {
    const li = document.createElement('li');
    const total = chips.reduce((s, c) => s + c.value, 0);
    const name = document.createElement('div');
    name.className = 'stack-2';
    const t = document.createElement('strong');
    t.textContent = `${getBet(bet).label} · ${euro(total)}`;
    const counts = denomCounts(chips);
    const sub = document.createElement('span');
    sub.className = 'muted small';
    sub.textContent = counts.map(([v, k]) => `${euro(v)}${k > 1 ? ` ×${k}` : ''}`).join(' + ');
    name.append(t, sub);
    const btns = document.createElement('div');
    btns.className = 'mybet-actions';
    for (const [v] of counts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-dark btn-sm';
      b.textContent = `−${euro(v)}`;
      b.setAttribute('aria-label', `Remove one ${euro(v)} chip from ${getBet(bet).label}`);
      b.disabled = !open;
      b.addEventListener('click', () => removeOne(bet, v));
      btns.appendChild(b);
    }
    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'btn btn-dark btn-sm';
    all.textContent = 'Remove';
    all.setAttribute('aria-label', `Remove all your chips from ${getBet(bet).label}`);
    all.disabled = !open;
    all.addEventListener('click', async () => { const r = await act('removeBet', { bet }); if (r.ok) toast(`Removed your ${euro(r.removed)} from ${betName(bet)}.`); });
    btns.appendChild(all);
    li.append(name, btns);
    return li;
  }));
}

function denomCounts(chips) {
  const m = new Map();
  for (const c of chips) m.set(c.value, (m.get(c.value) ?? 0) + 1);
  return [...m].sort((a, b) => b[0] - a[0]);
}

// ---------------------------------------------------------------- countdown

function tick(fromRender = false) {
  if (!S || $('table').hidden) return;
  const r = S.round;
  const now = conn.serverNow();
  const live = S.room.settings.mode === 'live';
  let title;
  let time = '';
  let pct = 0;
  let color = '#4CC384';
  if (r.phase === 'betting') {
    if (S.me?.waiting) title = 'You join at the next betting round';
    else if (live) {
      const left = Math.max(0, r.endsAt - now);
      title = left > 0 ? 'Bets close for everyone in' : 'Bets are closed';
      time = left > 0 ? `${Math.ceil(left / 1000)} s` : '';
      pct = (left / (S.room.settings.bettingSeconds * 1000)) * 100;
      if (left < 5000) color = '#E8C777';
    } else {
      title = isHost() ? 'Press Spin when everyone is ready' : 'The host will spin';
      pct = 100;
    }
  } else if (r.phase === 'spinning') {
    title = 'The ball is rolling';
    color = '#F08B8B';
    pct = 100;
  } else {
    const left = Math.max(0, r.endsAt - now);
    title = 'Next round in';
    time = `${Math.ceil(left / 1000)} s`;
    color = '#A9B3AD';
    pct = (left / Math.max(1, r.endsAt - r.startedAt)) * 100;
  }
  $('cd-title').textContent = title;
  $('cd-time').textContent = time;
  $('cd-time').style.color = time && color === '#E8C777' ? color : '';
  $('cd-fill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
  $('cd-fill').style.background = color;
  const wasOpen = !$('board').classList.contains('locked');
  if (!fromRender && wasOpen !== bettingOpen()) render(); // the deadline passed on this screen
}
setInterval(() => tick(), 200);

// ---------------------------------------------------------------- drag and drop (mouse / pen)

function attachDrag(el, bet) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest('.stack-badge')) return; // the badge opens the inspector instead
    if (e.pointerType === 'touch') {
      // Touch: short tap places, long press inspects (no free dragging on phones).
      const start = { x: e.clientX, y: e.clientY };
      let fired = false;
      const timer = setTimeout(() => { fired = true; openInspector(bet); }, LONG_PRESS_MS);
      const end = (ev) => {
        clearTimeout(timer);
        el.removeEventListener('pointerup', end);
        el.removeEventListener('pointermove', move);
        if (!fired && ev.type === 'pointerup') onBetClick(bet);
      };
      const move = (ev) => { if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 10) { clearTimeout(timer); el.removeEventListener('pointermove', move); } };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointermove', move);
      return;
    }
    e.preventDefault();
    const chip = myChipsOn(bet)[0];
    if (!chip) return;
    startDrag(e, el, bet, chip);
  });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!isTouchContext(e)) removeOne(bet); });
}

function startDrag(e, el, bet, chip) {
  const all = e.shiftKey; // Shift-drag takes all of your chips on this spot
  const allTotal = myChipsOn(bet).reduce((s, c) => s + c.value, 0);
  const start = { x: e.clientX, y: e.clientY };
  let dragging = false;
  let target = null;
  const ghost = $('drag-ghost');
  const drop = $('dropzone');
  el.setPointerCapture(e.pointerId);
  const where = (ev) => {
    ghost.hidden = true;
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    ghost.hidden = !dragging;
    if (under?.closest('#dropzone')) return 'remove';
    const b = under?.closest('#board [data-bet]');
    return b && !b.classList.contains('stack') ? b.dataset.bet : (under?.closest('.stack')?.dataset.bet ?? null);
  };
  const onMove = (ev) => {
    if (!dragging && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6) return;
    if (!dragging) {
      if (!bettingOpen()) { cleanup(); toast('No more bets — chips are locked.'); return; }
      dragging = true;
      ghost.textContent = euro(all ? allTotal : chip.value);
      ghost.style.setProperty('--pc', me().color);
      ghost.style.setProperty('--pfg', me().fg);
      ghost.hidden = false;
      drop.hidden = false;
      document.body.classList.add('dragging');
      hidePreview();
    }
    ghost.style.left = `${ev.clientX}px`;
    ghost.style.top = `${ev.clientY}px`;
    target = where(ev);
    for (const x of document.querySelectorAll('.drop-target')) x.classList.remove('drop-target');
    drop.classList.toggle('active', target === 'remove');
    if (target && target !== 'remove' && target !== bet) $('board').querySelector(`.bet[data-bet="${CSS.escape(target)}"]`)?.classList.add('drop-target');
  };
  const onUp = async (ev) => {
    const wasDragging = dragging;
    const t = wasDragging ? where(ev) : null; // read the drop target before the remove area is hidden
    cleanup();
    if (!wasDragging) { onBetClick(bet); return; }
    if (t === 'remove') {
      const r = all ? await act('removeBet', { bet }) : await act('remove', { chip: chip.id });
      if (r.ok) toast(all ? `Removed your ${euro(r.removed)} from ${betName(bet)}.` : `Removed your ${euro(r.removed)} chip from ${betName(bet)}.`);
    } else if (t && t !== bet) {
      const r = all ? await act('moveBet', { from: bet, to: t }) : await act('move', { chip: chip.id, to: t });
      if (r.ok) toast(all ? `Moved your ${euro(r.moved)} to ${betName(t)}.` : `Moved your ${euro(chip.value)} chip to ${betName(t)}.`);
    } else {
      toast('Move cancelled — your bet is unchanged.');
    }
  };
  const onKey = (ev) => { if (ev.key === 'Escape') { cleanup(); toast('Move cancelled — your bet is unchanged.'); } };
  function cleanup() {
    el.removeEventListener('pointermove', onMove);
    el.removeEventListener('pointerup', onUp);
    el.removeEventListener('pointercancel', cleanup);
    window.removeEventListener('keydown', onKey);
    try { el.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    ghost.hidden = true;
    drop.hidden = true;
    drop.classList.remove('active');
    document.body.classList.remove('dragging');
    for (const x of document.querySelectorAll('.drop-target')) x.classList.remove('drop-target');
  }
  el.addEventListener('pointermove', onMove);
  el.addEventListener('pointerup', onUp);
  el.addEventListener('pointercancel', cleanup);
  window.addEventListener('keydown', onKey);
}

// ---------------------------------------------------------------- inspector (shared stack details)

let inspectorOpenedAt = 0;
function openInspector(bet) {
  inspectBet = bet;
  inspectorOpenedAt = Date.now();
  hidePreview();
  renderInspector();
  $('inspector').hidden = false;
  $('scrim').hidden = !mq.matches;
  const it = itemByBet.get(bet);
  const panel = $('inspector');
  if (!mq.matches && it) {
    const { w, h } = boardSize(orientation);
    const r = $('board').getBoundingClientRect();
    const x = r.left + (it.anchor.x / w) * r.width;
    const y = r.top + (it.anchor.y / h) * r.height;
    panel.style.left = `${Math.min(Math.max(x - 150, 12), innerWidth - 320)}px`;
    panel.style.top = `${Math.min(y + 24 + scrollY, scrollY + innerHeight - 340)}px`;
  } else {
    panel.style.left = '';
    panel.style.top = '';
  }
  $('insp-close').focus();
}

function closeInspector() {
  inspectBet = null;
  $('inspector').hidden = true;
  $('scrim').hidden = true;
}

function renderInspector() {
  const bet = inspectBet;
  const b = getBet(bet);
  const owners = ownersOn(bet);
  const total = owners.reduce((s, [, t]) => s + t, 0);
  $('insp-title').textContent = `${b.label} · ${euro(total)}`;
  $('insp-sub').textContent = `${owners.length} player${owners.length === 1 ? '' : 's'} · pays ${b.payout}:1`;
  const open = bettingOpen();
  const mine = myChipsOn(bet);
  $('insp-mine-head').hidden = !mine.length;
  $('insp-mine').replaceChildren(...denomCounts(mine).map(([v, k]) => {
    const li = document.createElement('li');
    const chip = document.createElement('span');
    chip.className = 'mini-chip';
    chip.style.setProperty('--pc', me().color);
    chip.style.setProperty('--pfg', me().fg);
    chip.textContent = euro(v);
    const label = document.createElement('span');
    label.textContent = `${k} × ${euro(v)} chip${k > 1 ? 's' : ''}`;
    const minus = document.createElement('button');
    minus.type = 'button';
    minus.className = 'btn btn-dark btn-sm';
    minus.textContent = '−';
    minus.setAttribute('aria-label', `Remove one ${euro(v)} chip`);
    minus.disabled = !open;
    minus.addEventListener('click', () => removeOne(bet, v));
    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'btn btn-dark btn-sm';
    plus.textContent = '+';
    plus.setAttribute('aria-label', `Add a ${euro(v)} chip`);
    plus.disabled = !open || v > me().balance;
    plus.addEventListener('click', () => act('place', { bet, value: v }));
    li.append(chip, label, minus, plus);
    return li;
  }));
  const others = owners.filter(([id]) => id !== S.you);
  $('insp-others-head').hidden = !others.length;
  $('insp-others').replaceChildren(...others.map(([id, t]) => {
    const p = playerById(id);
    const li = document.createElement('li');
    const dot = document.createElement('i');
    dot.className = 'dot';
    dot.style.background = p.color;
    const name = document.createElement('span');
    name.textContent = p.name;
    const amt = document.createElement('strong');
    amt.textContent = euro(t);
    li.append(dot, name, amt);
    return li;
  }));
  $('insp-remove-all').hidden = !mine.length;
  $('insp-move').hidden = !mine.length;
  $('insp-remove-all').disabled = !open;
  $('insp-move').disabled = !open;
  $('insp-remove-all').textContent = `Remove all mine (${euro(mine.reduce((s, c) => s + c.value, 0))})`;
  if (!owners.length) closeInspector();
}

$('insp-close').addEventListener('click', closeInspector);
// The click that follows lifting the finger after a long-press must not close the sheet.
$('scrim').addEventListener('click', () => { if (Date.now() - inspectorOpenedAt > 700) closeInspector(); });
$('insp-remove-all').addEventListener('click', async () => {
  const bet = inspectBet;
  const r = await act('removeBet', { bet });
  if (r.ok) toast(`Removed your ${euro(r.removed)} from ${betName(bet)}.`);
});
$('insp-move').addEventListener('click', () => {
  moveFrom = inspectBet;
  closeInspector();
  document.body.classList.add('moving');
  toast(`Tap or click the new spot for your chips from ${betName(moveFrom)}. Escape cancels.`, 4000);
});
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (moveFrom) { moveFrom = null; document.body.classList.remove('moving'); toast('Move cancelled — your bet is unchanged.'); }
  if (inspectBet) closeInspector();
});

// ---------------------------------------------------------------- controls

$('undo-btn').addEventListener('click', async () => { const r = await act('undo'); if (r.ok) { sound.lift(); toast(`Undone: ${euro(r.removed)} back to your balance.`); } });
$('clear-btn').addEventListener('click', async () => { const r = await act('clear'); if (r.ok) { sound.sweep(); toast(`Cleared your bets: ${euro(r.removed)} back to your balance.`); } });
$('repeat-btn').addEventListener('click', async () => { const r = await act('repeat'); if (r.ok) sound.sweep(); });
$('ready-btn').addEventListener('click', () => { sound.click(); act('ready', { on: !S.me.ready }); });
bindSoundButton($('sound-btn'));
$('topup-btn').addEventListener('click', async () => {
  const r = await act('topUp');
  if (r.ok) { topupDismissed = false; render(); }
});
$('topup-later').addEventListener('click', () => { topupDismissed = true; render(); });
$('topup-open').addEventListener('click', () => { topupDismissed = false; render(); });
$('restart-open').addEventListener('click', () => {
  $('restart-text').textContent = `Everyone (${S.players.length} player${S.players.length === 1 ? '' : 's'}) goes back to €100, chips on the table return to their owners, and totals and history are cleared. This can’t be undone.`;
  $('restart-dialog').showModal();
});
$('restart-dialog').addEventListener('close', async () => {
  if ($('restart-dialog').returnValue !== 'restart') return;
  $('settings-dialog').close('cancel');
  const r = await act('restart');
  if (!r.ok && r.code === 'bets-closed') toast('Restart while betting is open — not during a spin.');
});
$('start-btn').addEventListener('click', () => act('start'));
$('spin-btn').addEventListener('click', () => act('start'));
$('ride-switch').addEventListener('change', (e) => act('ride', { on: e.target.checked }));
$('mine-only').addEventListener('change', (e) => { mineOnly = e.target.checked; render(); });
$('nb-minus').addEventListener('click', () => { nbCount = Math.max(NEIGHBOUR_RANGE.min, nbCount - 1); $('nb-count').textContent = String(nbCount); });
$('nb-plus').addEventListener('click', () => { nbCount = Math.min(NEIGHBOUR_RANGE.max, nbCount + 1); $('nb-count').textContent = String(nbCount); });
for (const [id, tab] of [['tab-table', 'table'], ['tab-track', 'track']]) {
  $(id).addEventListener('click', () => {
    mobileTab = tab;
    $('tab-table').setAttribute('aria-selected', String(tab === 'table'));
    $('tab-track').setAttribute('aria-selected', String(tab === 'track'));
    render();
  });
}
$('invite-btn').addEventListener('click', async () => {
  const url = S?.room.inviteUrl ?? `${location.origin}/t/${invite}`;
  const local = /\/\/(localhost|127\.|\[::1\])/.test(url);
  try {
    await navigator.clipboard.writeText(url);
    toast(local ? 'Copied — but this address only works on this computer. Run “npm run share” for a link friends can open.' : 'Invitation link copied. Paste it into a chat with your friends.', local ? 6000 : 2600);
  } catch {
    prompt('Copy this invitation link:', url); // clipboard blocked: let the player copy it by hand
  }
});
$('settings-btn').addEventListener('click', () => {
  const s = S.room.settings;
  for (const r of document.querySelectorAll('[name="s-mode"]')) r.checked = r.value === s.mode;
  $('s-seconds').value = String(s.bettingSeconds);
  $('s-max').value = String(s.maxPlayers);
  $('s-topups').checked = s.allowTopUps !== false;
  $('settings-dialog').showModal();
});
$('settings-dialog').addEventListener('close', async () => {
  if ($('settings-dialog').returnValue !== 'save') return;
  const r = await act('settings', { settings: { mode: document.querySelector('[name="s-mode"]:checked').value, bettingSeconds: Number($('s-seconds').value), maxPlayers: Number($('s-max').value), allowTopUps: $('s-topups').checked } });
  if (r.ok) toast('Table settings saved.');
});
$('leave-btn').addEventListener('click', () => {
  $('leave-text').textContent = S.round.phase === 'betting'
    ? 'Your chips come back to you and your seat is freed. You can join again with the invitation link, starting from €100.'
    : 'Your chips in play are settled first, then your seat is freed.';
  $('leave-dialog').showModal();
});
$('leave-dialog').addEventListener('close', async () => {
  if ($('leave-dialog').returnValue !== 'leave') return;
  await act('leave');
  forgetSession();
  conn.close();
  location.href = '/mp';
});
mq.addEventListener('change', () => buildBoard());

start();

// Read-only hooks for automated tests; the game never reads them.
globalThis.__mp = { get state() { return S; }, get wheel() { return wheel; }, serverNow: () => conn.serverNow() };
