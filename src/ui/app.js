// Wires the game state, the dealer and the DOM together.

import {
  CHIP_VALUES, GameError, newGame, placeChip, placeAnnounced, undo, clearBets, repeatBets,
  repeatCost, tableTotal, isBankrupt, setSetting, settingsOf,
} from '../game.js';
import { getBet } from '../bets.js';
import { expandAnnounced, NEIGHBOUR_RANGE } from '../announced.js';
import { colorOf, describeNumber, neighbours } from '../wheel.js';
import { createDealer, TIMING } from '../dealer.js';
import { loadGame, saveGame, clearSavedGame, claimTable, ownsTable, watchTable } from '../storage.js';
import { buildLayout, boardSize, chipAnchor } from './layout.js';
import { buildTrack, trackSize } from './racetrack.js';
import { createWheelView } from './wheelView.js';
import { sound, bindSoundButton } from './sound.js';
import { setMoney, createWheelFocus } from './fx.js';
import { SHOW, createRun, stagger, flyTo, flyFrom, clearOverlay, bringIntoView } from './croupier.js';
import { createBank, chipsFor } from './bank.js';
import { placeTooltip } from './tooltip.js';
import { createTray } from './tray.js';

const $ = (id) => document.getElementById(id);
const euro = (n) => `€${n.toLocaleString('en-US')}`;
const signedEuro = (n) => (n > 0 ? `+${euro(n)}` : n < 0 ? `−${euro(-n)}` : '€0');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const ordinal = (d) => ['1st', '2nd', '3rd'][d - 1];
const COLOR_HEX = { red: '#B3232B', black: '#17191B', green: '#11804A' };
const CHIP_TONES = { 1: 'chip-1', 5: 'chip-5', 10: 'chip-10', 25: 'chip-25', 50: 'chip-50' };
// Chip colours as seen from the side in the dealer's float: [body, edge inserts].
const TONE_COLORS = { 'chip-1': ['#F1ECE1', '#2B4C8C'], 'chip-5': ['#B81D2A', '#F7EBDD'], 'chip-10': ['#1F55B5', '#F7EBDD'], 'chip-25': ['#16794A', '#F7EBDD'], 'chip-50': ['#1B1D21', '#D8B25A'] };

let state = null;
let dealer = null;
let wheel = null;
let selectedChip = 5;
let orientation = null;
let itemByBet = new Map();
let toastTimer = null;
let nbCount = NEIGHBOUR_RANGE.standard;
let mobileTab = 'table';
let locked = false;

// Phone layout (vertical table). Short landscape screens keep the horizontal table.
const mqMobile = matchMedia('(max-width: 760px) and (min-height: 521px), (max-width: 559px)');
const wheelFocus = createWheelFocus(1200);
let heroWheel = null;
let prevLayout = {};
// The end of the round being shown: what the table and the balance show until the dealer has
// swept the losing chips and paid the winners (the game itself is already settled).
let show = null;
let paidRound = null; // the last round whose payout has been shown
let tray = null;
let bank = null; // the dealer's float beside the wheel
const TAB_ID = Array.from(crypto.getRandomValues(new Uint32Array(2)), (x) => x.toString(16).padStart(8, '0')).join('');

// ---------------------------------------------------------------- start screen

function showStart() {
  $('game-screen').hidden = true;
  $('tab-lock').hidden = true;
  $('start-screen').hidden = false;
  document.body.dataset.phase = 'start';
  heroWheel ??= createWheelView($('hero-wheel'), { decorative: true });
  const saved = loadGame();
  $('saved-game').hidden = !saved;
  $('saved-divider').hidden = !saved;
  $('start-text').textContent = saved
    ? 'Virtual chips only. Starting over replaces the saved game.'
    : 'Virtual chips only. No account, no deposits, no withdrawals.';
  if (saved) {
    $('saved-balance').textContent = euro(saved.balance + tableTotal(saved));
    $('saved-detail').textContent = `after ${saved.roundsPlayed} round${saved.roundsPlayed === 1 ? '' : 's'}`;
  }
  (saved ? $('continue-btn') : $('start-btn')).focus();
}

function initStartScreen() {
  $('start-btn').addEventListener('click', () => startGame(newGame()));
  $('continue-btn').addEventListener('click', () => {
    const saved = loadGame();
    if (saved) startGame(saved);
    else showStart();
  });
}

// ---------------------------------------------------------------- game lifecycle

