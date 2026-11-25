// Multiplayer end-to-end test in real browser engines.
//
//   node scripts/mp-e2e.js [chromium,webkit]
//
// Several isolated browser contexts (= different people, desktop and phone) sit at one
// table served by the real server. Uses real mouse clicks, drags, right-clicks and touch
// long-presses, and checks every screen against the server's authoritative state.

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { createServer } from '../server/server.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENGINES = { chromium, firefox, webkit };
const which = (process.argv[2] ?? 'chromium,webkit').split(',');
const SHOTS = join(ROOT, 'reports', 'screens');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
let cur;
const check = (ok, what, detail = '') => { cur.checks++; if (!ok) cur.failures.push(`${what}${detail ? ` — ${detail}` : ''}`); };

const RED = [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36];
const N36 = Array.from({ length: 36 }, (_, i) => i + 1);
const numbersOf = (id) => {
  const [t, a] = id.split(':');
  return { red: RED, black: N36.filter((n) => !RED.includes(n)), odd: N36.filter((n) => n % 2), even: N36.filter((n) => !(n % 2)), low: N36.filter((n) => n <= 18), high: N36.filter((n) => n >= 19) }[t]
    ?? (t === 'dozen' ? N36.filter((n) => Math.ceil(n / 12) === +a) : t === 'column' ? N36.filter((n) => ((n - 1) % 3) + 1 === +a) : a.split('-').map(Number));
};

