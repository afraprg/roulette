// End-to-end tests in real browser engines (Chromium, Firefox, WebKit) with Playwright.
//
//   node scripts/e2e.js [chromium,firefox,webkit] [rounds=30]
//
// Serves the app from this folder, drives it with real mouse clicks, and uses Playwright's
// fake clock to run many rounds quickly. Checks that ball position, winning number, result
// banner, history and payout always agree; that refresh/close/crash never redraw or double
// pay; that the multi-tab lock holds; and that modes switch only when allowed.
// Writes reports/e2e.json and screenshots to reports/screens/.

import http from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { TIMING } from '../src/dealer.js'; // the same timings the game uses

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENGINES = { chromium, firefox, webkit };
const which = (process.argv[2] ?? 'chromium,firefox,webkit').split(',');
const ROUNDS = Number(process.argv[3] ?? 30);


// ---------------------------------------------------------------- static server

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
const server = http.createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join(ROOT, path === '/' ? 'index.html' : path);
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}/`;

// ---------------------------------------------------------------- independent payout model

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
function expectedSettlement(layout, n) {
  let winnings = 0;
  let winningStake = 0;
  let lost = 0;
  for (const [id, stake] of Object.entries(layout)) {
    const nums = numbersOf(id);
    if (nums.includes(n)) { winnings += stake * (36 / nums.length - 1); winningStake += stake; } else lost += stake;
  }
  return { winnings, winningStake, lost, net: winnings - lost };
}

// ---------------------------------------------------------------- helpers

const results = [];
let current = null;
function check(cond, what, detail = '') {
  current.checks++;
  if (!cond) current.failures.push(`${what}${detail ? ` — ${detail}` : ''}`);
}

const g = (page, expr) => page.evaluate(expr);
const phase = (page) => g(page, () => window.__roulette.phase?.name ?? null);
const st = (page) => g(page, () => JSON.parse(JSON.stringify(window.__roulette.state)));

async function clickCenter(page, selector) {
  const el = page.locator(selector).first();
  await el.scrollIntoViewIfNeeded();
  const box = await el.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function newPage(context) {
  const page = await context.newPage();
  // Count the looping ball sound, so the tests can check it stops when the ball does.
  await page.addInitScript(() => {
    window.__rolls = { started: 0, stopped: 0 };
    const P = globalThis.AudioBufferSourceNode?.prototype;
    if (!P) return;
    const start = P.start;
    const stop = P.stop;
    P.start = function (...a) { if (this.loop) window.__rolls.started++; return start.apply(this, a); };
    P.stop = function (...a) { if (this.loop) window.__rolls.stopped++; return stop.apply(this, a); };
  });
  page.on('pageerror', (e) => current.failures.push(`page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') current.failures.push(`console error: ${m.text()}`); });
  await page.goto(URL_);
  await page.waitForSelector('#start-screen:not([hidden])');
  return page;
}

async function startFresh(page) {
  await page.click('#start-btn');
  await page.waitForSelector('#game-screen:not([hidden])');
}

async function runFor(page, ms) {
  await page.clock.runFor(ms);
}