/** All state changes go through here: persist first (only while this tab owns the table). */
function setState(next) {
  if (!ownsTable(TAB_ID)) {
    lockOut();
    return;
  }
  state = next;
  saveGame(state, TAB_ID);
  render();
}

function startGame(initial) {
  state = initial;
  locked = false;
  claimTable(TAB_ID);
  saveGame(state, TAB_ID);
  $('tab-lock').hidden = true;
  $('start-screen').hidden = true;
  $('game-screen').hidden = false;
  selectedChip = state.balance >= 5 ? 5 : 1;
  heroWheel?.destroy();
  heroWheel = null;
  prevLayout = { ...state.layout };
  wheel ??= createWheelView($('wheel'), {
    onTick: (strength) => sound.tick(strength),
    onLand: () => sound.land(),
    onRoll: (level) => sound.roll(level),
  });
  wheel.rest(state.history[0] ?? 0);
  if (bank) bank.reset();
  else bank = createBank($('wheel').parentElement, $('wheel'));
  endShow();
  buildBoard(true);
  dealer?.stop();
  dealer = createDealer({ getState: () => state, setState, onPhase, mode: settingsOf(state).mode });
  dealer.start();
  render();
}

/** Another tab took over the table: stop playing here and say so. */
function lockOut() {
  if (locked) return;
  locked = true;
  endShow();
  dealer?.stop();
  dealer = null;
  wheel?.rest(state?.history[0] ?? 0);
  $('tab-lock').hidden = false;
  $('tab-lock-btn').focus();
}

function onPhase(phase) {
  const previous = document.body.dataset.phase;
  $('tooltip').hidden = true; // its text ("click to add…") is out of date now
  document.body.dataset.phase = phase.name;
  wheelFocus(phase.name === 'closed' ? 'spinning' : phase.name);
  switch (phase.name) {
    case 'betting':
      endShow();
      wheel.highlight(null);
      wheel.rest(state.history[0] ?? 0);
      if (previous === 'result') sound.open();
      break;
    case 'lastbets':
      wheel.launch();
      announce('Ball in play. Last bets.');
      break;
    case 'closed':
      // Manual spins launch and drop in one go, so the ball still makes 4+ laps.
      wheel.highlight(null);
      wheel.drop(phase.outcome, phase.endsAt - phase.startedAt, { minLaps: phase.manual ? 4.5 : 1.5 });
      sound.close();
      announce('No more bets.');
      break;
    case 'result': {
      wheel.rest(phase.outcome);
      wheel.highlight(phase.outcome);
      startShow();
      break;
    }
    default:
  }
  render();
}

function accepting() {
  return !locked && Boolean(dealer?.acceptingBets) && state.round.status === 'open';
}

function tryAction(fn, cue = 'chip') {
  if (!accepting()) {
    toast('No more bets — wait for the next round.');
    return;
  }
  try {
    const next = fn(state);
    if (next !== state) sound[cue]?.();
    setState(next);
  } catch (e) {
    if (e instanceof GameError) toast(e.message);
    else throw e;
  }
}

// ---------------------------------------------------------------- betting table

function buildBoard(force = false) {
  const o = mqMobile.matches ? 'vertical' : 'horizontal';
  if (!force && o === orientation) return;
  orientation = o;
  endShow();
  const board = $('board');
  board.className = `board ${o}`;
  board.parentElement.classList.toggle('scroll-x', o === 'horizontal');
  const { w, h } = boardSize(o);
  board.replaceChildren();
  itemByBet = new Map();
  const pct = (v, total) => `${(v / total) * 100}%`;

  for (const item of buildLayout(o)) {
    const bet = getBet(item.betId);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `bet bet-${item.kind}`;
    btn.dataset.bet = item.betId;
    btn.setAttribute('aria-label', `${bet.label}, pays ${bet.payout} to 1`);
    Object.assign(btn.style, {
      left: pct(item.rect.x, w), top: pct(item.rect.y, h), width: pct(item.rect.w, w), height: pct(item.rect.h, h),
    });
    if (item.kind === 'cell' || item.kind === 'zero') {
      btn.classList.add(`c-${colorOf(item.n)}`);
      btn.dataset.n = String(item.n);
      const s = document.createElement('span');
      s.textContent = String(item.n);
      btn.appendChild(s);
    } else if (item.kind === 'outside') {
      if (item.diamond) {
        const d = document.createElement('span');
        d.className = `diamond d-${item.diamond}`;
        d.setAttribute('aria-hidden', 'true');
        btn.appendChild(d);
      } else {
        const s = document.createElement('span');
        s.textContent = item.label;
        btn.appendChild(s);
      }
    }
    btn.addEventListener('click', () => tryAction((st) => placeChip(st, item.betId, selectedChip)));
    btn.addEventListener('pointerenter', () => previewBet(item));
    btn.addEventListener('focus', () => previewBet(item));
    btn.addEventListener('pointerleave', clearPreview);
    btn.addEventListener('blur', clearPreview);
    board.appendChild(btn);
    itemByBet.set(item.betId, item);
  }
  const chips = document.createElement('div');
  chips.className = 'chips-layer';
  chips.id = 'chips-layer';
  chips.setAttribute('aria-hidden', 'true');
  board.appendChild(chips);
  buildTrackView();
  render();
}

