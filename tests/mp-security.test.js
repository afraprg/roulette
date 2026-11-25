// Public-facing server security: origin checks, limits, session isolation, file access,
// snapshot coalescing and memory use.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket as WsClient } from 'ws';
import { createServer, SERVER_LIMITS } from '../server/server.js';
import { Room } from '../server/room.js';

let app;
let port;
before(async () => {
  app = createServer({ port: 0 });
  port = await app.listen();
});
after(async () => { await app.close(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function connect(opts = {}) {
  return new Promise((resolve) => {
    const ws = new WsClient(`ws://127.0.0.1:${port}/ws`, opts);
    const log = [];
    ws.raw = [];
    ws.on('message', (d) => { ws.raw.push(d.toString()); log.push(JSON.parse(d.toString())); });
    ws.log = log;
    ws.on('open', () => resolve(ws));
    ws.on('unexpected-response', (_req, res) => { ws.refused = res.statusCode; resolve(ws); });
    ws.on('error', () => resolve(ws));
  });
}
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await sleep(10); } };
const sendJ = (ws, m) => ws.send(JSON.stringify(m));
const latest = (ws, type) => [...ws.log].reverse().find((m) => m.type === type);

test('WebSocket upgrades from other websites are refused; same-origin pages are accepted', async () => {
  const evil = await connect({ origin: 'https://evil.example' });
  assert.equal(evil.refused, 403);
  const ok = await connect({ origin: `http://127.0.0.1:${port}` });
  assert.equal(ok.readyState, 1);
  ok.close();
  const tricky = await connect({ origin: `http://127.0.0.1:${port}.evil.example` });
  assert.equal(tricky.refused, 403);
});

test('connections per address are capped; X-Forwarded-For is trusted only from the local tunnel', async () => {
  const socks = [];
  for (let i = 0; i < SERVER_LIMITS.MAX_CONNECTIONS_PER_IP; i++) socks.push(await connect({ headers: { 'x-forwarded-for': '203.0.113.7' } }));
  assert.ok(socks.every((s) => s.readyState === 1));
  const over = await connect({ headers: { 'x-forwarded-for': '203.0.113.7' } });
  assert.equal(over.refused, 503, 'one address cannot open unlimited sockets');
  const other = await connect({ headers: { 'x-forwarded-for': '198.51.100.9' } });
  assert.equal(other.readyState, 1, 'another address is unaffected');
  for (const s of [...socks, other]) s.close();
  await sleep(100);
});

test('room creation is rate-limited per address', async () => {
  const replies = [];
  for (let i = 0; i < SERVER_LIMITS.ROOMS_PER_IP_PER_HOUR + 1; i++) {
    const ws = await connect({ headers: { 'x-forwarded-for': '192.0.2.44' } });
    sendJ(ws, { type: 'create', name: `H${i}` });
    await until(() => ws.log.some((m) => m.type === 'session' || m.type === 'error'));
    replies.push(ws.log.find((m) => m.type === 'session' || m.type === 'error'));
    ws.close();
  }
  assert.equal(replies.filter((r) => r.type === 'session').length, SERVER_LIMITS.ROOMS_PER_IP_PER_HOUR);
  assert.equal(replies.at(-1).code, 'busy');
});

test('session tokens reach only their owner; invitation URLs carry only the invite id', async () => {
  const a = await connect();
  sendJ(a, { type: 'create', name: 'Ann' });
  await until(() => latest(a, 'session') && latest(a, 'state'));
  const { invite, token: tokenA } = latest(a, 'session');
  const b = await connect();
  sendJ(b, { type: 'join', invite, name: 'Ben' });
  await until(() => latest(b, 'session') && latest(b, 'state')?.players.length === 2);
  const tokenB = latest(b, 'session').token;
  await sleep(100);
  assert.ok(!a.raw.some((m) => m.includes(tokenB)), "A never receives B's token");
  assert.ok(!b.raw.some((m) => m.includes(tokenA)), "B never receives A's token");
  const url = latest(b, 'state').room.inviteUrl;
  assert.match(url, new RegExp(`/t/${invite}$`));
  assert.ok(!url.includes(tokenA) && !url.includes(tokenB));
  assert.notEqual(invite, tokenA);
  // B cannot take A's seat with the invite id, nor with a guessed token.
  const c = await connect();
  sendJ(c, { type: 'resume', invite, token: invite });
  await until(() => latest(c, 'error'));
  assert.equal(latest(c, 'error').code, 'no-seat');
  // Unseated sockets cannot act.
  sendJ(c, { type: 'act', action: { type: 'place', actionId: 'x', round: 1, bet: 'red', value: 1 } });
  await until(() => c.log.filter((m) => m.type === 'error').length === 2);
  assert.equal(latest(c, 'error').code, 'not-seated');
  for (const s of [a, b, c]) s.close();
});

test('only the app is served: no server code, tests, dependencies or traversal', async () => {
  const get = async (p) => (await fetch(`http://127.0.0.1:${port}${p}`)).status;
  assert.equal(await get('/'), 200);
  assert.equal(await get('/mp'), 200);
  assert.equal(await get('/src/rng.js'), 200);
  for (const p of ['/server/room.js', '/tests/room.test.js', '/node_modules/ws/package.json', '/package.json', '/.git/config',
    '/../server/room.js', '/%2e%2e/server/room.js', '/src/../server/server.js', '/src/%2e%2e/server/server.js', '/REPORT.md', '/.claude/launch.json']) {
    assert.equal(await get(p), 404, p);
  }
  const res = await fetch(`http://127.0.0.1:${port}/mp`);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(`http://127.0.0.1:${port}/mp`, { method: 'POST' })).status, 405);
});