/** One manual round with random chips; verifies every visible and stored result. */
async function manualRound(page, label, { reducedMotion = false } = {}) {
  const ids = await g(page, () => [...document.querySelectorAll('#board .bet')].map((b) => b.dataset.bet));
  const s0 = await st(page);
  const picks = 1 + Math.floor(Math.random() * 4);
  for (let k = 0; k < picks; k++) {
    const id = ids[Math.floor(Math.random() * ids.length)];
    await page.evaluate((i) => document.querySelector(`#board [data-bet="${i}"]`).click(), id);
  }
  if (Math.random() < 0.3) await page.evaluate(() => document.querySelector('.track-cell[data-n="17"]').click());
  const before = await st(page);
  const layout = before.layout;
  // Record every balance the player sees from now until the next round (after the count-down
  // from placing the last chip has finished).
  await runFor(page, 1000);
  await page.evaluate(() => {
    window.__shown = [];
    window.__balanceWatch?.disconnect();
    const el = document.getElementById('balance');
    window.__balanceWatch = new MutationObserver(() => window.__shown.push(Number(el.textContent.replace(/[^\d]/g, ''))));
    window.__balanceWatch.observe(el, { childList: true, characterData: true, subtree: true });
  });
  await clickCenter(page, '#spin-btn');
  const p = await g(page, () => ({ name: window.__roulette.phase.name, outcome: window.__roulette.phase.outcome }));
  check(p.name === 'closed', `${label}: Spin closes betting`, p.name);
  const saved = await g(page, () => JSON.parse(localStorage.getItem('roulette.game.v1')).round);
  check(saved.status === 'closed' && saved.outcome === p.outcome, `${label}: outcome saved before the animation`);
  const mid = await g(page, () => window.__roulette.wheel.inspect());
  // With reduced motion there is no animation: the ball is placed at once.
  if (!reducedMotion) check(!mid.seated, `${label}: ball not seated while dropping`);
  await runFor(page, TIMING.MANUAL_DROP_MS + 100);
  check((await phase(page)) === 'result', `${label}: result after the drop`);
  const after = await st(page);
  const ball = await g(page, () => window.__roulette.wheel.inspect());
  const badge = await page.textContent('#result-badge');
  const hist = await g(page, () => document.querySelector('#history li')?.textContent);
  const n = p.outcome;
  check(ball.seated && ball.pocket === n, `${label}: ball rests on the drawn number`, `ball ${ball.pocket} vs ${n}`);
  check(badge === String(n), `${label}: banner shows the number`, `${badge} vs ${n}`);
  check(hist === String(n) && after.history[0] === n, `${label}: history shows the number`);
  const exp = expectedSettlement(layout, n);
  check(after.lastResult.net === exp.net, `${label}: net matches independent payout`, `${after.lastResult.net} vs ${exp.net}`);
  const ride = after.settings.ride;
  check(after.balance === before.balance + exp.winnings + (ride ? 0 : exp.winningStake), `${label}: balance credited correctly`);
  const onTable = Object.values(after.layout).reduce((a, b) => a + b, 0);
  check(onTable === (ride ? exp.winningStake : 0), `${label}: winning stakes ${ride ? 'ride' : 'returned'}`);
  check(after.balance + onTable === after.startingBalance + after.totalNet, `${label}: money conserved`);
  check(after.roundsPlayed === s0.roundsPlayed + 1, `${label}: exactly one settlement`);

  // The end of the round as at a real table: chips stay, losers are swept, winners paid, and
  // only then does the balance move. (Times follow SHOW in src/ui/croupier.js.)
  const table = () => g(page, () => ({
    shown: Number(document.getElementById('balance').dataset.value),
    stakes: [...document.querySelectorAll('#chips-layer .chip[data-bet]')].map((c) => c.dataset.bet).sort(),
    rolls: window.__rolls,
  }));
  const bets = Object.keys(layout).sort();
  const winners = after.lastResult.lines.filter((l) => l.won).map((l) => l.betId).sort();
  const t1 = await table();
  check(t1.shown === before.balance, `${label}: balance holds while the number is announced`, `${t1.shown} vs ${before.balance}`);
  check(JSON.stringify(t1.stakes) === JSON.stringify(bets), `${label}: every chip stays on the table after the ball lands`, `${t1.stakes} vs ${bets}`);
  if (!reducedMotion) check(t1.rolls.started === t1.rolls.stopped, `${label}: ball sound stopped with the ball`, JSON.stringify(t1.rolls));
  await runFor(page, 2300);
  const t2 = await table();
  check(t2.stakes.every((b) => winners.includes(b)), `${label}: losing chips swept`, `${t2.stakes} vs ${winners}`);
  // Lost chips land in the dealer's float beside the wheel, in a stack of their colour.
  if (bets.length > winners.length) {
    const floatStacks = await g(page, () => [...document.querySelectorAll('.bank-stack:not(.empty)')].length);
    check(floatStacks > 4, `${label}: lost chips stacked in the float by the wheel`, String(floatStacks));
  }
  // With losers to sweep first, the winners are still waiting for their payout at this point.
  // (With nothing to sweep, the payout comes sooner and non-riding stakes may have left.)
  if (winners.length && bets.length > winners.length) check(JSON.stringify(t2.stakes) === JSON.stringify(winners), `${label}: winning chips stay until paid`, `${t2.stakes} vs ${winners}`);
  check(t2.shown === before.balance, `${label}: balance still holds before the payout`);
  await runFor(page, 3200);
  const t3 = await table();
  const riding = Object.keys(after.layout).sort();
  check(t3.shown === after.balance, `${label}: balance credited when the dealer pays`, `${t3.shown} vs ${after.balance}`);
  const tray = await g(page, () => {
    const sel = document.querySelector('.rack-chip[aria-pressed="true"]');
    return { amount: document.querySelector('#tray .tray-amount').textContent, value: Number(sel?.dataset.value), count: Number(sel?.dataset.count) };
  });
  check(tray.amount === `€${after.balance.toLocaleString('en-US')}`, `${label}: chip tray shows the balance`, tray.amount);
  check(tray.count === Math.floor(after.balance / tray.value), `${label}: count under the selected chip`, JSON.stringify(tray));
  check(JSON.stringify(t3.stakes) === JSON.stringify(riding), `${label}: only riding stakes left after the payout`, `${t3.stakes} vs ${riding}`);
  // The balance only ever moves one way, from the old amount to the new one: no jump ahead.
  const seen = await g(page, () => window.__shown);
  const lo = Math.min(before.balance, after.balance);
  const hi = Math.max(before.balance, after.balance);
  const oneWay = seen.every((v, i) => v >= lo && v <= hi && (i === 0 || v >= seen[i - 1]));
  check(oneWay, `${label}: balance moves once, at the payout`, seen.join(','));
  await runFor(page, TIMING.RESULT_MS - 5500 + 100);
  check((await phase(page)) === 'betting', `${label}: next round opens`);
  return n;
}

