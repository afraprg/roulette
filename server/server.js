// Multiplayer server: static files + one WebSocket endpoint, all state in memory.
//
//   node server/server.js            (PORT=8080, PUBLIC_URL=https://xyz.ngrok-free.app)
//
// Message flow (JSON over WebSocket at /ws):
//   client -> { type: 'create', name, settings }      host opens a table
//   client -> { type: 'join', invite, name }          friend takes a seat
//   client -> { type: 'resume', invite, token }       reconnect with a private session token
//   client -> { type: 'peek', invite }                preview for the join page
//   client -> { type: 'act', action: { type, actionId, round, ... } }
//   client -> { type: 'ping', t }                     clock sync
//   server -> { type: 'session', invite, token, playerId }   only ever sent to that player
//   server -> { type: 'state', ... }                  full room view, versioned
//   server -> { type: 'ack', actionId, ok, code?, error?, ... }
//   server -> { type: 'error', code, error }

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Room, RoomError, cleanSettings } from './room.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};
// Only the app itself is public; server code, tests, reports and node_modules are not.
const PUBLIC = [/^\/index\.html$/, /^\/mp\.html$/, /^\/styles\.css$/, /^\/mp\.css$/, /^\/src\/[\w/.-]+\.js$/];
const HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', // invitation links never leak through Referer
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'Cache-Control': 'no-cache',
};

export const SERVER_LIMITS = Object.freeze({
  MAX_ROOMS: 200,
  MAX_MESSAGE_BYTES: 4096,
  RATE_WINDOW_MS: 2000,
  RATE_MAX: 60,
  ROOM_TTL_MS: 10 * 60_000,
  SWEEP_MS: 30_000,
  HEARTBEAT_MS: 20_000,
});

const isId = (s, max = 64) => typeof s === 'string' && s.length > 0 && s.length <= max && /^[\w-]+$/.test(s);