test('a burst of actions is sent as a few coalesced snapshots, not one per action', async () => {
  const a = await connect();
  sendJ(a, { type: 'create', name: 'Ann' });
  await until(() => latest(a, 'state'));
  const round = latest(a, 'state').round.id;
  const before = a.log.filter((m) => m.type === 'state').length;
  for (let i = 0; i < 30; i++) sendJ(a, { type: 'act', action: { type: 'place', actionId: `b${i}`, round, bet: 'red', value: 1 } });
  await until(() => a.log.filter((m) => m.type === 'ack').length === 30);
  await sleep(150);
  const states = a.log.filter((m) => m.type === 'state').length - before;
  assert.ok(states <= 6, `30 actions produced ${states} snapshots`);
  assert.equal(latest(a, 'state').chips.length, 30, 'the final snapshot has every chip');
  a.close();
});

test('memory: a full server (200 tables × 10 players, chips at the cap) stays small', () => {
  global.gc?.();
  const base = process.memoryUsage().heapUsed;
  const clock = { now: () => 0, setTimeout: () => null, clearTimeout: () => {} };
  const rooms = [];
  for (let r = 0; r < SERVER_LIMITS.MAX_ROOMS; r++) {
    const room = new Room({ hostName: 'H', clock });
    const players = [room.players.get(room.hostId)];
    for (let i = 1; i < 10; i++) players.push(room.addPlayer(`P${i}`));
    for (const p of players) {
      p.balance = 1e6; // enough to reach the chip cap
      for (let k = 0; k < 150; k++) room.handle(p.id, { actionId: `${k}`, round: room.round.id, type: 'place', bet: 'red', value: 1 });
    }
    rooms.push(room);
  }
  const used = (process.memoryUsage().heapUsed - base) / 1024 / 1024;
  const snapshotKB = JSON.stringify(rooms[0].snapshot(rooms[0].hostId)).length / 1024;
  console.log(`  memory for 200 full tables: ${used.toFixed(0)} MB; one snapshot: ${snapshotKB.toFixed(0)} KB`);
  assert.ok(used < 400, `${used} MB`);
  assert.ok(snapshotKB < 120, `${snapshotKB} KB`);
  assert.equal(rooms[0].handle(rooms[0].hostId, { actionId: 'over', round: 1, type: 'place', bet: 'red', value: 1 }).code, 'too-many');
});