const board = () => $('board');

function highlightNumbers(nums) {
  const set = new Set(nums);
  for (const el of document.querySelectorAll('.bet-cell, .bet-zero, .track-cell')) {
    el.classList.toggle('hl', set.has(Number(el.dataset.n)));
  }
}

function previewBet(item) {
  const bet = getBet(item.betId);
  highlightNumbers(bet.numbers);
  const tip = $('tooltip');
  tip.replaceChildren();
  const title = document.createElement('strong');
  title.textContent = `${bet.label} `;
  const pays = document.createElement('span');
  pays.className = 'gold';
  pays.textContent = `pays ${bet.payout}:1`;
  title.appendChild(pays);
  const sub = document.createElement('span');
  sub.className = 'muted small';
  sub.textContent = accepting() ? `Click to add a ${euro(selectedChip)} chip` : 'No more bets';
  tip.append(title, sub);
  placeTooltip(tip, board().querySelector(`.bet[data-bet="${CSS.escape(item.betId)}"]`));
}

function clearPreview() {
  for (const el of document.querySelectorAll('.hl')) el.classList.remove('hl');
  $('tooltip').hidden = true;
  setTrackInfo(null);
}

// ---------------------------------------------------------------- racetrack

function buildTrackView() {
  const o = orientation;
  const track = $('track');
  track.className = `track ${o}`;
  const { w, h } = trackSize(o);
  const pct = (v, total) => `${(v / total) * 100}%`;
  const { cells, inner, sectors } = buildTrack(o);
  const nodes = [];
  for (const s of sectors) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `track-sector sector-${s.key}`;
    b.dataset.call = s.key;
    const bet = expandAnnounced(s.key);
    b.setAttribute('aria-label', `${bet.label}: ${bet.units} chips on ${bet.numbers.length} numbers`);
    Object.assign(b.style, {
      left: pct(inner.x, w), top: pct(inner.y, h), width: pct(inner.w, w), height: pct(inner.h, h), clipPath: s.clip,
    });
    b.style.webkitClipPath = s.clip;
    nodes.push(b);
  }
  for (const s of sectors) {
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
    Object.assign(b.style, { left: pct(c.rect.x, w), top: pct(c.rect.y, h), width: pct(c.rect.w, w), height: pct(c.rect.h, h) });
    nodes.push(b);
  }
  track.replaceChildren(...nodes);
  for (const b of track.querySelectorAll('.track-cell')) {
    const n = Number(b.dataset.n);
    b.setAttribute('aria-label', `${n} and ${nbCount} neighbours each side`);
    b.addEventListener('click', () => tryAction((st) => placeAnnounced(st, 'neighbours', selectedChip, { number: n, count: nbCount })));
    b.addEventListener('pointerenter', () => previewCall('neighbours', { number: n, count: nbCount }));
    b.addEventListener('focus', () => previewCall('neighbours', { number: n, count: nbCount }));
    b.addEventListener('pointerleave', clearPreview);
    b.addEventListener('blur', clearPreview);
  }
  for (const b of document.querySelectorAll('[data-call]')) {
    if (b.dataset.bound) continue;
    b.dataset.bound = '1';
    b.addEventListener('click', () => tryAction((st) => placeAnnounced(st, b.dataset.call, selectedChip)));
    b.addEventListener('pointerenter', () => previewCall(b.dataset.call));
    b.addEventListener('focus', () => previewCall(b.dataset.call));
    b.addEventListener('pointerleave', clearPreview);
    b.addEventListener('blur', clearPreview);
  }
  setTrackInfo(null);
}

function describeChips(bet) {
  return bet.chips.map((c) => {
    const b = getBet(c.betId);
    const name = b.type === 'straight' ? String(b.numbers[0]) : b.numbers.join('/');
    return c.units > 1 ? `${name} ×${c.units}` : name;
  }).join(' · ');
}

