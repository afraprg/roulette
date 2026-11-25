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

const $ = (id) => document.getElementById(id);
const euro = (n) => `€${n.toLocaleString('en-US')}`;
const signedEuro = (n) => (n > 0 ? `+${euro(n)}` : n < 0 ? `−${euro(-n)}` : '€0');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : '');
const ordinal = (d) => ['1st', '2nd', '3rd'][d - 1];
const COLOR_HEX = { red: '#B3232B', black: '#17191B', green: '#11804A' };
const CHIP_TONES = { 1: 'chip-1', 5: 'chip-5', 10: 'chip-10', 25: 'chip-25', 50: 'chip-50' };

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
const wheelFocus = createWheelFocus();
let heroWheel = null;
let prevLayout = {};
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
  dealer?.stop();
  dealer = null;
  wheel?.rest(state?.history[0] ?? 0);
  $('tab-lock').hidden = false;
  $('tab-lock-btn').focus();
}

function onPhase(phase) {
  const previous = document.body.dataset.phase;
  document.body.dataset.phase = phase.name;
  wheelFocus(phase.name === 'closed' ? 'spinning' : phase.name);
  switch (phase.name) {
    case 'betting':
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
      const r = state.lastResult;
      if (r && r.lines.length) {
        if (r.net > 0) sound.win(r.net >= r.totalStake * 5);
        else if (r.net < 0) sound.lose();
      }
      announce(`${phase.outcome} ${colorOf(phase.outcome)}.${r && r.lines.length ? ` Net ${signedEuro(r.net)}.` : ''}`);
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
  const { w, h } = boardSize(orientation);
  const board = $('board');
  const felt = board.parentElement;
  const bx = board.offsetLeft + (item.anchor.x / w) * board.offsetWidth - felt.scrollLeft;
  const by = board.offsetTop + (item.anchor.y / h) * board.offsetHeight;
  tip.style.left = `${Math.min(Math.max(bx, 120), felt.clientWidth - 120)}px`;
  tip.style.top = `${by}px`;
  tip.hidden = false;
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

  // Header
  setMoney($('balance'), state.balance);
  const delta = $('balance-delta');
  if (result && result.lines.length && result.net !== 0) {
    delta.textContent = signedEuro(result.net);
    delta.className = `delta ${result.net > 0 ? 'pos' : 'neg'}`;
  } else {
    delta.textContent = '';
  }
  setMoney($('table-total'), total);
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
    b.disabled = !open || v > state.balance;
    b.setAttribute('aria-pressed', String(v === selectedChip));
    b.title = v > state.balance ? 'More than your balance' : '';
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
  // Chips on the layout
  const layer = $('chips-layer');
  if (layer) {
    const { w, h } = boardSize(orientation);
    layer.replaceChildren(...Object.entries(state.layout).map(([id, amt]) => {
      const it = itemByBet.get(id);
      const c = document.createElement('span');
      c.className = `chip ${chipTone(amt)}${isResult ? ' winner' : ''}${prevLayout[id] !== amt ? ' pop' : ''}`;
      c.dataset.bet = id;
      c.dataset.h = amt >= 25 ? '3' : amt >= 10 ? '2' : '1';
      c.textContent = amt >= 1000 ? `${Math.round(amt / 100) / 10}k` : String(amt);
      const at = chipAnchor(it);
      c.style.left = `${(at.x / w) * 100}%`;
      c.style.top = `${(at.y / h) * 100}%`;
      return c;
    }));
  }

  prevLayout = { ...state.layout };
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
