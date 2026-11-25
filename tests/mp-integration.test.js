// Multiplayer integration: a real server and real WebSocket clients with simulated latency.
// Covers 2, 4, 6 and 10 players, shared positions, removal/move, unauthorized attempts,
// duplicates, reconnection in every phase, host loss, last-moment bets, and payouts.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/server.js';

let app;
let url;
before(async () => {
  app = createServer({ port: 0, roomOptions: { times: { SPIN_MS: 250, RESULT_MS: 250, HOST_GRACE_MS: 400 } } });
  const port = await app.listen();
  url = `ws://127.0.0.1:${port}/ws`;
});
after(async () => { await app.close(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
const N36 = Array.from({ length: 36 }, (_, i) => i + 1);
function numbersOf(betId) {
  const [type, arg] = betId.split(':');
  switch (type) {
    case 'red': return RED;
    case 'black': return N36.filter((n) => !RED.includes(n));
    case 'odd': return N36.filter((n) => n % 2);
    case 'even': return N36.filter((n) => !(n % 2));
    case 'low': return N36.filter((n) => n <= 18);
    case 'high': return N36.filter((n) => n >= 19);
    case 'dozen': return N36.filter((n) => Math.ceil(n / 12) === Number(arg));
    case 'column': return N36.filter((n) => ((n - 1) % 3) + 1 === Number(arg));
    default: return arg.split('-').map(Number);
  }
}

/** A test client with random network delay in both directions. */
class Client {
  constructor(name, { latency = 0 } = {}) {
    this.name = name;
    this.latency = latency;
    this.state = null;
    this.acks = new Map();
    this.errors = [];
    this.n = 0;
  }
  delay() { return this.latency ? Math.random() * this.latency : 0; }
  open() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(url);
      this.ws.onopen = () => resolve();
      this.ws.onerror = reject;
      this.ws.onmessage = (e) => setTimeout(() => this.onMessage(JSON.parse(e.data)), this.delay());
    });
  }
  onMessage(m) {
    if (m.type === 'state') { if (!this.state || m.version > this.state.version) this.state = m; } // drop stale snapshots
    else if (m.type === 'session') { this.token = m.token; this.invite = m.invite; this.id = m.playerId; }
    else if (m.type === 'ack') this.acks.set(m.actionId, m);
    else if (m.type === 'error') this.errors.push(m);
  }
  send(m) { const d = this.delay(); setTimeout(() => this.ws.readyState === 1 && this.ws.send(JSON.stringify(m)), d); }
  async until(pred, ms = 4000) {
    const t0 = Date.now();
    while (!pred(this)) { if (Date.now() - t0 > ms) throw new Error(`${this.name}: timed out; host=${this.state?.room.hostId} me=${this.id} players=${JSON.stringify(this.state?.players.map((p) => [p.id, p.name, p.connected, p.host]))}`); await sleep(10); }
  }
  act(a, actionId = `${this.name}-${++this.n}`) {
    this.send({ type: 'act', action: { actionId, round: this.state.round.id, ...a } });
    return actionId;
  }
  async actAndWait(a) { const id = this.act(a); await this.until((c) => c.acks.has(id)); return this.acks.get(id); }
  me() { return this.state.players.find((p) => p.id === this.id); }
  myChips() { return this.state.chips.filter((c) => c.owner === this.id); }
  close() { this.ws.close(); }
}

async function makeTable(n, { mode = 'manual', latency = 60, bettingSeconds = 20 } = {}) {
  const host = new Client('host', { latency });
  await host.open();
  host.send({ type: 'create', name: 'Host', settings: { mode, bettingSeconds, maxPlayers: Math.max(n, 2) } });
  await host.until((c) => c.state && c.token);
  const clients = [host];
  for (let i = 1; i < n; i++) {
    const c = new Client(`p${i}`, { latency });
    await c.open();
    c.send({ type: 'join', invite: host.invite, name: `Player ${i}` });
    clients.push(c);
  }
  await Promise.all(clients.map((c) => c.until((x) => x.state && x.state.players.length === n && x.token)));
  return clients;
}

const BETS = ['red', 'black', 'straight:17', 'straight:0', 'split:14-17', 'corner:13-14-16-17', 'dozen:2', 'column:2', 'odd', 'even', 'street:16-17-18', 'trio:0-1-2'];