function previewCall(key, opts) {
  const bet = expandAnnounced(key, opts);
  highlightNumbers(bet.numbers);
  setTrackInfo(bet);
}

function setTrackInfo(bet) {
  const main = $('track-info-main');
  const sub = $('track-info-sub');
  if (!bet) {
    main.textContent = '';
    sub.textContent = 'Tap a number to bet it with its neighbours, or a sector for the whole call bet.';
    $('track-info').classList.remove('active');
    return;
  }
  const total = bet.units * selectedChip;
  main.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = bet.label;
  const rest = document.createElement('span');
  rest.className = 'muted';
  rest.textContent = ` · ${bet.numbers.length} numbers · ${bet.units} chips × ${euro(selectedChip)} = `;
  const cost = document.createElement('strong');
  cost.className = total > (state?.balance ?? 0) ? 'neg' : 'gold';
  cost.textContent = euro(total);
  main.append(strong, rest, cost);
  sub.textContent = describeChips(bet);
  $('track-info').classList.add('active');
}

function setNeighbourCount(n) {
  nbCount = Math.min(NEIGHBOUR_RANGE.max, Math.max(NEIGHBOUR_RANGE.min, n));
  $('nb-count').textContent = String(nbCount);
  $('nb-minus').disabled = nbCount === NEIGHBOUR_RANGE.min;
  $('nb-plus').disabled = nbCount === NEIGHBOUR_RANGE.max;
  for (const b of document.querySelectorAll('.track-cell')) b.setAttribute('aria-label', `${b.dataset.n} and ${nbCount} neighbours each side`);
}

// ---------------------------------------------------------------- render

function chipTone(amount) {
  const v = [...CHIP_VALUES].reverse().find((c) => c <= amount) ?? 1;
  return CHIP_TONES[v];
}

