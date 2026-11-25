// Captures a fixed set of screenshots of the running game (single player and multiplayer,
// desktop / tablet / phone portrait / phone landscape) for design review.
//
//   node scripts/screens.js <label>      -> reports/redesign/<label>-*.png

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from '../server/server.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const label = process.argv[2] ?? 'shot';
const only = process.argv[3] ? new RegExp(process.argv[3]) : null;
const OUT = join(ROOT, 'reports', 'redesign');
await mkdir(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = createServer({ port: 0 });
const port = await app.listen();
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const shot = async (page, name, opts = {}) => {
  if (only && !only.test(name)) return;
  await sleep(700); // let CSS transitions (real time, not the fake clock) finish
  await page.screenshot({ path: join(OUT, `${label}-${name}.png`), ...opts });
  console.log(`  ${label}-${name}.png`);
};
const click = (page, sel) => page.evaluate((s) => document.querySelector(s)?.click(), sel);
const bet = (page, id) => click(page, `#board .bet[data-bet="${id}"]`);

const BETS = ['straight:17', 'straight:17', 'split:14-17', 'corner:26-27-29-30', 'red', 'red', 'dozen:2', 'street:7-8-9', 'straight:0'];

async function single(name, viewport, { touch = false, extra = async () => {} } = {}) {
  const ctx = await browser.newContext({ viewport, hasTouch: touch, deviceScaleFactor: 2 });
  await ctx.clock.install();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`  [${name}] page error: ${e.message}`));
  await page.goto(base);
  await page.waitForSelector('#start-screen:not([hidden])');
  await ctx.clock.runFor(600);
  if (name === 'sp-desktop') await shot(page, 'sp-start');
  if (name === 'sp-mobile') await shot(page, 'sp-mobile-start');
  await click(page, '#start-btn');
  await page.waitForSelector('#game-screen:not([hidden])');
  await click(page, '[data-mode="manual"]');
  await click(page, '[data-value="5"]');
  for (const b of BETS) await bet(page, b);
  await click(page, '[data-value="1"]');
  await click(page, '.track-sector.sector-tiers');
  await ctx.clock.runFor(900);
  await shot(page, `${name}-betting`);
  await extra(page, ctx);
  await click(page, '#spin-btn');
  await ctx.clock.runFor(2300);
  await shot(page, `${name}-spin`);
  await ctx.clock.runFor(2400);
  await ctx.clock.runFor(900);
  await shot(page, `${name}-result`);
  await ctx.close();
}

async function multi() {
  const mk = async (viewport, touch = false) => {
    const ctx = await browser.newContext({ viewport, hasTouch: touch, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log(`  [mp] page error: ${e.message}`));
    return page;
  };
  const host = await mk({ width: 1440, height: 900 });
  await host.goto(`${base}/mp`);
  await host.waitForSelector('#lobby:not([hidden])');
  await host.fill('#host-name', 'Mo');
  await sleep(300);
  await shot(host, 'mp-lobby');
  await host.check('input[name="mode"][value="manual"]', { force: true });
  await host.click('#create-form button[type="submit"]');
  await host.waitForFunction(() => window.__mp?.state?.players.length === 1);
  const invite = await host.evaluate(() => window.__mp.state.room.invite);

  const phone = await mk({ width: 390, height: 844 }, true);
  await phone.goto(`${base}/t/${invite}`);
  await phone.waitForSelector('#join:not([hidden])');
  await phone.fill('#join-name', 'Lena');
  await sleep(300);
  await shot(phone, 'mp-mobile-join');
  await phone.click('#join-btn');

  // Scripted players
  const plans = { Sara: [['red', 5], ['straight:17', 1], ['straight:0', 5]], Alex: [['red', 25], ['corner:26-27-29-30', 10]], Omar: [['straight:17', 5], ['dozen:2', 10]], Kai: [['odd', 25], ['red', 1]] };
  const bots = [];
  for (const [name, plan] of Object.entries(plans)) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    let placed = false;
    let n = 0;
    ws.onopen = () => ws.send(JSON.stringify({ type: 'join', invite, name }));
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type !== 'state' || placed || m.round.phase !== 'betting' || m.me.waiting) return;
      placed = true;
      for (const [b, v] of plan) ws.send(JSON.stringify({ type: 'act', action: { type: 'place', actionId: `${name}${++n}`, round: m.round.id, bet: b, value: v } }));
      if (name !== 'Omar') ws.send(JSON.stringify({ type: 'act', action: { type: 'ready', actionId: `${name}r`, round: m.round.id, on: true } }));
    };
    bots.push(ws);
  }
  await host.waitForFunction(() => window.__mp.state.players.length === 6);
  await click(host, '[data-value="5"]');
  for (const b of ['red', 'red', 'straight:17', 'split:14-17']) { await bet(host, b); await sleep(60); }
  await phone.waitForFunction(() => window.__mp?.state?.players.length === 6);
  await click(phone, '[data-value="5"]');
  for (const b of ['red', 'dozen:2']) { await bet(phone, b); await sleep(60); }
  await sleep(900);
  await shot(host, 'mp-desktop-betting');
  await shot(phone, 'mp-mobile-betting');
  await click(host, '#spin-btn');
  await sleep(2600);
  await shot(host, 'mp-desktop-spin');
  await host.waitForFunction(() => window.__mp.state.round.phase === 'result', null, { timeout: 15000 });
  await sleep(1200);
  await shot(host, 'mp-desktop-result');
  await shot(phone, 'mp-mobile-result');
  for (const b of bots) b.close();
}

try {
  if (!only || only.test('sp-desktop') || only.test('sp-start')) await single('sp-desktop', { width: 1440, height: 900 });
  if (!only || only.test('sp-laptop')) {
    await single('sp-laptop', { width: 1280, height: 720 }, {
      extra: async (page, ctx) => {
        await click(page, '#tab-track');
        await ctx.clock.runFor(300);
        await shot(page, 'sp-laptop-racetrack');
        await click(page, '#tab-table');
      },
    });
  }
  if (!only || only.test('sp-tall')) {
    await single('sp-tall', { width: 1728, height: 1080 }, {
      extra: async (page, ctx) => {
        // live dealer: let the countdown run a little so the dealer box shows it
        await click(page, '[data-mode="live"]');
        await ctx.clock.runFor(4000);
        await shot(page, 'sp-tall-live');
        await click(page, '[data-mode="manual"]');
      },
    });
  }
  if (!only || only.test('sp-tablet')) await single('sp-tablet', { width: 820, height: 1180 }, { touch: true });
  if (!only || only.test('sp-mobile')) {
    await single('sp-mobile', { width: 390, height: 844 }, {
      touch: true,
      extra: async (page, ctx) => {
        await click(page, '#tab-track');
        await ctx.clock.runFor(300);
        await shot(page, 'sp-mobile-racetrack');
        await click(page, '#tab-table');
      },
    });
  }
  if (!only || only.test('sp-landscape')) await single('sp-landscape', { width: 844, height: 390 }, { touch: true });
  if (!only || /mp/.test(only.source)) await multi();
} finally {
  await browser.close();
  await app.close();
}