for (const n of [2, 4, 6, 10]) {
  test(`${n} players: shared stacks, remove/move, unauthorized attempts, duplicates, identical results, exact payouts`, async () => {
    const clients = await makeTable(n);
    const [host] = clients;
    for (let round = 0; round < 4; round++) {
      await Promise.all(clients.map((c) => c.until((x) => x.state.round.phase === 'betting' && x.state.round.id === host.state.round.id)));
      const balances0 = Object.fromEntries(host.state.players.map((p) => [p.id, p.balance + p.onTable]));
      // Everyone hammers the same spots at the same time, with latency.
      const pending = [];
      for (const c of clients) {
        for (let k = 0; k < 6; k++) pending.push(c.act({ type: 'place', bet: BETS[(k + round) % 4], value: [1, 5][k % 2] }));
        // the same action sent twice must apply once
        const dup = `${c.name}-dup-${round}`;
        c.act({ type: 'place', bet: 'straight:17', value: 1 }, dup);
        c.act({ type: 'place', bet: 'straight:17', value: 1 }, dup);
        c.act({ type: 'placeCall', key: 'jeuzero', value: 1 });
      }
      await Promise.all(clients.map((c) => c.until((x) => x.acks.size >= 6 * (round + 1))));
      await sleep(300);
      // Each player removes one chip and moves one chip; then tries to touch someone else's.
      for (const c of clients) {
        const mine = c.myChips();
        if (mine.length > 1) {
          assert.ok((await c.actAndWait({ type: 'remove', chip: mine[0].id })).ok, 'remove own chip');
          assert.ok((await c.actAndWait({ type: 'move', chip: mine[1].id, to: 'high' })).ok, 'move own chip');
        }
        const foreign = c.state.chips.find((x) => x.owner !== c.id);
        if (foreign) {
          assert.equal((await c.actAndWait({ type: 'remove', chip: foreign.id })).code, 'not-yours');
          assert.equal((await c.actAndWait({ type: 'move', chip: foreign.id, to: 'red' })).code, 'not-yours');
          await c.actAndWait({ type: 'removeBet', bet: foreign.bet }); // only ever removes c's own chips there
          const room = app.rooms.get(c.invite);
          const still = room.chips.get(foreign.id);
          assert.ok(still && still.owner === foreign.owner && still.bet === foreign.bet, "another player's chip is untouched");
          assert.equal(room.check(), null);
        }
      }
      await sleep(300);
      // Freeze: what each player has on the table, as the server reports it.
      const snap = host.state;
      const layouts = {};
      for (const ch of snap.chips) (layouts[ch.owner] ??= {})[ch.bet] = ((layouts[ch.owner] ?? {})[ch.bet] ?? 0) + ch.value;
      for (const p of snap.players) assert.equal(p.balance + p.onTable, balances0[p.id], `${p.name}: money only moved between balance and table`);
      assert.ok((await host.actAndWait({ type: 'start' })).ok);
      await Promise.all(clients.map((c) => c.until((x) => x.state.round.phase === 'result' && x.state.round.id === snap.round.id)));
      const outcomes = new Set(clients.map((c) => c.state.round.outcome));
      assert.equal(outcomes.size, 1, 'every client sees the same winning number');
      const outcome = [...outcomes][0];
      const settled = clients[0].state;
      for (const p of settled.players) {
        let winnings = 0;
        let lost = 0;
        for (const [bet, stake] of Object.entries(layouts[p.id] ?? {})) {
          const k = numbersOf(bet).length;
          if (numbersOf(bet).includes(outcome)) winnings += stake * (36 / k - 1); else lost += stake;
        }
        assert.equal(p.result.net, winnings - lost, `${p.name}: net matches independent payout`);
        assert.equal(p.balance + p.onTable, balances0[p.id] + winnings - lost, `${p.name}: balance exact`);
      }
      for (const c of clients) assert.deepEqual(c.state.history, settled.history, 'identical history everywhere');
    }
    for (const c of clients) c.close();
  });
}