function render() {
  if (!state || $('game-screen').hidden) return;
  const phase = dealer?.phase.name ?? 'idle';
  const open = accepting();
  const total = tableTotal(state);
  const isResult = phase === 'result';
  const result = isResult ? state.lastResult : null;
  const settings = settingsOf(state);
  const manual = settings.mode === 'manual';
  document.body.classList.toggle('mode-manual', manual);
  document.body.classList.toggle('show-track', mobileTab === 'track');

  // Header: once a round is settled, the balance moves when the dealer pays, not before.
  // (The game settles a moment before the result is announced, so this follows the state.)
  const r0 = state.lastResult;
  const presenting = state.round.status === 'settled' && r0?.roundId === state.round.id && r0.lines.length > 0 && paidRound !== state.round.id;
  document.body.classList.toggle('dealing', presenting);
  const heldBalance = show ? show.balance : state.balance - (r0 ? r0.totalWinnings + (r0.rode ? 0 : r0.winningStake) : 0);
  const shownBalance = presenting ? heldBalance : state.balance;
  setMoney($('balance'), shownBalance);
  (tray ??= createTray($('tray'))).set(shownBalance);
  const delta = $('balance-delta');
  if (result && result.lines.length && result.net !== 0 && !presenting) {
    delta.textContent = signedEuro(result.net);
    delta.className = `delta ${result.net > 0 ? 'pos' : 'neg'}`;
  } else {
    delta.textContent = '';
  }
  setMoney($('table-total'), presenting ? (show ? show.onTable : r0.totalStake) : total, { animate: false });
  $('round-label').textContent = `Round ${state.round.id}`;
  $('new-game-btn').disabled = !open;

  // Settings
  const canSwitch = !locked && phase === 'betting';
  for (const b of $('mode-group').children) {
    const on = b.dataset.mode === settings.mode;
    b.setAttribute('aria-checked', String(on));
    b.disabled = !canSwitch && !on;
  }
  $('mode-help').textContent = manual ? 'You press Spin. Same wheel, same odds.' : 'The dealer spins on a schedule.';
  $('ride-switch').checked = settings.ride;
  $('ride-switch').disabled = phase === 'closed' || phase === 'result' || locked;

  // Dealer status / spin button
  const status = {
    betting: manual ? ['Place your bets', 'Press Spin when you are ready', '#4CC384'] : ['Place your bets', 'The dealer closes betting at random', '#4CC384'],
    lastbets: ['Ball in play', 'Last bets — closing any moment', '#E8B84A'],
    closed: ['No more bets', 'Table locked, ball dropping', '#F19A9A'],
    result: result ? [`${result.outcome} ${cap(colorOf(result.outcome))}`, 'Marker lifts, then bets open', '#A9B3AD'] : ['', '', '#A9B3AD'],
    idle: ['', '', '#A9B3AD'],
  }[phase];
  $('dealer-title').textContent = status[0];
  $('dealer-sub').textContent = dealer?.paused ? 'Paused while this tab is hidden' : status[1];
  $('dealer-dot').style.background = status[2];
  $('dealer-box').style.borderColor = status[2];
  $('dealer-box').hidden = manual && phase === 'betting';
  $('spin-btn').hidden = !(manual && phase === 'betting');
  $('spin-btn').disabled = !open;
  $('status-text').textContent = result ? `${result.outcome} · ${cap(colorOf(result.outcome))}` : status[0];
  $('status-dot').style.background = result ? COLOR_HEX[colorOf(result.outcome)] : status[2];

  // History
  $('history').replaceChildren(...state.history.slice(0, 12).map((n, i) => {
    const li = document.createElement('li');
    li.textContent = String(n);
    li.className = `hist c-${colorOf(n)}${i === 0 ? ' latest' : ''}`;
    li.setAttribute('aria-label', `${n} ${colorOf(n)}`);
    return li;
  }));

  // Chip rack
  const rack = $('rack');
  if (rack.childElementCount !== CHIP_VALUES.length) {
    rack.replaceChildren(...CHIP_VALUES.map((v) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `rack-chip ${CHIP_TONES[v]}`;
      b.dataset.value = String(v);
      b.textContent = euro(v);
      b.setAttribute('aria-label', `${euro(v)} chip`);
      b.addEventListener('click', () => {
        selectedChip = v;
        sound.click();
        setTrackInfo(null);
        render();
      });
      return b;
    }));
  }
  if (selectedChip > state.balance && state.balance >= 1) {
    selectedChip = [...CHIP_VALUES].reverse().find((v) => v <= state.balance);
  }
  for (const b of rack.children) {
    const v = Number(b.dataset.value);
    const on = v === selectedChip;
    b.disabled = !open || v > state.balance;
    b.setAttribute('aria-pressed', String(on));
    b.title = v > state.balance ? 'More than your balance' : '';
    // How many of the selected chip the player can still place.
    const count = Math.floor(shownBalance / v);
    if (on) b.dataset.count = String(count);
    else delete b.dataset.count;
    b.setAttribute('aria-label', on ? `${euro(v)} chip, selected: you can place ${count}` : `${euro(v)} chip`);
  }

  // Actions
  $('undo-btn').disabled = !open || state.chipLog.length === 0;
  $('clear-btn').disabled = !open || total === 0;
  const cost = repeatCost(state);
  $('repeat-label').textContent = cost > 0 ? `Repeat ${euro(cost)}` : 'Repeat';
  $('repeat-btn').disabled = !open || !state.lastRoundLayout || cost === 0 || cost > state.balance;
  $('repeat-btn').title = cost > state.balance ? `Needs ${euro(cost)}` : '';

  // Board decorations
  const board = $('board');
  board.classList.toggle('locked', !open);
  $('track').classList.toggle('locked', !open);
  const winN = result ? result.outcome : null;
  for (const el of board.querySelectorAll('.bet')) {
    const n = el.dataset.n === undefined ? null : Number(el.dataset.n);
    let win = false;
    if (winN !== null) {
      if (n !== null) win = n === winN;
      else if (el.classList.contains('bet-outside')) win = getBet(el.dataset.bet).numbers.includes(winN);
    }
    el.classList.toggle('win', win);
    el.classList.toggle('dim', winN !== null && n !== null && !win);
    el.setAttribute('aria-disabled', String(!open));
  }
  for (const el of document.querySelectorAll('.track-cell')) {
    el.classList.toggle('win', winN !== null && Number(el.dataset.n) === winN);
    el.setAttribute('aria-disabled', String(!open));
  }
  // Dolly (marker) on the winning number during the result.
  board.querySelector('.dolly')?.remove();
  if (winN !== null && itemByBet.has(`straight:${winN}`)) {
    const it = itemByBet.get(`straight:${winN}`);
    const { w, h } = boardSize(orientation);
    const d = document.createElement('span');
    d.className = 'dolly';
    d.setAttribute('aria-hidden', 'true');
    d.style.left = `${((it.rect.x + it.rect.w * 0.82) / w) * 100}%`;
    d.style.top = `${((it.rect.y + it.rect.h * 0.2) / h) * 100}%`;
    board.appendChild(d);
  }
  // Chips on the layout (the dealer's sequence owns them at the end of a round)
  const layer = $('chips-layer');
  if (layer && !presenting) {
    layer.replaceChildren(...Object.entries(state.layout).map(([id, amt]) => chipEl(id, amt, `${isResult ? 'winner' : ''}${prevLayout[id] !== amt ? ' pop' : ''}`)));
    prevLayout = { ...state.layout };
  }
  document.body.dataset.outcome = result && result.lines.length ? (result.net > 0 ? 'win' : result.net < 0 ? 'lose' : 'even') : '';

  renderSlip(phase, result);

  $('hint').textContent = {
    betting: manual ? 'Pick a chip, tap the table, then press Spin.' : 'Pick a chip and tap the table. The dealer closes betting without warning.',
    lastbets: 'The ball is rolling. Last bets.',
    closed: 'Bets are locked until the ball settles.',
    result: !result || result.lines.length === 0
      ? 'Betting reopens in a moment.'
      : result.rode && result.winningStake > 0
        ? `Winning bets (${euro(result.winningStake)}) stay on the table for the next spin.`
        : result.totalWinnings > 0 ? 'Winnings and stakes are back in your balance.' : 'Betting reopens in a moment.',
    idle: '',
  }[phase];
}

