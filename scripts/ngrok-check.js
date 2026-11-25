// Live check through a real ngrok tunnel (requires ngrok installed and logged in).
//
//   node scripts/ngrok-check.js
//
// Starts the server and an ngrok tunnel, then seats three browsers (Chromium desktop,
// WebKit phone, Chromium phone) at one table through the public HTTPS address and plays
// two rounds. Prints the public URL, round-trip times and results. Never prints the token.

import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from '../server/server.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT ?? 8095);
const out = { checks: [], failures: [] };
const check = (ok, what, detail = '') => { out.checks.push(what); if (!ok) out.failures.push(`${what}${detail ? ` — ${detail}` : ''}`); };

const app = createServer({ port: PORT, roomOptions: { times: { SPIN_MS: 2500, RESULT_MS: 2000 } } });
await app.listen();
const agent = spawn('ngrok', ['http', String(PORT), '--log', 'stdout', '--log-format', 'logfmt'], { stdio: ['ignore', 'pipe', 'pipe'] });
let url = null;
for (let i = 0; i < 60 && !url; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try {
    const t = (await (await fetch('http://127.0.0.1:4040/api/tunnels')).json()).tunnels.find((x) => x.public_url.startsWith('https://'));
    if (t && new URL(t.config.addr.startsWith('http') ? t.config.addr : `http://${t.config.addr}`).port === String(PORT)) url = t.public_url;
  } catch { /* starting */ }
}
if (!url) { console.log('ngrok did not start (is it logged in?).'); agent.kill(); await app.close(); process.exit(1); }
app.setPublicUrl(url);
console.log(`public URL: ${url}`);

// What a first-time visitor sees without the skip header (ngrok's free-plan notice).
const plain = await fetch(`${url}/mp`, { headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1' } });
const plainText = await plain.text();
const interstitial = /ngrok/i.test(plainText) && !/Open a private table/.test(plainText);
console.log(`first visit shows ngrok's browser notice: ${interstitial}`);

const headers = { 'ngrok-skip-browser-warning': '1' }; // the notice is a one-click page for people
const browsers = [];
try {
  const cb = await chromium.launch();
  const wb = await webkit.launch();
  browsers.push(cb, wb);
  const mk = async (b, opts) => (await b.newContext({ extraHTTPHeaders: headers, ...opts })).newPage();
  const host = await mk(cb, { viewport: { width: 1440, height: 1000 } });
  await host.goto(`${url}/mp`);
  await host.fill('#host-name', 'Mo');
  await host.check('input[name="mode"][value="manual"]', { force: true });
  await host.click('#create-form button[type="submit"]');
  await host.waitForFunction(() => window.__mp?.state?.players.length === 1, null, { timeout: 20000 });
  const invite = await host.evaluate(() => window.__mp.state.room.inviteUrl);
  check(invite.startsWith(`${url}/t/`), 'invitation link is the public ngrok address', invite);
  const tokens = await host.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('roulette.mp.') && k !== 'roulette.mp.name').map(([, v]) => JSON.parse(v).token));
  check(!invite.includes(tokens[0]), 'invitation link has no session token');
  const guests = [];
  for (const [b, name, opts] of [[wb, 'Sara', { viewport: { width: 390, height: 844 }, hasTouch: true }], [cb, 'Alex', { viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true }]]) {
    const g = await mk(b, opts);
    await g.goto(invite);
    await g.fill('#join-name', name);
    await g.click('#join-btn');
    guests.push(g);
  }
  const all = [host, ...guests];
  for (const p of all) await p.waitForFunction(() => window.__mp?.state?.players.length === 3, null, { timeout: 20000 });
  check(true, 'three browsers seated through the public tunnel');
  // Round trip: click -> own chip confirmed by the server snapshot
  const rtts = [];
  for (const [i, p] of all.entries()) {
    const ms = await p.evaluate(async (bet) => {
      const t0 = performance.now();
      document.querySelector(`#board .bet[data-bet="${bet}"]`).click();
      while (!window.__mp.state.chips.some((c) => c.owner === window.__mp.state.you && c.bet === bet)) await new Promise((r) => setTimeout(r, 5));
      return Math.round(performance.now() - t0);
    }, ['red', 'straight:17', 'dozen:2'][i]);
    rtts.push(ms);
  }
  console.log(`click → confirmed chip through ngrok: ${rtts.join(' ms, ')} ms`);
  for (let round = 1; round <= 2; round++) {
    await host.evaluate(() => document.getElementById('spin-btn').click());
    for (const p of all) await p.waitForFunction((n) => window.__mp.state.history.length === n && window.__mp.state.round.phase !== 'spinning', round, { timeout: 20000 });
    const seen = await Promise.all(all.map((p) => p.evaluate(() => window.__mp.state.history[0])));
    const server = [...app.rooms.values()][0];
    check(seen.every((n) => n === server.history[0]), `round ${round}: every device shows the same number`, seen.join(','));
    check(server.check() === null, `round ${round}: money conserved`);
    for (const p of all) await p.waitForFunction(() => window.__mp.state.round.phase === 'betting', null, { timeout: 20000 });
  }
  await guests[0].screenshot({ path: join(ROOT, 'reports', 'screens', 'mp-ngrok-webkit-phone.png') });
  await host.screenshot({ path: join(ROOT, 'reports', 'screens', 'mp-ngrok-desktop.png') });
  out.url = url.replace(/^https:\/\/([^.]+)/, 'https://<tunnel>');
  out.rtts = rtts;
  out.interstitial = interstitial;
} catch (e) {
  out.failures.push(`exception: ${e.message.split('\n')[0]}`);
} finally {
  for (const b of browsers) await b.close();
  agent.kill('SIGTERM');
  await app.close();
}
writeFileSync(join(ROOT, 'reports', 'ngrok-check.json'), JSON.stringify(out, null, 2));
console.log(`${out.failures.length ? 'FAIL' : 'PASS'}  ${out.checks.length} checks, ${out.failures.length} failures`);
for (const f of out.failures) console.log(`  - ${f}`);
process.exit(out.failures.length ? 1 : 0);