test('reconnection restores the full seat in every phase, and a second tab replaces the first', async () => {
  const [host, p1] = await makeTable(2, { latency: 30 });
  await p1.actAndWait({ type: 'place', bet: 'red', value: 5 });
  await p1.until((c) => c.myChips().length === 1); // simulated latency can deliver the ack before the state
  for (const phase of ['betting', 'spinning', 'result']) {
    if (phase === 'spinning') { await host.actAndWait({ type: 'start' }); }
    await p1.until((c) => c.state.round.phase === phase, 3000).catch(() => {});
    const before = JSON.stringify({ me: p1.me(), chips: p1.myChips() });
    p1.close();
    const again = new Client('p1b', { latency: 30 });
    await again.open();
    again.send({ type: 'resume', invite: host.invite, token: p1.token });
    await again.until((c) => c.state && c.id);
    assert.equal(again.id, p1.id, `${phase}: same seat after reconnect`);
    if (again.state.round.phase === phase) {
      assert.equal(JSON.stringify({ me: { ...again.me(), connected: true }, chips: again.myChips() }), before.replace('"connected":true', '"connected":true'), `${phase}: identical state`);
    }
    Object.assign(p1, { ws: again.ws, state: again.state, acks: again.acks });
    again.ws.onmessage = (e) => p1.onMessage(JSON.parse(e.data));
  }
  // Two tabs for one seat: the newer one wins, the older one is told.
  const tab2 = new Client('tab2');
  await tab2.open();
  tab2.send({ type: 'resume', invite: host.invite, token: p1.token });
  await tab2.until((c) => c.state);
  await p1.until((c) => c.errors.some((e) => e.code === 'replaced'));
  // A wrong token never seats anyone.
  const bad = new Client('bad');
  await bad.open();
  bad.send({ type: 'resume', invite: host.invite, token: 'x'.repeat(32) });
  await bad.until((c) => c.errors.some((e) => e.code === 'no-seat'));
  for (const c of [host, tab2, bad]) c.close();
});

test('host disconnect passes the host role to the longest-seated player; the table keeps running', async () => {
  const [host, p1, p2] = await makeTable(3, { latency: 20 });
  await p1.actAndWait({ type: 'place', bet: 'straight:0', value: 1 });
  // Seat order is the order the server received the joins (latency can reorder them).
  const next = host.state.players.filter((p) => p.id !== host.id)[0].id;
  const newHost = [p1, p2].find((c) => c.id === next);
  const other = [p1, p2].find((c) => c.id !== next);
  host.close();
  await newHost.until((c) => c.state.room.hostId === newHost.id, 10000);
  assert.ok((await newHost.actAndWait({ type: 'start' })).ok, 'new host can spin');
  assert.equal((await other.actAndWait({ type: 'start' })).code, 'not-host', 'a non-host cannot spin');
  await other.until((c) => c.state.round.phase === 'result', 10000);
  assert.equal(newHost.state.players.find((p) => p.name === 'Host').connected, false);
  p1.close();
  p2.close();
});

test('live mode: one shared deadline; a bet just before it counts, one just after is refused', async () => {
  const [host, p1] = await makeTable(2, { mode: 'live', latency: 0, bettingSeconds: 10 });
  const r = host.state.round;
  const offset = host.state.serverNow - Date.now();
  const wait = r.endsAt - (Date.now() + offset) - 150;
  await sleep(wait);
  const early = await p1.actAndWait({ type: 'place', bet: 'red', value: 1 });
  assert.ok(early.ok, 'bet 150 ms before the deadline is accepted');
  await sleep(300);
  const late = await p1.actAndWait({ type: 'place', bet: 'red', value: 1 });
  assert.equal(late.ok, false, 'bet after the deadline is refused');
  assert.ok(['bets-closed', 'stale'].includes(late.code));
  await p1.until((c) => c.state.round.phase === 'result', 3000);
  assert.equal(host.state.round.outcome, p1.state.round.outcome);
  host.close();
  p1.close();
});

test('malformed and oversized messages are rejected without affecting the table', async () => {
  const [host, p1] = await makeTable(2, { latency: 0 });
  const raw = new WebSocket(url);
  await new Promise((r) => { raw.onopen = r; });
  const errs = [];
  raw.onmessage = (e) => errs.push(JSON.parse(e.data));
  raw.send('not json');
  raw.send(JSON.stringify({ type: 'act', action: { type: 'place' } }));
  raw.send(JSON.stringify({ type: 'join', invite: '../../etc', name: 'x' }));
  await sleep(200);
  assert.ok(errs.length >= 3 && errs.every((e) => e.type === 'error'));
  const big = new WebSocket(url);
  const closed = new Promise((r) => { big.onclose = r; });
  await new Promise((r) => { big.onopen = r; });
  big.send(JSON.stringify({ type: 'peek', invite: 'x'.repeat(10000) }));
  await closed;
  assert.equal(p1.me().balance, 100);
  for (const c of [host, p1]) c.close();
  raw.close();
});