function chipLabel(amt) {
  return amt >= 1000 ? `${Math.round(amt / 100) / 10}k` : String(amt);
}

/** One stack of chips on a bet. `extra` adds classes; a payout sits beside its stake. */
function chipEl(betId, amt, extra = '', { payout = false } = {}) {
  const at = chipAnchor(itemByBet.get(betId));
  const { w, h } = boardSize(orientation);
  const c = document.createElement('span');
  c.className = `chip ${chipTone(amt)} ${extra}`.trim();
  if (payout) c.dataset.payout = betId;
  else c.dataset.bet = betId;
  c.dataset.h = amt >= 25 ? '3' : amt >= 10 ? '2' : '1';
  c.textContent = chipLabel(amt);
  // A payout is set down beside its stake, on the dealer's side (left of it on the wide
  // table, above it on the phone table), so both stay readable.
  const [px, py] = !payout ? [0, 0] : orientation === 'vertical' ? [5, -23] : [-31, -5];
  c.style.left = px ? `calc(${(at.x / w) * 100}% + ${px}px)` : `${(at.x / w) * 100}%`;
  c.style.top = py ? `calc(${(at.y / h) * 100}% + ${py}px)` : `${(at.y / h) * 100}%`;
  return c;
}

/** Stops the dealer's sequence; the table then shows the settled round as it is. */
function endShow() {
  if (!show) return;
  show.run.cancel();
  paidRound = show.roundId;
  show = null;
  clearOverlay();
}

/**
 * The end of a round, as at a real table: every chip stays where it was while the number is
 * announced; the dealer sweeps the losing chips, sets each payout beside its winning stake,
 * then pushes the money to the player (winning stakes stay if they ride). The balance and
 * "on table" move at those moments. The game itself was settled before this starts.
 */
function startShow() {
  endShow();
  const r = state.lastResult;
  if (!r || r.roundId !== state.round.id || !r.lines.length) return;
  const credit = r.totalWinnings + (r.rode ? 0 : r.winningStake);
  show = { roundId: r.roundId, run: createRun(), balance: state.balance - credit, onTable: r.totalStake };
  const layer = $('chips-layer');
  const stakes = new Map(r.lines.map((l) => [l.betId, chipEl(l.betId, l.stake, l.won ? 'winner' : '')]));
  layer.replaceChildren(...stakes.values());
  playShow(show, r, stakes);
}

