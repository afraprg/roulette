// Statistical and functional validation of the roulette engine.
//
//   node scripts/validate.js [spins=10000000]
//
// Every outcome comes from the game's own spinWheel() (crypto.getRandomValues + rejection
// sampling). Nothing is re-drawn, filtered or tuned: whatever comes out is reported.
// A check is flagged only when p < 0.001; with ~30 checks, a p-value below 0.05 somewhere
// is expected by chance and is reported as-is.
// Writes reports/validation.md and reports/validation.json.

import { writeFileSync, mkdirSync } from 'node:fs';
import { spinWheel, secureRandomInt } from '../src/rng.js';
import { RED_NUMBERS, WHEEL_ORDER } from '../src/wheel.js';
import { BET_CATALOG } from '../src/bets.js';
import { expandAnnounced, NEIGHBOUR_RANGE } from '../src/announced.js';
import { settle } from '../src/payout.js';
import {
  newGame, placeChip, placeAnnounced, closeBets, settleRound, openNextRound, setSetting,
  moneyIsConserved, tableTotal, CHIP_VALUES,
} from '../src/game.js';

const N = Number(process.argv[2] ?? 10_000_000);
const ALPHA = 0.001;
const t0 = Date.now();
const log = (m) => process.stderr.write(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}\n`);

// ---------------------------------------------------------------- math

function gammaln(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const ci of c) ser += ci / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}
function gammaQ(a, x) {
  if (x <= 0) return 1;
  if (x < a + 1) {
    let sum = 1 / a;
    let del = sum;
    for (let n = 1; n < 100000; n++) {
      del *= x / (a + n);
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return Math.max(0, 1 - sum * Math.exp(-x + a * Math.log(x) - gammaln(a)));
  }
  let b = x + 1 - a;
  let c = 1e300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 100000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return Math.exp(-x + a * Math.log(x) - gammaln(a)) * h;
}
const chiP = (chi2, df) => gammaQ(df / 2, chi2 / 2);
function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806
    + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const zP = (z) => erfc(Math.abs(z) / Math.SQRT2);
const pct = (x, d = 4) => `${(x * 100).toFixed(d)}%`;
const fp = (p) => (p < 1e-4 ? p.toExponential(2) : p.toFixed(4));
const chi2Of = (obs, exp) => obs.reduce((s, o, i) => s + (o - exp[i]) ** 2 / exp[i], 0);

const checks = [];
const addCheck = (group, name, p, detail) => checks.push({ group, name, p, pass: p >= ALPHA, detail });
const addExact = (group, name, ok, detail) => checks.push({ group, name, p: null, pass: ok, detail });

// ---------------------------------------------------------------- 1. draw

log(`drawing ${N.toLocaleString('en-US')} spins with spinWheel()`);
const out = new Uint8Array(N);
for (let i = 0; i < N; i++) out[i] = spinWheel();
const drawSeconds = (Date.now() - t0) / 1000;

// ---------------------------------------------------------------- 2. distributions

const counts = new Array(37).fill(0);
for (let i = 0; i < N; i++) counts[out[i]]++;
const E = N / 37;
const numChi2 = chi2Of(counts, counts.map(() => E));
addCheck('Distribution', 'Each number 1/37 (chi-square, 36 df)', chiP(numChi2, 36), `χ² = ${numChi2.toFixed(2)}`);
// Kolmogorov-style: largest standardized deviation of any single number (Bonferroni over 37)
const zMax = Math.max(...counts.map((c) => Math.abs(c - E) / Math.sqrt(E * (36 / 37))));
addCheck('Distribution', 'No single number stands out (max |z|, Bonferroni ×37)', Math.min(1, 37 * zP(zMax)), `max |z| = ${zMax.toFixed(2)}`);

const groupOf = (pred) => counts.reduce((s, c, n) => s + (pred(n) ? c : 0), 0);
const props = {
  red: [groupOf((n) => RED_NUMBERS.has(n)), 18 / 37],
  black: [groupOf((n) => n > 0 && !RED_NUMBERS.has(n)), 18 / 37],
  green: [counts[0], 1 / 37],
  odd: [groupOf((n) => n % 2 === 1), 18 / 37],
  even: [groupOf((n) => n > 0 && n % 2 === 0), 18 / 37],
  low: [groupOf((n) => n >= 1 && n <= 18), 18 / 37],
  high: [groupOf((n) => n >= 19), 18 / 37],
};
const propRows = Object.entries(props).map(([k, [obs, p]]) => {
  const z = (obs / N - p) / Math.sqrt((p * (1 - p)) / N);
  return { k, observed: obs / N, expected: p, z, p: zP(z) };
});
const triChi = (a, b) => chi2Of([props[a][0], props[b][0], props.green[0]], [N * 18 / 37, N * 18 / 37, N / 37]);
addCheck('Distribution', 'Red / black / green (chi-square, 2 df)', chiP(triChi('red', 'black'), 2), `χ² = ${triChi('red', 'black').toFixed(3)}`);
addCheck('Distribution', 'Odd / even / zero (chi-square, 2 df)', chiP(triChi('odd', 'even'), 2), `χ² = ${triChi('odd', 'even').toFixed(3)}`);
addCheck('Distribution', 'Low / high / zero (chi-square, 2 df)', chiP(triChi('low', 'high'), 2), `χ² = ${triChi('low', 'high').toFixed(3)}`);
const dozenObs = [1, 2, 3].map((d) => groupOf((n) => n > 0 && Math.ceil(n / 12) === d));
const colObs = [1, 2, 3].map((c) => groupOf((n) => n > 0 && ((n - 1) % 3) + 1 === c));
const dz = chi2Of([...dozenObs, counts[0]], [N * 12 / 37, N * 12 / 37, N * 12 / 37, N / 37]);
const cz = chi2Of([...colObs, counts[0]], [N * 12 / 37, N * 12 / 37, N * 12 / 37, N / 37]);
addCheck('Distribution', 'Dozens and zero (chi-square, 3 df)', chiP(dz, 3), `χ² = ${dz.toFixed(3)}`);
addCheck('Distribution', 'Columns and zero (chi-square, 3 df)', chiP(cz, 3), `χ² = ${cz.toFixed(3)}`);
// Wheel sectors (physical bias would show here): 37 pockets in arcs of ~1/4 wheel
const arcs = [0, 1, 2, 3].map((q) => WHEEL_ORDER.filter((_, i) => Math.floor((i * 4) / 37) === q));
const arcObs = arcs.map((a) => a.reduce((s, n) => s + counts[n], 0));
const arcChi = chi2Of(arcObs, arcs.map((a) => (N * a.length) / 37));
addCheck('Distribution', 'Wheel quarters (chi-square, 3 df)', chiP(arcChi, 3), `χ² = ${arcChi.toFixed(3)}`);
log('distributions done');

// ---------------------------------------------------------------- 3. independence

function contingency(lag) {
  const t = new Float64Array(37 * 37);
  for (let i = lag; i < N; i++) t[out[i - lag] * 37 + out[i]]++;
  const rows = new Array(37).fill(0);
  const cols = new Array(37).fill(0);
  for (let a = 0; a < 37; a++) for (let b = 0; b < 37; b++) { rows[a] += t[a * 37 + b]; cols[b] += t[a * 37 + b]; }
  const M = N - lag;
  let x2 = 0;
  for (let a = 0; a < 37; a++) for (let b = 0; b < 37; b++) { const e = (rows[a] * cols[b]) / M; x2 += (t[a * 37 + b] - e) ** 2 / e; }
  return x2;
}
for (const lag of [1, 2]) {
  const x2 = contingency(lag);
  addCheck('Independence', `Number vs number ${lag} spin${lag > 1 ? 's' : ''} earlier (37×37 table, 1296 df)`, chiP(x2, 1296), `χ² = ${x2.toFixed(1)}`);
}
let mean = 0;
for (let i = 0; i < N; i++) mean += out[i];
mean /= N;
let varSum = 0;
for (let i = 0; i < N; i++) varSum += (out[i] - mean) ** 2;
const autocorr = [];
for (let lag = 1; lag <= 10; lag++) {
  let s = 0;
  for (let i = lag; i < N; i++) s += (out[i] - mean) * (out[i - lag] - mean);
  const r = s / varSum;
  autocorr.push({ lag, r, z: r * Math.sqrt(N), p: zP(r * Math.sqrt(N)) });
}
addCheck('Independence', 'Serial correlation, lags 1–10 (Bonferroni ×10)', Math.min(1, 10 * Math.min(...autocorr.map((a) => a.p))), `max |r| = ${Math.max(...autocorr.map((a) => Math.abs(a.r))).toExponential(2)}`);
function runsTest(pred) {
  let n1 = 0;
  let runs = 1;
  let prev = pred(out[0]);
  if (prev) n1++;
  for (let i = 1; i < N; i++) {
    const v = pred(out[i]);
    if (v) n1++;
    if (v !== prev) runs++;
    prev = v;
  }
  const n2 = N - n1;
  const mu = (2 * n1 * n2) / N + 1;
  const vr = (2 * n1 * n2 * (2 * n1 * n2 - N)) / (N * N * (N - 1));
  return { runs, mu, z: (runs - mu) / Math.sqrt(vr) };
}
const rRed = runsTest((n) => RED_NUMBERS.has(n));
const rOdd = runsTest((n) => n % 2 === 1);
const rLow = runsTest((n) => n >= 1 && n <= 18);
addCheck('Independence', 'Runs test red / not red', zP(rRed.z), `runs ${rRed.runs.toLocaleString('en-US')} vs ${Math.round(rRed.mu).toLocaleString('en-US')}, z = ${rRed.z.toFixed(2)}`);
addCheck('Independence', 'Runs test odd / not odd', zP(rOdd.z), `z = ${rOdd.z.toFixed(2)}`);
addCheck('Independence', 'Runs test low / not low', zP(rLow.z), `z = ${rLow.z.toFixed(2)}`);
log('independence done');

// ---------------------------------------------------------------- 4. streaks and repeats

// Distribution of colour-run lengths. A red run of exactly k (bounded by non-red on both
// sides) has expected count ≈ (N - k - 1) · q · p^k · q with p = 18/37, q = 19/37.
function runLengths(pred) {
  const hist = new Map();
  let len = 0;
  let longest = 0;
  for (let i = 0; i < N; i++) {
    if (pred(out[i])) len++;
    else if (len) { hist.set(len, (hist.get(len) ?? 0) + 1); longest = Math.max(longest, len); len = 0; }
  }
  if (len) { hist.set(len, (hist.get(len) ?? 0) + 1); longest = Math.max(longest, len); }
  return { hist, longest };
}
function runLengthTest(pred, p) {
  const q = 1 - p;
  const { hist, longest } = runLengths(pred);
  const K = 12; // lengths 1..11 and a pooled ≥12 bin
  const obs = [];
  const exp = [];
  for (let k = 1; k < K; k++) { obs.push(hist.get(k) ?? 0); exp.push(N * q * q * p ** k); }
  let tailObs = 0;
  for (const [k, c] of hist) if (k >= K) tailObs += c;
  obs.push(tailObs);
  exp.push(N * q * p ** K); // runs of length ≥ K
  const x2 = chi2Of(obs, exp);
  // Expected longest run ≈ log_{1/p}(N·q) (Schilling)
  const expectedLongest = Math.log(N * q) / Math.log(1 / p);
  return { x2, df: K - 1, longest, expectedLongest, obs, exp };
}
const streakRed = runLengthTest((n) => RED_NUMBERS.has(n), 18 / 37);
const streakBlack = runLengthTest((n) => n > 0 && !RED_NUMBERS.has(n), 18 / 37);
const streakZero = runLengthTest((n) => n === 0, 1 / 37);
addCheck('Streaks', 'Red streak lengths match geometric law (chi-square, 11 df)', chiP(streakRed.x2, streakRed.df), `χ² = ${streakRed.x2.toFixed(2)}, longest ${streakRed.longest} (typical ≈ ${streakRed.expectedLongest.toFixed(1)})`);
addCheck('Streaks', 'Black streak lengths match geometric law (chi-square, 11 df)', chiP(streakBlack.x2, streakBlack.df), `χ² = ${streakBlack.x2.toFixed(2)}, longest ${streakBlack.longest} (typical ≈ ${streakBlack.expectedLongest.toFixed(1)})`);
let rep2 = 0;
let rep3 = 0;
let zeroRep = 0;
for (let i = 1; i < N; i++) {
  if (out[i] === out[i - 1]) {
    rep2++;
    if (out[i] === 0) zeroRep++;
    if (i >= 2 && out[i - 1] === out[i - 2]) rep3++;
  }
}
const pz = (obs, n, p) => { const z = (obs - n * p) / Math.sqrt(n * p * (1 - p)); return { z, p: zP(z) }; };
const r2 = pz(rep2, N - 1, 1 / 37);
const r3 = pz(rep3, N - 2, 1 / 37 ** 2);
addCheck('Streaks', 'Same number twice in a row (1/37)', r2.p, `${rep2.toLocaleString('en-US')} vs ${Math.round((N - 1) / 37).toLocaleString('en-US')} expected, z = ${r2.z.toFixed(2)}`);
addCheck('Streaks', 'Same number three times in a row (1/1369)', r3.p, `${rep3.toLocaleString('en-US')} vs ${Math.round((N - 2) / 1369).toLocaleString('en-US')} expected, z = ${r3.z.toFixed(2)}`);
log('streaks done');

// ---------------------------------------------------------------- 5. house edge, every position and call bet

// The empirical return of a fixed bet over the simulated spins depends only on how often
// each pocket came up, so it is computed exactly from `counts`.
function edgeOf(layout) {
  const back = new Array(37);
  let stake = 0;
  for (const v of Object.values(layout)) stake += v;
  for (let n = 0; n <= 36; n++) { const r = settle(layout, n); back[n] = r.totalWinnings + r.winningStake; }
  let returned = 0;
  let mu = 0;
  let m2 = 0;
  for (let n = 0; n <= 36; n++) { returned += counts[n] * back[n]; mu += back[n] / 37; m2 += back[n] ** 2 / 37; }
  const rtp = returned / (N * stake);
  const exactRtp = mu / stake;
  const se = Math.sqrt((m2 - mu * mu) / N) / stake;
  return { rtp, edge: 1 - rtp, exactEdge: 1 - exactRtp, z: (rtp - exactRtp) / se, se };
}
const typeRows = {};
let exactEdgeErrors = 0;
const allBets = [...BET_CATALOG.values()];
for (const b of allBets) {
  const e = edgeOf({ [b.id]: 1 });
  if (Math.abs(e.exactEdge - 1 / 37) > 1e-12) exactEdgeErrors++;
  (typeRows[b.type] ??= []).push(e);
}
const callBets = [];
for (const k of ['voisins', 'tiers', 'orphelins', 'jeuzero']) callBets.push({ key: k, label: expandAnnounced(k).label, opts: {} });
for (let n = 0; n <= 36; n++) for (let c = NEIGHBOUR_RANGE.min; c <= NEIGHBOUR_RANGE.max; c++) callBets.push({ key: 'neighbours', label: 'Neighbours', opts: { number: n, count: c } });
for (const cb of callBets) {
  const exp = expandAnnounced(cb.key, cb.opts);
  const e = edgeOf(Object.fromEntries(exp.chips.map((c) => [c.betId, c.units])));
  if (Math.abs(e.exactEdge - 1 / 37) > 1e-12) exactEdgeErrors++;
  (typeRows[cb.key === 'neighbours' ? 'neighbours (all 148)' : cb.label] ??= []).push(e);
}
const edgeTable = Object.entries(typeRows).map(([type, rows]) => ({
  type,
  positions: rows.length,
  minEdge: Math.min(...rows.map((r) => r.edge)),
  maxEdge: Math.max(...rows.map((r) => r.edge)),
  meanEdge: rows.reduce((s, r) => s + r.edge, 0) / rows.length,
  maxAbsZ: Math.max(...rows.map((r) => Math.abs(r.z))),
}));
addExact('House edge', `Exact edge is 1/37 for all ${allBets.length} positions and ${callBets.length} call bets`, exactEdgeErrors === 0, `${exactEdgeErrors} deviations`);
const worstZ = Math.max(...edgeTable.map((r) => r.maxAbsZ));
const nTests = allBets.length + callBets.length;
addCheck('House edge', `Simulated edge within sampling error for every position (Bonferroni ×${nTests})`, Math.min(1, nTests * zP(worstZ)), `worst |z| = ${worstZ.toFixed(2)}`);
log('house edge done');

// ---------------------------------------------------------------- 6. game engine: payouts and balances

const ids = allBets.map((b) => b.id);
const callKeys = ['voisins', 'tiers', 'orphelins', 'jeuzero', 'neighbours'];
let state = newGame();
let bankrolls = 1;
let handle = 0;
let net = 0;
let netSq = 0;
let payoutErrors = 0;
let conservationFailures = 0;
let doubleSettle = 0;
let negative = 0;
let covHits = 0;
let covExp = 0;
let callRounds = 0;
let rideOffRounds = 0;
const richPoor = [new Array(37).fill(0), new Array(37).fill(0)];
for (let i = 0; i < N; i++) {
  if (secureRandomInt(50) === 0) state = setSetting(state, 'ride', !state.settings.ride);
  const chips = 1 + secureRandomInt(3);
  for (let k = 0; k < chips; k++) {
    const affordable = CHIP_VALUES.filter((v) => v <= state.balance);
    if (!affordable.length) break;
    const v = affordable[secureRandomInt(affordable.length)];
    if (secureRandomInt(8) === 0) {
      const key = callKeys[secureRandomInt(callKeys.length)];
      try {
        state = placeAnnounced(state, key, v, key === 'neighbours' ? { number: secureRandomInt(37), count: 1 + secureRandomInt(4) } : {});
        callRounds++;
      } catch { /* not affordable: skipped, like a player would */ }
    } else {
      state = placeChip(state, ids[secureRandomInt(ids.length)], v);
    }
  }
  const n = out[i];
  const covered = new Set(Object.keys(state.layout).flatMap((id) => BET_CATALOG.get(id).numbers));
  covExp += covered.size / 37;
  if (covered.has(n)) covHits++;
  richPoor[state.balance + tableTotal(state) >= 100 ? 0 : 1][n]++;
  const closed = closeBets(state, n);
  const settled = settleRound(closed);
  if (settleRound(settled) !== settled) doubleSettle++;
  let check = 0;
  for (const [id, amt] of Object.entries(closed.layout)) {
    const nums = BET_CATALOG.get(id).numbers;
    check += nums.includes(n) ? amt * (36 / nums.length - 1) : -amt; // rulebook formula
  }
  if (check !== settled.lastResult.net) payoutErrors++;
  if (!settled.lastResult.rode) rideOffRounds++;
  if (!moneyIsConserved(settled)) conservationFailures++;
  if (settled.balance < 0) negative++;
  handle += settled.lastResult.totalStake;
  net += settled.lastResult.net;
  netSq += settled.lastResult.net ** 2;
  state = openNextRound(settled);
  if (secureRandomInt(3) === 0 && tableTotal(state) > 0) state = { ...state, balance: state.balance + tableTotal(state), layout: {}, chipLog: [] };
  if (state.balance + tableTotal(state) === 0) { state = newGame(); bankrolls++; }
  if (i % 2_000_000 === 0 && i) log(`engine ${i.toLocaleString('en-US')} rounds`);
}
const engineEdge = -net / handle;
const engineSE = Math.sqrt(netSq) / handle;
const engineZ = (engineEdge - 1 / 37) / engineSE;
addCheck('Game engine', 'Edge through the real engine ≈ 2.70%', zP(engineZ), `${pct(engineEdge, 3)} ± ${pct(1.96 * engineSE, 3)} (95% CI), z = ${engineZ.toFixed(2)}`);
addExact('Game engine', 'Every round re-computed independently (36/k − 1)', payoutErrors === 0, `${payoutErrors} errors in ${N.toLocaleString('en-US')} rounds`);
addExact('Game engine', 'Money conserved and never negative', conservationFailures === 0 && negative === 0, `${conservationFailures} failures, ${negative} negative balances`);
addExact('Game engine', 'Settling twice never pays twice', doubleSettle === 0, `${doubleSettle} failures`);
const covZ = (covHits - covExp) / Math.sqrt(covExp * (1 - covExp / N));
addCheck('No manipulation', 'Outcomes ignore what the player covers', zP(covZ), `hit rate z = ${covZ.toFixed(2)}`);
const rpTot = richPoor[0].map((v, j) => v + richPoor[1][j]);
const nr = richPoor[0].reduce((a, b) => a + b, 0);
const npo = richPoor[1].reduce((a, b) => a + b, 0);
let rpx = 0;
for (let j = 0; j < 37; j++) {
  const er = (rpTot[j] * nr) / N;
  const ep = (rpTot[j] * npo) / N;
  if (er) rpx += (richPoor[0][j] - er) ** 2 / er;
  if (ep) rpx += (richPoor[1][j] - ep) ** 2 / ep;
}
addCheck('No manipulation', 'Outcomes ignore the balance (above vs below €100, 36 df)', chiP(rpx, 36), `χ² = ${rpx.toFixed(2)}`);
log('engine done');

// ---------------------------------------------------------------- report

const flagged = checks.filter((c) => !c.pass);
const summary = {
  spins: N, generatedAt: new Date().toISOString(), node: process.version, seconds: (Date.now() - t0) / 1000, drawSeconds, alpha: ALPHA,
  counts, proportions: propRows, autocorr, streaks: { red: streakRed, black: streakBlack, zero: { longest: streakZero.longest } },
  repeats: { twice: rep2, thrice: rep3, zeroTwice: zeroRep }, edgeTable,
  engine: { rounds: N, bankrolls, handle, net, edge: engineEdge, se: engineSE, callRounds, rideOffRounds },
  checks,
};
const L = [];
L.push('# Roulette validation report', '');
L.push(`${N.toLocaleString('en-US')} spins drawn with the game's \`spinWheel()\` (crypto.getRandomValues + rejection sampling) on Node ${process.version}, ${summary.generatedAt}. Run time ${summary.seconds.toFixed(0)} s.`);
L.push(`A check is flagged only when p < ${ALPHA}. Outcomes were never re-drawn or adjusted; all p-values are reported as they came out.`, '');
L.push(`**Result: ${checks.length - flagged.length} of ${checks.length} checks passed${flagged.length ? `; flagged: ${flagged.map((f) => f.name).join('; ')}` : ''}.**`, '');
L.push('| Group | Check | p-value | Result | Detail |', '|---|---|---:|---|---|');
for (const c of checks) L.push(`| ${c.group} | ${c.name} | ${c.p === null ? 'exact' : fp(c.p)} | ${c.pass ? 'PASS' : 'FLAG'} | ${c.detail} |`);
L.push('', '## Proportions', '', '| Outcome | Observed | Expected | z |', '|---|---:|---:|---:|');
for (const r of propRows) L.push(`| ${r.k} | ${pct(r.observed)} | ${pct(r.expected)} | ${r.z.toFixed(2)} |`);
L.push('', '## Number distribution', '', '| Number | Count | vs N/37 |', '|---:|---:|---:|');
counts.forEach((c, n) => L.push(`| ${n} | ${c.toLocaleString('en-US')} | ${(((c - E) / E) * 100).toFixed(3)}% |`));
L.push('', '## Serial correlation', '', autocorr.map((a) => `lag ${a.lag}: r = ${a.r.toExponential(2)} (p = ${fp(a.p)})`).join('  \n'));
L.push('', '## Streaks', '');
L.push(`Longest red streak ${streakRed.longest}, longest black streak ${streakBlack.longest} (typical longest for ${N.toLocaleString('en-US')} spins ≈ ${streakRed.expectedLongest.toFixed(1)}). Longest run of zeros: ${streakZero.longest}.`);
L.push(`Same number twice in a row: ${rep2.toLocaleString('en-US')}; three times: ${rep3.toLocaleString('en-US')}; zero twice in a row: ${zeroRep.toLocaleString('en-US')}.`, '');
L.push('| Red streak length | Observed | Expected |', '|---:|---:|---:|');
streakRed.obs.forEach((o, i) => L.push(`| ${i + 1 < 12 ? i + 1 : '≥12'} | ${o.toLocaleString('en-US')} | ${Math.round(streakRed.exp[i]).toLocaleString('en-US')} |`));
L.push('', '## House edge (theory 1/37 = 2.7027%)', '', '| Bet type | Positions | Mean simulated edge | Range | Worst |z| |', '|---|---:|---:|---|---:|');
for (const r of edgeTable) L.push(`| ${r.type} | ${r.positions} | ${pct(r.meanEdge, 3)} | ${pct(r.minEdge, 2)} … ${pct(r.maxEdge, 2)} | ${r.maxAbsZ.toFixed(2)} |`);
L.push('', `Engine: ${N.toLocaleString('en-US')} rounds by a random player (${bankrolls.toLocaleString('en-US')} bankrolls of €100, ${callRounds.toLocaleString('en-US')} call bets, ${rideOffRounds.toLocaleString('en-US')} rounds with ride off): handle €${handle.toLocaleString('en-US')}, player net €${net.toLocaleString('en-US')}, edge ${pct(engineEdge, 3)} ± ${pct(1.96 * engineSE, 3)}.`);

mkdirSync(new URL('../reports/', import.meta.url), { recursive: true });
writeFileSync(new URL('../reports/validation.json', import.meta.url), JSON.stringify(summary, null, 2));
writeFileSync(new URL('../reports/validation.md', import.meta.url), `${L.join('\n')}\n`);
console.log(`Validated ${N.toLocaleString('en-US')} spins in ${summary.seconds.toFixed(0)} s: ${checks.length - flagged.length}/${checks.length} checks passed`);
for (const c of checks) console.log(`${c.pass ? 'PASS' : 'FLAG'}  [${c.group}] ${c.name}: p=${c.p === null ? 'exact' : fp(c.p)}  ${c.detail}`);
process.exitCode = flagged.length ? 1 : 0;