// ---------------------------------------------------------------- scenarios

async function scenarios(name, browserType) {
  current = { browser: name, checks: 0, failures: [], outcomes: [], version: '?' };
  let browser;
  try {
    browser = await browserType.launch();
    current.version = browser.version();
  } catch (e) {
    current.failures.push(`could not launch: ${e.message.split('\n')[0]}`);
    current.seconds = 0;
    results.push(current);
    return;
  }
  const t0 = Date.now();
  const shots = join(ROOT, 'reports', 'screens');
  await mkdir(shots, { recursive: true });
  try {
    // --- 1. Start screen and bet placement by real mouse clicks (desktop)
    let ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await ctx.clock.install();
    let page = await newPage(ctx);
    check(!(await page.locator('#start-amount').count()), 'start screen has no amount picker');
    check((await page.textContent('#start-btn')).includes('€100'), 'start button says €100');
    await startFresh(page);
    check((await page.textContent('#balance')) === '€100', 'new game balance is €100');
    await clickCenter(page, '[data-mode="manual"]');
    check((await st(page)).settings.mode === 'manual', 'switch to manual while betting');
    await clickCenter(page, '[data-value="1"]');
    const targets = ['straight:14', 'split:14-17', 'split:13-14', 'street:16-17-18', 'corner:13-14-16-17', 'sixline:1-2-3-4-5-6',
      'trio:0-1-2', 'trio:0-2-3', 'firstfour:0-1-2-3', 'split:0-1', 'straight:0', 'column:2', 'dozen:3', 'red', 'black', 'odd', 'even', 'low', 'high'];
    for (const id of targets) await clickCenter(page, `#board [data-bet="${id}"]`);
    const placed = Object.keys((await st(page)).layout).sort();
    check(JSON.stringify(placed) === JSON.stringify([...targets].sort()), 'every mouse click lands on its intended bet', placed.join(','));
    await page.screenshot({ path: join(shots, `${name}-desktop-bets.png`) });
    await clickCenter(page, '#clear-btn');

    // --- 2. Racetrack by mouse
    for (const sector of ['voisins', 'tiers', 'orphelins', 'jeuzero']) await clickCenter(page, `.track-label.label-${sector}`);
    await clickCenter(page, '.track-cell[data-n="0"]');
    const t = await st(page);
    const total = Object.values(t.layout).reduce((a, b) => a + b, 0);
    check(total === 9 + 6 + 5 + 4 + 5, 'racetrack sectors + neighbours place 29 chips', String(total));
    check(t.layout['trio:0-2-3'] === 2 && t.layout['split:12-15'] === 2 && t.layout['straight:0'] === 1 && t.layout['straight:26'] === 2,
      'overlapping call bets stack on shared positions', JSON.stringify(t.layout));
    await page.screenshot({ path: join(shots, `${name}-desktop-racetrack.png`), fullPage: true });

    // --- 3. Many manual rounds, ride on and off
    for (let r = 0; r < ROUNDS; r++) {
      if (r === Math.floor(ROUNDS / 2)) await clickCenter(page, '#ride-switch');
      if ((await st(page)).balance < 30) {
        page.once('dialog', (d) => d.accept());
        await clickCenter(page, '#new-game-btn');
        await page.click('#confirm-dialog button[value="confirm"]');
        await clickCenter(page, '[data-mode="manual"]').catch(() => {});
      }
      current.outcomes.push(await manualRound(page, `manual round ${r + 1}`));
    }
    await page.evaluate(() => document.querySelector('[data-value="5"]').click());
    await page.evaluate(() => document.querySelector('#board [data-bet="red"]').click());
    await clickCenter(page, '#spin-btn');
    await runFor(page, TIMING.MANUAL_DROP_MS + 100);
    await page.screenshot({ path: join(shots, `${name}-desktop-result.png`) });
    await runFor(page, TIMING.RESULT_MS + 100);

    // --- 4. Live mode and mode switching in every phase
    await clickCenter(page, '[data-mode="live"]');
    check((await st(page)).settings.mode === 'live', 'switch back to live while betting');
    await runFor(page, TIMING.BET_OPEN_MS + 50);
    check((await phase(page)) === 'lastbets', 'live: ball launched after the open window');
    await page.evaluate(() => document.querySelector('[data-mode="manual"]').click());
    check((await st(page)).settings.mode === 'live', 'live/lastbets: mode switch refused');
    await page.evaluate(() => document.querySelector('#board [data-bet="straight:5"]').click());
    check((await st(page)).layout['straight:5'] >= 1, 'live/lastbets: late bets accepted');
    let guard = 0;
    while ((await phase(page)) === 'lastbets' && guard++ < 200) await runFor(page, 100);
    check((await phase(page)) === 'closed', 'live: dealer calls No more bets on its own');
    await page.evaluate(() => document.querySelector('[data-mode="manual"]').click());
    const blocked = await st(page);
    await page.evaluate(() => document.querySelector('#board [data-bet="straight:6"]').click());
    check(!(await st(page)).layout['straight:6'], 'live/closed: bets refused after the call');
    check(blocked.settings.mode === 'live', 'live/closed: mode switch refused');
    const liveOutcome = await g(page, () => window.__roulette.phase.outcome);
    await runFor(page, TIMING.DROP_MS + 100);
    await page.evaluate(() => document.querySelector('[data-mode="manual"]').click());
    check((await st(page)).settings.mode === 'live', 'live/result: mode switch refused');
    const lb = await g(page, () => window.__roulette.wheel.inspect());
    check(lb.pocket === liveOutcome && (await page.textContent('#result-badge')) === String(liveOutcome), 'live: ball and banner match the drawn number');
    await runFor(page, TIMING.RESULT_MS + 100);
    check((await phase(page)) === 'betting', 'live: next round opens');
    await ctx.close();

    // --- 5. Refresh mid-drop and closing the tab mid-drop: same outcome, paid once
    ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await ctx.clock.install();
    page = await newPage(ctx);
    await startFresh(page);
    await clickCenter(page, '[data-mode="manual"]');
    await page.evaluate(() => document.querySelector('#board [data-bet="straight:17"]').click());
    const pre = await st(page);
    await clickCenter(page, '#spin-btn');
    const drawn = await g(page, () => window.__roulette.phase.outcome);
    await runFor(page, 800);
    await page.reload();
    await page.waitForSelector('#continue-btn');
    await page.click('#continue-btn');
    check((await phase(page)) === 'closed' && (await g(page, () => window.__roulette.phase.outcome)) === drawn, 'refresh mid-drop resumes the same outcome');
    await runFor(page, TIMING.MANUAL_DROP_MS + 100);
    let s = await st(page);
    check(s.roundsPlayed === pre.roundsPlayed + 1 && s.history[0] === drawn && s.history.length === pre.history.length + 1, 'refresh mid-drop pays exactly once');
    await runFor(page, TIMING.RESULT_MS + 100);
    // close the tab during the drop (no unload handlers), reopen in a new tab
    await page.evaluate(() => document.querySelector('#board [data-bet="red"]').click());
    const pre2 = await st(page);
    await clickCenter(page, '#spin-btn');
    const drawn2 = await g(page, () => window.__roulette.phase.outcome);
    await page.close({ runBeforeUnload: false });
    page = await newPage(ctx);
    await page.click('#continue-btn');
    await runFor(page, TIMING.MANUAL_DROP_MS + TIMING.RESULT_MS + 200);
    s = await st(page);
    check(s.history[0] === drawn2 && s.roundsPlayed === pre2.roundsPlayed + 1, 'closing the tab mid-drop: same outcome, paid once');
    check(s.balance + Object.values(s.layout).reduce((a, b) => a + b, 0) === s.startingBalance + s.totalNet, 'closing the tab mid-drop: money conserved');

    // --- 6. Multi-tab lock: takeover, simultaneous claims, crash, transfer, takeover mid-drop
    const A = page;
    const B = await newPage(ctx);
    await B.click('#continue-btn');
    await A.waitForSelector('#tab-lock:not([hidden])', { timeout: 3000 }).catch(() => {});
    check(await A.isVisible('#tab-lock'), 'old tab locks when a new tab takes over');
    check(!(await B.isVisible('#tab-lock')), 'new tab plays');
    // simultaneous: both click at once, repeated
    for (let k = 0; k < 10; k++) {
      await Promise.all([
        A.evaluate(() => (document.querySelector('#tab-lock:not([hidden]) #tab-lock-btn') ?? document.querySelector('#continue-btn'))?.click()),
        B.evaluate(() => (document.querySelector('#tab-lock:not([hidden]) #tab-lock-btn') ?? document.querySelector('#continue-btn'))?.click()),
      ]);
      await A.waitForTimeout(150);
      const locks = [await A.evaluate(() => window.__roulette.locked), await B.evaluate(() => window.__roulette.locked)];
      check(locks.filter((x) => !x).length === 1, `simultaneous claim ${k + 1}: exactly one tab plays`, JSON.stringify(locks));
    }
    // takeover in the middle of a drop
    const [owner, other] = (await A.evaluate(() => window.__roulette.locked)) ? [B, A] : [A, B];
    if ((await phase(owner)) !== 'betting') await runFor(owner, TIMING.MANUAL_DROP_MS + TIMING.RESULT_MS + 200);
    await owner.evaluate(() => document.querySelector('#board [data-bet="straight:9"]')?.click());
    const pre3 = await st(owner);
    if (pre3.settings.mode !== 'manual') await clickCenter(owner, '[data-mode="manual"]');
    await clickCenter(owner, '#spin-btn');
    const drawn3 = await g(owner, () => window.__roulette.phase.outcome);
    await other.evaluate(() => document.querySelector('#tab-lock-btn').click());
    await runFor(other, TIMING.MANUAL_DROP_MS + 200);
    await runFor(owner, TIMING.MANUAL_DROP_MS + 200);
    const saved3 = await g(other, () => JSON.parse(localStorage.getItem('roulette.game.v1')));
    check(saved3.history[0] === drawn3 && saved3.roundsPlayed === pre3.roundsPlayed + 1, 'takeover mid-drop: one outcome, one payout', `${saved3.roundsPlayed} vs ${pre3.roundsPlayed}`);
    check(await owner.isVisible('#tab-lock'), 'takeover mid-drop: previous owner locks');
    // crash of the owner: close without unload, the other tab takes over
    await other.close({ runBeforeUnload: false });
    await owner.click('#tab-lock-btn');
    check(!(await owner.evaluate(() => window.__roulette.locked)), 'after the owner crashes, the remaining tab can take over');
    await ctx.close();

    // --- 7. Mobile layout
    ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, hasTouch: name !== 'firefox' });
    await ctx.clock.install();
    page = await newPage(ctx);
    await page.screenshot({ path: join(shots, `${name}-mobile-start.png`) });
    await startFresh(page);
    check(await page.isVisible('.board.vertical'), 'mobile: vertical table');
    await page.evaluate(() => document.querySelector('#board [data-bet="split:14-17"]').click());
    await page.screenshot({ path: join(shots, `${name}-mobile-table.png`) });
    await clickCenter(page, '#tab-track');
    check(await page.isVisible('.track.vertical') && !(await page.isVisible('#felt')), 'mobile: racetrack tab replaces the table');
    await clickCenter(page, '.sector-buttons [data-call="voisins"]');
    check((await st(page)).layout['corner:25-26-28-29'] === 10, 'mobile: Voisins button places the call bet');
    await page.screenshot({ path: join(shots, `${name}-mobile-racetrack.png`) });
    await clickCenter(page, '[data-mode="manual"]');
    await clickCenter(page, '#spin-btn');
    await runFor(page, TIMING.MANUAL_DROP_MS + 100);
    await page.screenshot({ path: join(shots, `${name}-mobile-result.png`) });
    // Every visible element (fixed bars included) must fit inside the screen width.
    for (const tab of ['#tab-table', '#tab-track']) {
      await clickCenter(page, tab);
      for (const mode of ['live', 'manual']) {
        await page.evaluate((m) => document.querySelector(`[data-mode="${m}"]`)?.click(), mode);
        const bad = await page.evaluate(() => {
          const W = document.documentElement.clientWidth;
          return [...document.querySelectorAll('body *')].filter((e) => {
            const r = e.getBoundingClientRect();
            // .wheel clips its rotating square layers, so their corners never reach the screen edge
            return r.width > 0 && r.height > 0 && r.right > W + 1 && !e.closest('.track-scroll, .felt.scroll-x, .wheel');
          }).map((e) => `${e.tagName}.${e.className}`).slice(0, 5);
        });
        check(bad.length === 0, `mobile ${tab} ${mode}: nothing wider than the screen`, bad.join(', '));
      }
    }
    await ctx.close();

    // --- 8. Reduced motion: ball still shows the number
    ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    await ctx.clock.install();
    page = await newPage(ctx);
    await startFresh(page);
    await clickCenter(page, '[data-mode="manual"]');
    for (let r = 0; r < 3; r++) current.outcomes.push(await manualRound(page, `reduced-motion round ${r + 1}`, { reducedMotion: true }));
    await ctx.close();
  } catch (e) {
    current.failures.push(`exception: ${e.stack}`);
  } finally {
    await browser.close();
  }
  current.seconds = Math.round((Date.now() - t0) / 1000);
  results.push(current);
}

for (const name of which) await scenarios(name, ENGINES[name]);
server.close();

await mkdir(join(ROOT, 'reports'), { recursive: true });
await writeFile(join(ROOT, 'reports', 'e2e.json'), JSON.stringify(results, null, 2));
let failed = 0;
for (const r of results) {
  console.log(`${r.failures.length ? 'FAIL' : 'PASS'}  ${r.browser} ${r.version}: ${r.checks} checks, ${r.failures.length} failures, ${r.outcomes.length} verified rounds, ${r.seconds}s`);
  for (const f of r.failures.slice(0, 25)) console.log(`      - ${f}`);
  failed += r.failures.length;
}
process.exitCode = failed ? 1 : 0;