export function createServer({ port = 8080, host = '127.0.0.1', publicUrl = process.env.PUBLIC_URL ?? null, log = () => {}, roomOptions = {} } = {}) {
  const rooms = new Map(); // invite -> Room
  const sockets = new Map(); // playerId -> ws (one live connection per player)
  let currentPublicUrl = publicUrl;

  const broadcast = (room) => {
    for (const p of room.players.values()) {
      const ws = sockets.get(p.id);
      if (ws && ws.readyState === 1 && ws.roomInvite === room.invite) {
        ws.send(JSON.stringify(room.snapshot(p.id, currentPublicUrl ?? ws.origin)));
      }
    }
  };

  // ------------------------------------------------------------ HTTP
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let path = decodeURIComponent(url.pathname);
      if (path === '/' ) path = '/index.html';
      if (path === '/mp' || /^\/t\/[\w-]{8,64}$/.test(path)) path = '/mp.html';
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, HEADERS).end(); return; }
      if (path === '/healthz') { res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/plain' }).end('ok'); return; }
      const clean = normalize(path).split(sep).join('/');
      if (!PUBLIC.some((re) => re.test(clean)) || clean.includes('..')) { res.writeHead(404, HEADERS).end('Not found'); return; }
      const body = await readFile(join(ROOT, clean));
      res.writeHead(200, { ...HEADERS, 'Content-Type': TYPES[extname(clean)] ?? 'application/octet-stream' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch {
      res.writeHead(404, HEADERS).end('Not found');
    }
  });

  // ------------------------------------------------------------ WebSocket
  const wss = new WebSocketServer({ noServer: true, maxPayload: SERVER_LIMITS.MAX_MESSAGE_BYTES });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://localhost').pathname !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      // The address players reached us at (ngrok forwards Host and X-Forwarded-Proto).
      const proto = (req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() || 'http';
      ws.origin = `${proto}://${req.headers.host}`;
      wss.emit('connection', ws, req);
    });
  });

  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const fail = (ws, code, error) => send(ws, { type: 'error', code, error });

  function bind(ws, room, player) {
    const previous = sockets.get(player.id);
    if (previous && previous !== ws) {
      // Same seat opened elsewhere (another tab or device): the newest connection wins.
      send(previous, { type: 'error', code: 'replaced', error: 'This seat was opened in another tab or device.' });
      previous.playerId = null;
      previous.close(4001, 'replaced');
    }
    ws.playerId = player.id;
    ws.roomInvite = room.invite;
    sockets.set(player.id, ws);
    send(ws, { type: 'session', invite: room.invite, token: player.token, playerId: player.id });
    room.connect(player.id);
  }

  wss.on('connection', (ws) => {
    ws.alive = true;
    ws.hits = [];
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate()); // e.g. oversized frame: drop that connection only
    ws.on('message', (data, isBinary) => {
      const now = Date.now();
      ws.hits = ws.hits.filter((t) => now - t < SERVER_LIMITS.RATE_WINDOW_MS);
      ws.hits.push(now);
      if (ws.hits.length > SERVER_LIMITS.RATE_MAX) { fail(ws, 'rate', 'Slow down a little.'); return; }
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { fail(ws, 'bad-json', 'Bad message.'); return; }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') { fail(ws, 'bad-message', 'Bad message.'); return; }
      try {
        handle(ws, msg);
      } catch (e) {
        if (e instanceof RoomError) fail(ws, e.code, e.message);
        else { log(`error: ${e.stack}`); fail(ws, 'server', 'Something went wrong.'); }
      }
    });
    ws.on('close', () => {
      if (!ws.playerId || sockets.get(ws.playerId) !== ws) return;
      sockets.delete(ws.playerId);
      rooms.get(ws.roomInvite)?.disconnect(ws.playerId);
    });
  });

  function handle(ws, msg) {
    switch (msg.type) {
      case 'ping':
        send(ws, { type: 'pong', t: Number(msg.t) || 0, serverNow: Date.now() });
        return;
      case 'peek': {
        const room = isId(msg.invite) ? rooms.get(msg.invite) : null;
        send(ws, room ? { type: 'preview', invite: msg.invite, ...room.preview() } : { type: 'error', code: 'no-room', error: 'This table no longer exists.' });
        return;
      }
      case 'create': {
        if (ws.playerId) throw new RoomError('already', 'Already seated.');
        if (rooms.size >= SERVER_LIMITS.MAX_ROOMS) throw new RoomError('busy', 'Too many tables right now. Try again later.');
        const settings = cleanSettings(typeof msg.settings === 'object' && msg.settings ? msg.settings : {});
        const room = new Room({ hostName: msg.name, settings, onChange: (r) => broadcast(r), ...roomOptions });
        rooms.set(room.invite, room);
        log(`room created (${rooms.size} open)`);
        bind(ws, room, room.players.get(room.hostId));
        return;
      }
      case 'join': {
        if (ws.playerId) throw new RoomError('already', 'Already seated.');
        const room = isId(msg.invite) ? rooms.get(msg.invite) : null;
        if (!room) throw new RoomError('no-room', 'This table no longer exists.');
        bind(ws, room, room.addPlayer(msg.name));
        return;
      }
      case 'resume': {
        const room = isId(msg.invite) ? rooms.get(msg.invite) : null;
        if (!room) throw new RoomError('no-room', 'This table no longer exists.');
        const player = isId(msg.token) ? room.playerByToken(msg.token) : null;
        if (!player) throw new RoomError('no-seat', 'Your seat has expired. Join again.');
        bind(ws, room, player);
        return;
      }
      case 'act': {
        if (!ws.playerId) throw new RoomError('not-seated', 'Join the table first.');
        const room = rooms.get(ws.roomInvite);
        if (!room) throw new RoomError('no-room', 'This table no longer exists.');
        const a = msg.action;
        if (!a || typeof a !== 'object' || typeof a.type !== 'string') throw new RoomError('bad-action', 'Bad action.');
        const reply = room.handle(ws.playerId, a);
        send(ws, { type: 'ack', actionId: a.actionId, ...reply });
        return;
      }
      default:
        throw new RoomError('bad-message', 'Unknown message.');
    }
  }

  // ------------------------------------------------------------ housekeeping
  const sweep = setInterval(() => {
    for (const [invite, room] of rooms) {
      if (room.sweep(SERVER_LIMITS.ROOM_TTL_MS)) {
        room.destroy();
        rooms.delete(invite);
        log(`room closed after inactivity (${rooms.size} open)`);
      }
    }
  }, SERVER_LIMITS.SWEEP_MS);
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, SERVER_LIMITS.HEARTBEAT_MS);
  sweep.unref?.();
  heartbeat.unref?.();

  return {
    rooms,
    server,
    setPublicUrl(u) { currentPublicUrl = u; for (const r of rooms.values()) broadcast(r); },
    listen() {
      return new Promise((resolve) => server.listen(port, host, () => resolve(server.address().port)));
    },
    async close() {
      clearInterval(sweep);
      clearInterval(heartbeat);
      for (const r of rooms.values()) r.destroy();
      for (const ws of wss.clients) ws.terminate();
      await new Promise((r) => server.close(r));
    },
  };
}

// Run directly: node server/server.js
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT ?? 8080);
  const app = createServer({ port, host: process.env.HOST ?? '127.0.0.1', log: (m) => console.log(`[roulette] ${m}`) });
  app.listen().then((p) => {
    console.log(`[roulette] single player:  http://localhost:${p}/`);
    console.log(`[roulette] multiplayer:    http://localhost:${p}/mp`);
    if (process.env.PUBLIC_URL) console.log(`[roulette] public address: ${process.env.PUBLIC_URL}`);
  });
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