async function run(name, type) {
  cur = { browser: name, checks: 0, failures: [] };
  const app = createServer({ port: 0, roomOptions: { times: { SPIN_MS: 1800, RESULT_MS: 1500, HOST_GRACE_MS: 1500 } } });
  const port = await app.listen();
  const base = `http://127.0.0.1:${port}`;
  const browser = await type.launch();
  cur.version = browser.version();
  const pages = [];
  const open = async (label, opts) => {
    const ctx = await browser.newContext(opts);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => cur.failures.push(`${label} page error: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|ERR_CONNECTION/.test(m.text())) cur.failures.push(`${label} console: ${m.text()}`); });
    pages.push({ label, page, ctx });
    return page;
  };
  const st = (p) => p.evaluate(() => JSON.parse(JSON.stringify(window.__mp.state)));
  const until = async (p, fn, arg, ms = 8000) => { await p.waitForFunction(fn, arg, { timeout: ms }); };
  const center = async (p, sel) => { const b = await p.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const clickAt = async (p, sel, opts) => { const [x, y] = await center(p, sel); await p.mouse.click(x, y, opts); };
  const server = () => [...app.rooms.values()][0];
  try {
    // ---- 1. Host creates a manual table through the lobby form
    const host = await open('host', { viewport: { width: 1440, height: 1000 } });
    await host.goto(`${base}/mp`);
    await host.fill('#host-name', 'Mo');
    await host.check('input[name="mode"][value="manual"]', { force: true });
    await host.fill('#bet-seconds', '20');
    await host.click('#create-form button[type="submit"]');
    await until(host, () => window.__mp?.state?.players.length === 1);
    const invitePath = new URL(host.url()).pathname;
    check(/^\/t\/[\w-]{20,}$/.test(invitePath), 'host lands on an invitation URL', invitePath);
    const token = await host.evaluate(() => JSON.stringify(localStorage));
    check(!(await host.content()).includes(JSON.parse(token)[Object.keys(JSON.parse(token)).find((k) => k.startsWith('roulette.mp.') && k !== 'roulette.mp.name')]), 'session token is not rendered in the page');

    // ---- 2. Guests join from the link: two desktops and one phone
    const guests = [];
    for (const [label, opts] of [['sara', { viewport: { width: 1280, height: 900 } }], ['alex', { viewport: { width: 1280, height: 900 } }], ['lena-phone', { viewport: { width: 375, height: 812 }, hasTouch: name !== 'firefox', isMobile: name === 'chromium' }]]) {
      const g = await open(label, opts);
      await g.goto(base + invitePath);
      await g.waitForSelector('#join:not([hidden])');
      await g.fill('#join-name', label.split('-')[0].replace(/^./, (c) => c.toUpperCase()));
      await g.click('#join-btn');
      guests.push(g);
    }
    const everyone = [host, ...guests];
    for (const p of everyone) await until(p, () => window.__mp?.state?.players.length === 4);
    const s0 = await st(host);
    check(new Set(s0.players.map((p) => p.color)).size === 4, 'four distinct chip colours');
    check(s0.players.every((p) => p.balance === 100), 'everyone starts with €100');

    // ---- 3. Everyone bets on Red by clicking the same spot
    for (const p of everyone) {
      await p.evaluate(() => document.querySelector('[data-value="5"]').click());
      if (p === guests[2]) await p.locator('#board .bet[data-bet="red"]').tap(); else await clickAt(p, '#board .bet[data-bet="red"]');
    }
    await clickAt(host, '#board .bet[data-bet="red"]');
    await clickAt(host, '#board .bet[data-bet="straight:17"]');
    for (const p of everyone) await until(p, () => window.__mp.state.chips.length === 6);
    for (const p of everyone) {
      const stack = await p.evaluate(() => { const s = document.querySelector('.stack[data-bet="red"]'); return s && { total: s.querySelector('.stack-total').textContent, count: s.querySelector('.stack-badge')?.textContent, mine: s.classList.contains('mine') }; });
      check(stack?.total === '€25' && stack?.count === '4', 'shared Red stack shows total €25 and 4 players on every screen', JSON.stringify(stack));
      check(stack?.mine === true, 'own share is marked (gold ring)');
    }
    await host.screenshot({ path: join(SHOTS, `mp-${name}-desktop-shared.png`) });

    // ---- 4. Right-click removes one of my chips (most recent); others untouched
    const before = server().chips.size;
    await clickAt(host, '.stack[data-bet="red"]', { button: 'right' });
    await until(host, () => window.__mp.state.chips.filter((c) => c.bet === 'red').length === 4); // 5 chips (host had 2) -> 4
    check(server().chips.size === before - 1, 'right-click removed exactly one chip');
    check((await host.textContent('#toast')).includes('Removed your €5 chip from Red'), 'right-click feedback names the denomination', await host.textContent('#toast'));
    const redNow = [...server().chips.values()].filter((c) => c.bet === 'red');
    check(redNow.filter((c) => c.owner === s0.you).length === 1 && redNow.filter((c) => c.owner !== s0.you).length === 3, "only the host's own chip was removed");

    // ---- 5. Drag: move 17 -> 20, drop on the remove area, and a cancelled drop
    const drag = async (p, from, toSel) => {
      const [x, y] = await center(p, `.stack[data-bet="${from}"]`);
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + 12, y + 8, { steps: 3 });
      const [tx, ty] = typeof toSel === 'string' ? await center(p, toSel) : toSel;
      await p.mouse.move(tx, ty, { steps: 8 });
      await p.mouse.up();
    };
    await clickAt(host, '#board .bet[data-bet="straight:17"]');
    await until(host, () => window.__mp.state.chips.filter((c) => c.bet === 'straight:17').length === 2);
    await drag(host, 'straight:17', '#board .bet[data-bet="straight:20"]');
    await until(host, () => window.__mp.state.chips.some((c) => c.bet === 'straight:20'));
    check(server().myChips(server().players.get(s0.you), 'straight:20').length === 1, 'drag moved one chip to 20');
    const snapBefore = JSON.stringify([...server().chips.values()]);
    await drag(host, 'straight:20', [5, 5]); // dropped nowhere valid
    await sleep(400);
    check(JSON.stringify([...server().chips.values()]) === snapBefore, 'an invalid drop leaves every bet unchanged');
    check((await host.textContent('#toast')).includes('cancelled'), 'cancelled drop is announced');
    const [sx, sy] = await center(host, '.stack[data-bet="straight:20"]');
    await host.mouse.move(sx, sy);
    await host.mouse.down();
    await host.mouse.move(sx + 10, sy + 10, { steps: 3 });
    check(await host.isVisible('#dropzone'), 'a marked remove area appears while dragging');
    const [dx, dy] = await center(host, '#dropzone');
    await host.mouse.move(dx, dy, { steps: 8 });
    await host.mouse.up();
    await sleep(500);
    const removed = await host.evaluate(() => !window.__mp.state.chips.some((c) => c.bet === 'straight:20'));
    check(removed, 'dropping on the remove area removed the chip', `toast: ${await host.textContent('#toast')} | under: ${await host.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? e.id || e.className : 'none'; }, [dx, dy])}`);

    // ---- 6. Nobody can touch another player's chips
    const hostChip = [...server().chips.values()].find((c) => c.owner === s0.you);
    const forged = await guests[0].evaluate(async (id) => {
      const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/ws`);
      return 'ok';
    }, hostChip?.id);
    const sara = server().players.get((await st(guests[0])).you);
    const r1 = server().handle(sara.id, { actionId: 'forge-1', round: server().round.id, type: 'remove', chip: hostChip.id });
    const r2 = server().handle(sara.id, { actionId: 'forge-2', round: server().round.id, type: 'move', chip: hostChip.id, to: 'black' });
    check(r1.code === 'not-yours' && r2.code === 'not-yours' && server().chips.get(hostChip.id).bet === hostChip.bet, "another player's chip cannot be removed or moved", `${forged}`);
    const guestStackInteractive = await guests[0].evaluate(() => { const s = [...document.querySelectorAll('.stack')].find((x) => !x.classList.contains('mine')); return s ? getComputedStyle(s).pointerEvents : 'none'; });
    check(guestStackInteractive === 'none', "others' stacks can't be grabbed");

    // ---- 7. Inspector: open from the badge, remove one by denomination
    await guests[0].evaluate(() => document.querySelector('[data-value="1"]').click());
    await clickAt(guests[0], '#board .bet[data-bet="red"]');
    await until(guests[0], () => window.__mp.state.chips.filter((c) => c.bet === 'red').length === 5);
    await clickAt(guests[0], '.stack[data-bet="red"] .stack-badge');
    check(await guests[0].isVisible('#inspector'), 'inspector opens from the stack badge');
    const insp = await guests[0].textContent('#inspector');
    check(/Mo/.test(insp) && /Alex/.test(insp) && /€5/.test(insp) && /€1/.test(insp), 'inspector lists other players and my denominations', insp.replace(/\s+/g, ' ').slice(0, 160));
    await guests[0].click('#insp-mine li:first-child button[aria-label^="Remove one"]');
    await until(guests[0], () => window.__mp.state.chips.filter((c) => c.bet === 'red').length === 4);
    check(true, 'inspector − removed one chip of that denomination');
    await guests[0].keyboard.press('Escape');

    // ---- 8. Phone: long-press opens the sheet; tap places
    const phone = guests[2];
    const [px, py] = await center(phone, '#board .bet[data-bet="red"]');
    if (name !== 'firefox') {
      const cdp = name === 'chromium' ? await phone.context().newCDPSession(phone) : null;
      if (cdp) {
        await phone.evaluate(() => { window.__log = []; for (const t of ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu', 'click', 'touchstart']) document.addEventListener(t, (e) => window.__log.push(`${t}:${e.pointerType ?? ''}:${e.target.className}`), true); });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: px, y: py }] });
        await sleep(700);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await sleep(300);
        check(await phone.isVisible('#inspector'), 'phone: long-press opens the bottom sheet', await phone.evaluate(() => window.__log.join(' | ') + ' || toast=' + document.getElementById('toast').textContent));
        await phone.evaluate(() => document.getElementById('insp-close').click());
      }
    }
    const overflow = await phone.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > document.documentElement.clientWidth + 1 && !e.closest('.track-scroll, .players'); }).length);
    check(overflow === 0, 'phone: nothing wider than the screen', String(overflow));
    await phone.screenshot({ path: join(SHOTS, `mp-${name}-phone-table.png`) });

    // ---- 9. Show only my bets
    await host.click('#mine-only', { force: true });
    const visible = await host.evaluate(() => [...document.querySelectorAll('.stack')].map((s) => s.dataset.bet));
    const myBets = new Set((await st(host)).chips.filter((c) => c.owner === s0.you).map((c) => c.bet));
    check(visible.every((b) => myBets.has(b)), '"Show only my bets" hides other players\' stacks');
    await host.click('#mine-only', { force: true });

    // ---- 10. Ready resets on a bet change; host spins; everyone sees the same result
    await clickAt(guests[1], '#ready-btn');
    await until(guests[1], () => window.__mp.state.me.ready === true);
    await clickAt(guests[1], '#board .bet[data-bet="odd"]');
    await until(guests[1], () => window.__mp.state.me.ready === false);
    check(true, 'changing bets withdrew Ready');
    const frozen = await st(host);
    const layouts = {};
    for (const c of frozen.chips) (layouts[c.owner] ??= {})[c.bet] = ((layouts[c.owner] ?? {})[c.bet] ?? 0) + c.value;
    const totals0 = Object.fromEntries(frozen.players.map((p) => [p.id, p.balance + p.onTable]));
    await clickAt(host, '#spin-btn');
    for (const p of everyone) await until(p, () => window.__mp.state.round.phase === 'result', null, 10000);
    await sleep(300);
    const outs = await Promise.all(everyone.map((p) => p.evaluate(() => ({ n: window.__mp.state.round.outcome, ball: window.__mp.wheel.inspect(), badge: document.getElementById('result-badge').textContent }))));
    const n = outs[0].n;
    check(outs.every((o) => o.n === n && o.badge === String(n) && o.ball.pocket === n && o.ball.seated), 'every screen: same number, banner and ball position', JSON.stringify(outs));
    const settled = await st(host);
    for (const pl of settled.players) {
      let win = 0;
      let lost = 0;
      for (const [bet, stake] of Object.entries(layouts[pl.id] ?? {})) { const nums = numbersOf(bet); if (nums.includes(n)) win += stake * (36 / nums.length - 1); else lost += stake; }
      check(pl.balance + pl.onTable === totals0[pl.id] + win - lost, `${pl.name}: balance exact after settlement`);
    }
    // The end of the round as at a real table: every stack stays while the number is announced,
    // and balances move only when the dealer has paid (times follow SHOW in src/ui/croupier.js).
    const betsAtSpin = [...new Set(frozen.chips.map((c) => c.bet))].sort();
    const hostBefore = frozen.players.find((p) => p.id === frozen.you).balance;
    const early = await Promise.all(everyone.map((p) => p.evaluate(() => [...new Set([...document.querySelectorAll('#stacks .stack[data-bet]')].map((e) => e.dataset.bet))].sort())));
    check(early.every((b) => JSON.stringify(b) === JSON.stringify(betsAtSpin)), 'every screen: all stacks stay after the ball lands', JSON.stringify({ early, betsAtSpin }));
    const heldBal = await host.evaluate(() => Number(document.getElementById('my-balance').dataset.value));
    check(heldBal === hostBefore, 'host balance holds until the dealer pays', `${heldBal} vs ${hostBefore}`);
    await host.screenshot({ path: join(SHOTS, `mp-${name}-desktop-result.png`) });
    await phone.screenshot({ path: join(SHOTS, `mp-${name}-phone-result.png`) });
    await sleep(5200);
    const hostAfter = settled.players.find((p) => p.id === settled.you).balance;
    const late = await host.evaluate(() => ({ bal: Number(document.getElementById('my-balance').dataset.value), bets: [...new Set([...document.querySelectorAll('#stacks .stack[data-bet]')].map((e) => e.dataset.bet))].sort() }));
    const ridingBets = [...new Set(settled.chips.map((c) => c.bet))].sort();
    check(late.bal === hostAfter, 'host balance credited after the payout', `${late.bal} vs ${hostAfter}`);
    check(JSON.stringify(late.bets) === JSON.stringify(ridingBets), 'after the payout only riding stacks remain', JSON.stringify({ late: late.bets, ridingBets }));
    check(server().check() === null, 'server money check after settlement', server().check());

    // ---- 11. Reconnect: reload during betting keeps the seat and chips
    await until(host, () => window.__mp.state.round.phase === 'betting', null, 6000);
    await clickAt(guests[1], '#board .bet[data-bet="straight:7"]');
    await until(guests[1], () => window.__mp.state.chips.some((c) => c.bet === 'straight:7'));
    const alexBefore = await st(guests[1]);
    await guests[1].reload();
    await until(guests[1], () => window.__mp?.state?.you);
    const alexAfter = await st(guests[1]);
    check(alexAfter.you === alexBefore.you && alexAfter.me.balance === alexBefore.me.balance && alexAfter.chips.filter((c) => c.owner === alexAfter.you).length === alexBefore.chips.filter((c) => c.owner === alexBefore.you).length, 'reload restores the same seat, balance and chips');
    // reload during the spin shows the same outcome
    await clickAt(host, '#spin-btn');
    await until(guests[0], () => window.__mp.state.round.phase === 'spinning');
    await guests[0].reload();
    await until(guests[0], () => window.__mp?.state && window.__mp.state.round.phase !== 'betting');
    const after = await st(guests[0]);
    check(after.round.outcome === server().round.outcome, 'reload mid-spin: same outcome');
    for (const p of everyone) await until(p, () => window.__mp.state.round.phase === 'result', null, 10000);

    // ---- 11b. Out of chips on the phone: sheet, "Just watch", reopen, top-up announced to all
    await until(host, () => window.__mp.state.round.phase === 'betting', null, 8000);
    const lenaId = (await st(phone)).you;
    {
      const srv = server();
      const pl = srv.players.get(lenaId);
      for (const c of [...srv.chips.values()]) if (c.owner === lenaId) { srv.chips.delete(c.id); pl.balance += c.value; }
      pl.totalNet -= pl.balance; // lose everything (keeps the books consistent)
      pl.balance = 0;
      srv.changed();
    }
    await until(phone, () => window.__mp.state.me.outOfChips === true);
    check(await phone.isVisible('#topup'), 'phone: out-of-chips sheet appears');
    await phone.screenshot({ path: join(SHOTS, `mp-${name}-phone-out-of-chips.png`) });
    await phone.locator('#topup-later').tap();
    check(!(await phone.isVisible('#topup')) && (await phone.isVisible('#topup-open')), '"Just watch for now" hides the sheet and leaves a button to get chips');
    await phone.locator('#topup-open').tap();
    await phone.locator('#topup-btn').tap();
    await until(phone, () => window.__mp.state.me.balance === 100 && window.__mp.state.me.received === 200);
    check(!(await phone.isVisible('#topup')), 'sheet closes after the top-up');
    await until(host, () => /Lena took €100 more chips/.test(document.getElementById('toast').textContent), null, 5000);
    check(true, 'the table is told about the top-up');
    const lenaRow = await host.evaluate((id) => window.__mp.state.players.find((p) => p.id === id), lenaId);
    check(lenaRow.received === 200 && lenaRow.total === lenaRow.balance + lenaRow.onTable - 200, 'received and result are tracked separately', JSON.stringify(lenaRow));
    check(server().check() === null, 'money check after top-up', server().check());

    // ---- 11c. Host restarts the table through the settings dialog
    await clickAt(guests[1], '#board .bet[data-bet="black"]');
    await host.click('#settings-btn');
    await host.click('#restart-open');
    await host.click('#restart-dialog button[value="restart"]');
    for (const p of everyone) await until(p, () => window.__mp.state.history.length === 0 && window.__mp.state.chips.length === 0 && window.__mp.state.players.every((x) => x.balance === 100 && x.received === 100), null, 8000);
    check(true, 'restart: every player back to €100, no chips, no history');
    await until(guests[0], () => /restarted the table/.test(document.getElementById('toast').textContent), null, 5000);
    check(true, 'restart is announced to the other players');
    check(server().check() === null, 'money check after restart', server().check());

    // ---- 12. Host leaves abruptly: the host role passes on and the table keeps going
    await until(guests[0], () => window.__mp.state.round.phase === 'betting', null, 6000);
    await pages[0].ctx.close();
    await until(guests[0], () => { const s = window.__mp.state; return s.room.hostId !== s.players[0].id; }, null, 6000);
    const s12 = await st(guests[0]);
    const newHost = s12.players.find((p) => p.host);
    check(newHost && newHost.name === 'Sara', 'host passes to the longest-seated connected player', newHost?.name);
    check(await guests[0].isVisible('#spin-btn'), 'new host gets the Spin button');
    await clickAt(guests[0], '#spin-btn');
    for (const p of guests) await until(p, () => window.__mp.state.round.phase === 'result', null, 10000);
    check(server().check() === null, 'server money check at the end', server().check());
  } catch (e) {
    cur.failures.push(`exception: ${e.stack?.split('\n').slice(0, 3).join(' | ')}`);
    for (const { label, page } of pages) {
      try {
        const info = await page.evaluate(() => ({ screens: ['lobby', 'join', 'notice', 'table'].filter((id) => !document.getElementById(id).hidden), notice: document.getElementById('notice-title')?.textContent, bets: document.querySelectorAll('#board .bet').length, w: innerWidth }));
        cur.failures.push(`  ${label}: ${JSON.stringify(info)}`);
        await page.screenshot({ path: join(SHOTS, `debug-${name}-${label}.png`) });
      } catch { /* page closed */ }
    }
  } finally {
    await browser.close();
    await app.close();
  }
  results.push(cur);
}

await mkdir(SHOTS, { recursive: true });
for (const name of which) {
  try { await run(name, ENGINES[name]); } catch (e) { results.push({ browser: name, checks: 0, failures: [`could not run: ${e.message.split('\n')[0]}`] }); }
}
await writeFile(join(ROOT, 'reports', 'mp-e2e.json'), JSON.stringify(results, null, 2));
let failed = 0;
for (const r of results) {
  console.log(`${r.failures.length ? 'FAIL' : 'PASS'}  ${r.browser} ${r.version ?? ''}: ${r.checks} checks, ${r.failures.length} failures`);
  for (const f of r.failures) console.log(`      - ${f}`);
  failed += r.failures.length;
}
process.exitCode = failed ? 1 : 0;