async function playShow(sh, r, stakes) {
  const { run } = sh;
  const layer = $('chips-layer');
  // Distance of a chip from the wheel, where the dealer's float is.
  const w = bank.element.getBoundingClientRect();
  const far = (betId) => {
    const c = stakes.get(betId).getBoundingClientRect();
    return Math.hypot(c.left - (w.left + w.width / 2), c.top - (w.top + w.height / 2));
  };
  await run.wait(SHOW.HOLD);

  // 1. The losing chips go into the dealer's float by the wheel, farthest first, sorted by colour.
  const losers = r.lines.filter((l) => !l.won).sort((a, b) => far(b.betId) - far(a.betId));
  if (losers.length) {
    const step = stagger(losers.length, 60, SHOW.SWEEP_SPREAD);
    losers.forEach((l, i) => {
      const tone = chipTone(l.stake);
      const [color, edge] = TONE_COLORS[tone];
      flyTo(stakes.get(l.betId), bank.target(tone, color, edge), { duration: SHOW.SWEEP, delay: i * step, land: true });
      run.at(i * step + SHOW.SWEEP * 0.3, () => sound.lift());
      run.at(i * step + SHOW.SWEEP, () => { bank.add(tone, chipsFor(l.stake)); sound.chip(); });
    });
    sound.sweep();
    await run.wait(SHOW.SWEEP + step * (losers.length - 1));
    for (const l of losers) stakes.get(l.betId).remove();
    sh.onTable -= r.lostStake;
    if (!r.lines.some((l) => l.won)) {
      // Nothing to pay: the round is over for this player.
      paidRound = r.roundId;
      sound.lose();
    }
    render();
  }
  const winners = r.lines.filter((l) => l.won);
  if (!winners.length) return;

  // 2. Each winning bet is paid: a stack of the winnings is set down beside its stake.
  bringIntoView(stakes.get(winners[0].betId));
  await run.wait(losers.length ? SHOW.GAP : 0);
  const step = stagger(winners.length, SHOW.PAY_STEP, SHOW.PAY_SPREAD_MAX);
  const pays = winners.map((l, i) => {
    const c = chipEl(l.betId, l.winnings, 'payout', { payout: true });
    layer.appendChild(c);
    // The dealer takes the payout from the float and sets it beside the winning stake.
    run.at(i * step, () => flyFrom(bank.take(chipsFor(l.winnings)), c));
    c.style.visibility = 'hidden'; // until the dealer brings it
    run.at(i * step + SHOW.PAY * 0.85, () => sound.chip());
    return c;
  });
  sh.onTable += r.totalWinnings;
  render();
  await run.wait(SHOW.PAY + step * (winners.length - 1) + SHOW.ADMIRE);

  // 3. The money goes to the player; riding stakes stay for the next spin.
  const going = [...pays, ...(r.rode ? [] : winners.map((l) => stakes.get(l.betId)))];
  const rail = $('tray-rail');
  const target = rail?.getClientRects().length ? rail : $('balance'); // winnings land on the chip tray
  const step2 = stagger(going.length, SHOW.COLLECT_STEP, SHOW.COLLECT_SPREAD_MAX);
  going.forEach((c, i) => flyTo(c, target, { delay: i * step2 }));
  sound.sweep();
  await run.wait(SHOW.COLLECT * 0.92);
  paidRound = r.roundId; // from here the table shows the settled state: riding stakes only
  if (r.net > 0) sound.win(r.net >= r.totalStake * 5);
  else sound.land();
  render();
}

function renderSlip(phase, result) {
  const lines = $('slip-lines');
  const bankrupt = isBankrupt(state);
  $('bankrupt').hidden = !bankrupt || phase === 'result';
  document.body.classList.toggle('is-bankrupt', bankrupt && phase !== 'result');
  $('slip-lock').hidden = phase !== 'closed';
  $('result-head').hidden = !result;
  document.body.classList.toggle('show-result', Boolean(result));
  if (result) {
    $('slip-title').textContent = 'Round result';
    const n = result.outcome;
    const badge = $('result-badge');
    badge.textContent = String(n);
    badge.style.background = COLOR_HEX[colorOf(n)];
    const d = describeNumber(n);
    $('result-props').textContent = n === 0
      ? 'Zero · all outside bets lose'
      : `${cap(d.color)} · ${cap(d.parity)} · ${d.half === 'low' ? '1–18' : '19–36'} · ${ordinal(d.dozen)} dozen · Column ${d.column}`;
    const net = $('result-net');
    if (result.lines.length) {
      net.textContent = result.net > 0 ? `You won ${euro(result.net)}` : result.net < 0 ? `You lost ${euro(-result.net)}` : 'You broke even';
      net.className = `result-net ${result.net > 0 ? 'pos' : result.net < 0 ? 'neg' : ''}`;
    } else {
      net.textContent = 'No bets this round';
      net.className = 'result-net';
    }
    $('result-neighbours').textContent = `Wheel neighbours: ${neighbours(n, 2).join(' · ')}`;
    lines.replaceChildren(...result.lines.map((l) => slipLine(l.label, euro(l.stake), l.won ? `+${euro(l.winnings)}` : `−${euro(l.stake)}`, l.won ? 'pos' : 'neg')));
    $('slip-empty').hidden = true;
    let foot = '';
    if (result.lines.length) {
      if (result.totalWinnings === 0) foot = 'All bets lost';
      else if (result.rode) foot = `${euro(result.totalWinnings)} paid · ${euro(result.winningStake)} stays on the table`;
      else foot = `${euro(result.totalWinnings + result.winningStake)} paid (winnings + stakes)`;
    }
    $('slip-foot-left').textContent = foot;
    $('slip-foot-right').textContent = result.lines.length ? `Net ${signedEuro(result.net)}` : '';
  } else {
    $('slip-title').textContent = 'Your bets';
    const entries = Object.entries(state.layout);
    lines.replaceChildren(...entries.map(([id, amt]) => {
      const bet = getBet(id);
      return slipLine(bet.label, euro(amt), `${bet.payout}:1`, 'muted');
    }));
    $('slip-empty').hidden = entries.length > 0 || bankrupt;
    $('slip-foot-left').textContent = entries.length ? 'Total on table' : '';
    $('slip-foot-right').textContent = entries.length ? euro(tableTotal(state)) : '';
  }
}

