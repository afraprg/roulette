// Hostile network: every client talks to the server through a proxy that adds 150–350 ms of
// latency per direction and randomly cuts connections. Clients reconnect, resume their seat
// and re-send unacknowledged actions with the same action id. The table must stay consistent:
// one outcome per round, every action applied at most once, money conserved, and every client
// converging to the server's view.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createServer } from '../server/server.js';

let app;
let proxy;
let proxyPort;
let cuts = 0;
const sockets = new Set();

/** TCP proxy with per-direction ordered delay and random cuts. */
function startProxy(targetPort) {
  return new Promise((resolve) => {
    proxy = net.createServer((client) => {
      const upstream = net.connect(targetPort, '127.0.0.1');
      sockets.add(client);
      sockets.add(upstream);
      const pipe = (from, to) => {
        let last = 0;
        from.on('data', (buf) => {
          const at = Math.max(Date.now() + 150 + Math.random() * 200, last + 1); // ordered
          last = at;
          setTimeout(() => { if (!to.destroyed) to.write(buf); }, at - Date.now());
        });
      };
      pipe(client, upstream);
      pipe(upstream, client);
      const kill = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
      client.on('error', kill);
      upstream.on('error', kill);
      client.on('close', kill);
      upstream.on('close', kill);
      // Unstable mobile connection: some connections drop after a few seconds.
      if (Math.random() < 0.85) setTimeout(() => { cuts++; kill(); }, 800 + Math.random() * 2500);
    });
    proxy.listen(0, '127.0.0.1', () => resolve(proxy.address().port));
  });
}

before(async () => {
  app = createServer({ port: 0, roomOptions: { times: { SPIN_MS: 600, RESULT_MS: 600, HOST_GRACE_MS: 60_000 } } });
  const port = await app.listen();
  proxyPort = await startProxy(port);
});
after(async () => {
  for (const s of sockets) s.destroy();
  proxy.close();
  await app.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A client that survives drops: reconnects, resumes, re-sends pending actions (same ids). */
class Robust {
  constructor(name) {
    this.name = name;
    this.state = null;
    this.acks = new Map();
    this.pending = new Map(); // actionId -> action
    this.n = 0;
    this.reconnects = 0;
  }
  connect(hello) {
    this.hello = hello;
    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify(this.token ? { type: 'resume', invite: this.invite, token: this.token } : this.hello));
      for (const a of this.pending.values()) ws.send(JSON.stringify({ type: 'act', action: a }));
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'session') { this.token = m.token; this.invite = m.invite; this.id = m.playerId; }
      if (ws !== this.ws) return; // late messages on a socket we already replaced
      if (m.type === 'state' && (!this.state || m.version > this.state.version)) this.state = m;
      if (m.type === 'ack') { this.acks.set(m.actionId, m); this.pending.delete(m.actionId); }
    };
    // Like the real client: only the current socket's loss triggers a reconnect.
    ws.onclose = () => { if (this.stopped || ws !== this.ws) return; this.reconnects++; setTimeout(() => this.connect(this.hello), 100 + Math.random() * 300); };
    ws.onerror = () => {};
  }
  act(a) {
    const action = { actionId: `${this.name}-${++this.n}`, round: this.state.round.id, ...a };
    this.pending.set(action.actionId, action);
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: 'act', action }));
    return action.actionId;
  }
  async until(fn, ms = 30000, label = '') {
    const t0 = Date.now();
    while (!fn(this)) {
      if (Date.now() - t0 > ms) {
        const srv = app.socketOf(this.id);
        const room = [...app.rooms.values()][0];
        throw new Error(`[${label}] server: bound=${srv ? srv.readyState : 'none'} connected=${room?.players.get(this.id)?.connected} serverRound=${room?.round.id}/${room?.round.phase} | ${this.name} timed out: ws=${this.ws.readyState} pending=${this.pending.size} phase=${this.state?.round.phase} round=${this.state?.round.id} reconnects=${this.reconnects}`);
      }
      await sleep(20);
    }
  }
  stop() { this.stopped = true; this.ws.close(); }
}

