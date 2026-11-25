// Real-world conditions in real browsers:
//   - an HTTPS tunnel in front of the server (same shape as ngrok: TLS, Host, X-Forwarded-*)
//   - a page from another website trying to open the table's WebSocket
//   - a phone going offline and coming back
//   - a background tab frozen by the browser (Chromium), as when a phone locks
//   - instant "pending" chips and Shift-drag of a whole stack
//
//   node scripts/mp-resilience-e2e.js [chromium,webkit]

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from '../server/server.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const which = (process.argv[2] ?? 'chromium,webkit').split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let cur;
const check = (ok, what, detail = '') => { cur.checks++; if (!ok) cur.failures.push(`${what}${detail ? ` — ${detail}` : ''}`); };

// ---- self-signed certificate for the local HTTPS tunnel
const dir = mkdtempSync(join(tmpdir(), 'roulette-tls-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-days', '1',
  '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
const tls = { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) };

/** Minimal TLS-terminating reverse proxy, like the ngrok edge + agent. */
function tunnel(targetPort) {
  const srv = https.createServer(tls, (req, res) => {
    const up = http.request({ host: '127.0.0.1', port: targetPort, path: req.url, method: req.method,
      headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.23' } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    req.pipe(up);
  });
  srv.on('upgrade', (req, socket, head) => {
    const up = net.connect(targetPort, '127.0.0.1', () => {
      const headers = { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.23' };
      up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
      up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

async function run(name, type) {
  cur = { browser: name, checks: 0, failures: [] };
  const app = createServer({ port: 0, roomOptions: { times: { SPIN_MS: 1500, RESULT_MS: 1500 } } });
  const port = await app.listen();
  const tun = await tunnel(port);
  const base = `https://localhost:${tun.address().port}`;
  const browser = await type.launch();
  cur.version = browser.version();
  const st = (p) => p.evaluate(() => JSON.parse(JSON.stringify(window.__mp.state)));
  const until = (p, fn, arg, ms = 10000) => p.waitForFunction(fn, arg, { timeout: ms });
  const room = () => [...app.rooms.values()][0];
  try {
    const hostCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
    const host = await hostCtx.newPage();
    host.on('pageerror', (e) => cur.failures.push(`host page error: ${e.message}`));
    // ---- 1. Through the HTTPS tunnel
    await host.goto(`${base}/mp`);
    await host.fill('#host-name', 'Mo');
    await host.check('input[name="mode"][value="manual"]', { force: true });
    await host.click('#create-form button[type="submit"]');
    await until(host, () => window.__mp?.state?.players.length === 1);
    const s = await st(host);
    check(s.room.inviteUrl.startsWith(`${base}/t/`), 'invitation URL uses the public HTTPS address', s.room.inviteUrl);
    check(new URL(host.url()).protocol === 'https:', 'page served over HTTPS');
    const tokens = await host.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('roulette.mp.') && k !== 'roulette.mp.name').map(([, v]) => JSON.parse(v).token));
    check(tokens.length === 1 && !s.room.inviteUrl.includes(tokens[0]), 'invitation URL never contains the session token');

    const guestCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 }, hasTouch: true });
    const guest = await guestCtx.newPage();
    guest.on('pageerror', (e) => cur.failures.push(`guest page error: ${e.message}`));
    await guest.goto(s.room.inviteUrl);
    await guest.fill('#join-name', 'Sara');
    await guest.click('#join-btn');
    await until(guest, () => window.__mp?.state?.players.length === 2);
    check(true, 'guest joined over wss:// through the tunnel');

    // ---- 2. Another website cannot open the table's WebSocket
    const evil = http.createServer((req, res) => res.end(`<script>const ws=new WebSocket('${base.replace('https', 'wss')}/ws');ws.onopen=()=>document.title='OPEN';ws.onerror=ws.onclose=()=>document.title='BLOCKED';</script>`));
    await new Promise((r) => evil.listen(0, '127.0.0.1', r));
    const ep = await hostCtx.newPage();
    await ep.goto(`http://127.0.0.1:${evil.address().port}/`);
    await ep.waitForFunction(() => document.title !== '', null, { timeout: 5000 });
    check((await ep.title()) === 'BLOCKED', 'cross-site WebSocket is refused', await ep.title());
    await ep.close();
    evil.close();

    // ---- 3. Pending chip appears at once; Shift-drag moves a whole stack
    await host.evaluate(() => document.querySelector('[data-value="1"]').click());
    const pendingSeen = await host.evaluate(() => { document.querySelector('#board .bet[data-bet="straight:17"]').click(); return !!document.querySelector('.stack.pending[data-bet="straight:17"]'); });
    check(pendingSeen, 'a placed chip shows immediately as pending');
    await until(host, () => window.__mp.state.chips.filter((c) => c.bet === 'straight:17').length === 1);
    await host.evaluate(() => document.querySelector('#board .bet[data-bet="straight:17"]').click());
    await until(host, () => window.__mp.state.chips.filter((c) => c.bet === 'straight:17').length === 2 && !document.querySelector('.stack.pending'));
    const box = async (sel) => { const b = await host.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    const [x, y] = await box('.stack[data-bet="straight:17"]');
    const [tx, ty] = await box('#board .bet[data-bet="straight:23"]');
    await host.keyboard.down('Shift');
    await host.mouse.move(x, y);
    await host.mouse.down();
    await host.mouse.move(x + 10, y + 5, { steps: 3 });
    await host.mouse.move(tx, ty, { steps: 8 });
    await host.mouse.up();
    await host.keyboard.up('Shift');
    await until(host, () => window.__mp.state.chips.filter((c) => c.bet === 'straight:23').length === 2);
    check(!(await st(host)).chips.some((c) => c.bet === 'straight:17'), 'Shift-drag moved the whole stack');

    // ---- 4. Phone goes offline during betting, the round is played, phone comes back
    await guest.evaluate(() => document.querySelector('#board .bet[data-bet="red"]').click());
    await until(guest, () => window.__mp.state.chips.some((c) => c.bet === 'red'));
    await guestCtx.setOffline(true);
    await sleep(500);
    await host.evaluate(() => document.getElementById('spin-btn').click());
    await until(host, () => window.__mp.state.round.phase === 'result', null, 8000);
    await sleep(400);
    await guestCtx.setOffline(false);
    await guest.evaluate(() => window.dispatchEvent(new Event('online')));
    await until(guest, () => window.__mp.state.history.length === 1, null, 15000);
    const g = await st(guest);
    const r = room();
    check(g.history[0] === r.history[0] && g.me.balance === r.players.get(g.you).balance, 'offline phone catches up: same number and balance', `${g.history[0]} vs ${r.history[0]}`);
    check(r.players.get(g.you).connected, 'phone is connected again');

    // ---- 5. Background tab frozen by the browser (Chromium), as when a phone locks
    if (name === 'chromium') {
      await until(host, () => window.__mp.state.round.phase === 'betting', null, 8000);
      const cdp = await guestCtx.newCDPSession(guest);
      await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
      await host.evaluate(() => document.getElementById('spin-btn').click());
      await until(host, () => window.__mp.state.history.length === 2, null, 8000);
      await sleep(2500);
      await cdp.send('Page.setWebLifecycleState', { state: 'active' });
      await guest.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await until(guest, () => window.__mp.state.history.length === 2, null, 15000);
      const g2 = await st(guest);
      const ball = await guest.evaluate(() => window.__mp.wheel.inspect());
      check(g2.history[0] === room().history[0], 'frozen tab shows the right number after waking');
      check(ball.pocket === room().history[0] || g2.round.phase === 'betting', 'wheel matches after waking', JSON.stringify(ball));
    }
    check(room().check() === null, 'server money check');
    await guest.screenshot({ path: join(ROOT, 'reports', 'screens', `mp-${name}-tunnel-phone.png`) });
  } catch (e) {
    cur.failures.push(`exception: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`);
  } finally {
    await browser.close();
    tun.close();
    await app.close();
  }
  results.push(cur);
}

for (const n of which) await run(n, { chromium, webkit }[n]);
writeFileSync(join(ROOT, 'reports', 'mp-resilience-e2e.json'), JSON.stringify(results, null, 2));
let failed = 0;
for (const r of results) {
  console.log(`${r.failures.length ? 'FAIL' : 'PASS'}  ${r.browser} ${r.version ?? ''}: ${r.checks} checks, ${r.failures.length} failures`);
  for (const f of r.failures) console.log(`      - ${f}`);
  failed += r.failures.length;
}
process.exitCode = failed ? 1 : 0;