function slipLine(label, stake, right, tone) {
  const li = document.createElement('li');
  const a = document.createElement('span');
  a.textContent = label;
  const b = document.createElement('span');
  b.className = 'num';
  b.textContent = stake;
  const c = document.createElement('span');
  c.className = `num ${tone}`;
  c.textContent = right;
  li.append(a, b, c);
  return li;
}

function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

const announce = (msg) => toast(msg, 1800);

// ---------------------------------------------------------------- controls

function initControls() {
  $('undo-btn').addEventListener('click', () => tryAction(undo, 'lift'));
  $('clear-btn').addEventListener('click', () => tryAction(clearBets, 'sweep'));
  $('repeat-btn').addEventListener('click', () => tryAction(repeatBets, 'sweep'));
  bindSoundButton($('sound-btn'));
  $('spin-btn').addEventListener('click', () => {
    if (!dealer?.spin()) toast('Spin is available while betting is open in Manual spin mode.');
  });
  for (const b of $('mode-group').children) {
    b.addEventListener('click', () => {
      const mode = b.dataset.mode;
      if (!state || locked || settingsOf(state).mode === mode) return;
      if (!dealer?.setMode(mode)) {
        toast('You can switch modes while betting is open, before the ball is launched.');
        return;
      }
      setState(setSetting(state, 'mode', mode));
    });
  }
  $('ride-switch').addEventListener('change', (e) => {
    if (!state || locked) return;
    setState(setSetting(state, 'ride', e.target.checked));
  });
  $('nb-minus').addEventListener('click', () => setNeighbourCount(nbCount - 1));
  $('nb-plus').addEventListener('click', () => setNeighbourCount(nbCount + 1));
  for (const [id, tab] of [['tab-table', 'table'], ['tab-track', 'track']]) {
    $(id).addEventListener('click', () => {
      mobileTab = tab;
      $('tab-table').setAttribute('aria-selected', String(tab === 'table'));
      $('tab-track').setAttribute('aria-selected', String(tab === 'track'));
      render();
    });
  }
  const openConfirm = () => {
    if (!accepting()) {
      toast('You can start a new game while betting is open.');
      return;
    }
    $('confirm-dialog').showModal();
  };
  $('new-game-btn').addEventListener('click', openConfirm);
  $('bankrupt-new').addEventListener('click', openConfirm);
  $('confirm-dialog').addEventListener('close', () => {
    if ($('confirm-dialog').returnValue !== 'confirm') return;
    if (!ownsTable(TAB_ID)) {
      lockOut();
      return;
    }
    dealer?.stop();
    dealer = null;
    clearSavedGame();
    startGame(newGame());
  });
  watchTable(TAB_ID, () => {
    if (state && !locked) lockOut();
  });
  $('tab-lock-btn').addEventListener('click', () => {
    const saved = loadGame();
    if (saved) startGame(saved);
    else showStart();
  });
  mqMobile.addEventListener('change', () => buildBoard());
  document.addEventListener('visibilitychange', () => {
    if (!dealer) return;
    if (document.hidden) dealer.pause();
    else dealer.resume();
    render();
  });
  setNeighbourCount(nbCount);
}

initStartScreen();
initControls();
showStart();

// Read-only hooks for automated tests; the game never reads them.
globalThis.__roulette = {
  get state() { return state; },
  get phase() { return dealer?.phase; },
  get wheel() { return wheel; },
  get locked() { return locked; },
  TIMING,
};