test('6 players through 150–350 ms latency and random disconnects stay consistent for 5 rounds', { timeout: 240_000 }, async () => {
  const host = new Robust('host');
  host.connect({ type: 'create', key: 'create-key-0123456789', name: 'Host', settings: { mode: 'manual', maxPlayers: 6 } });
  await host.until((c) => c.state && c.invite);
  const all = [host];
  for (let i = 1; i < 6; i++) {
    const c = new Robust(`p${i}`);
    c.connect({ type: 'join', key: `join-key-${i}-0123456789`, invite: host.invite, name: `P${i}` });
    all.push(c);
  }
  await Promise.all(all.map((c) => c.until((x) => x.state && x.id && x.state.players.length === 6, 60000, 'seated')));
  assert.equal(app.rooms.size, 1, 'retried creates made no extra tables');
  assert.equal([...app.rooms.values()][0].players.size, 6, 'retried joins made no extra seats');
  const room = [...app.rooms.values()][0];
  const outcomes = [];
  for (let round = 0; round < 5; round++) {
    await Promise.all(all.map((c) => c.until((x) => x.state.round.phase === 'betting' && x.state.round.id === room.round.id, 30000, 'betting open')));
    const ok = new Map(all.map((c) => [c.id, []]));
    const ids = [];
    for (const c of all) for (let k = 0; k < 5; k++) ids.push([c, c.act({ type: 'place', bet: ['red', 'straight:17', 'dozen:2', 'split:0-1', 'odd'][k], value: 1 })]);
    // Wait until every action is acknowledged (possibly after several reconnects).
    await Promise.all(all.map((c) => c.until((x) => x.pending.size === 0, 60000, 'acks')));
    for (const [c, id] of ids) if (c.acks.get(id)?.ok) ok.get(c.id).push(id);
    // Applied at most once: chips placed this round on the server == acknowledged-ok actions.
    for (const c of all) {
      const placedThisRound = [...room.chips.values()].filter((x) => x.owner === c.id && ok.get(c.id).some(() => true)).length;
      assert.ok(placedThisRound >= ok.get(c.id).length, `${c.name}: every acknowledged chip exists`);
    }
    const counts = new Map();
    for (const x of room.chips.values()) counts.set(x.owner, (counts.get(x.owner) ?? 0) + 1);
    const riding = new Map(all.map((c) => [c.id, (c.ridingBefore ?? 0)]));
    for (const c of all) assert.equal(counts.get(c.id) ?? 0, riding.get(c.id) + ok.get(c.id).length, `${c.name}: no duplicate chips despite re-sent actions`);
    assert.equal(room.check(), null);
    // Host spins (re-sent until acknowledged).
    const sid = host.act({ type: 'start' });
    await host.until((x) => x.pending.size === 0, 60000, 'start ack');
    assert.ok(host.acks.get(sid)?.ok, `start acknowledged: ${JSON.stringify(host.acks.get(sid))}`);
    // A client reconnecting during the short spin/result may jump straight to the next round's
    // betting phase (correct catch-up), so wait on the shared history, not on seeing 'result'.
    await Promise.all(all.map((c) => c.until((x) => x.state.history.length === round + 1 && x.state.history[0] === room.history[0], 60000, 'result')));
    outcomes.push(room.history[0]);
    for (const c of all) {
      assert.equal(c.state.history[0], room.history[0], `${c.name}: same winning number`);
      c.ridingBefore = [...room.chips.values()].filter((x) => x.owner === c.id).length;
    }
    assert.equal(room.history.length, round + 1, 'exactly one outcome per round');
    assert.equal(room.check(), null, 'money conserved after settlement');
  }
  // Everyone converges to the server's balances.
  await sleep(1500);
  for (const c of all) {
    await c.until((x) => x.state.players.every((p) => p.balance === room.players.get(p.id).balance), 30000);
  }
  const totalReconnects = all.reduce((s, c) => s + c.reconnects, 0);
  console.log(`  ${cuts} connections cut, ${totalReconnects} reconnects, outcomes ${outcomes.join(', ')}`);
  assert.ok(totalReconnects > 0, 'the test really disconnected clients');
  for (const c of all) c.stop();
});
