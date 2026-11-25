# European Roulette: final audit and implementation report

## 1. What was built

The game is client-side only: no backend, no database, no login, no real money.

| Feature | Where | How it works |
|---|---|---|
| Fixed €100 start | `src/game.js`, start screen | Every new game, including after New game or going bankrupt, starts with exactly €100. The €2–€5,000 picker is gone. A saved game can be continued. |
| Racetrack call bets | `src/announced.js`, `src/ui/racetrack.js` | Voisins du Zéro (9 chips), Tiers du Cylindre (6), Orphelins (5), Jeu Zéro (4), and any number with 1–4 neighbours each side. Each is placed as its rulebook pattern of ordinary layout chips, so the payouts and the 2.70% edge are unchanged. A call bet is placed all-or-nothing and undone as one action. |
| Live dealer and Manual spin | `src/dealer.js` | **Live:** "Place your bets" for at least 10 s, ball launched with bets still open, "No more bets" at a random 4–12 s. **Manual:** the table waits for Spin. Modes can only be switched while betting is open and no ball is in play. |
| Keep winning bets on the table | `src/game.js` (`settings.ride`) | On: winning stakes stay on the layout. Off: they come back with the winnings. Same money either way. |
| Responsive layouts | `styles.css`, `src/ui/app.js` | Desktop: table plus racetrack. Phone: vertical table, Table / Racetrack tabs, sector buttons, fixed bottom bar. |

## 2. Audit findings and fixes

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | Two tabs on the same saved game each ran a dealer and overwrote each other's save, so a round could be played or paid twice | **High** | One tab owns the table. Every save and every state change first checks ownership, and a tab that lost it stops and shows "This game is open in another tab". The check reads the current owner, not the event value, so simultaneous claims leave exactly one owner. |
| 2 | An edited save's Undo log could refund more than was staked, creating money | Medium (self-cheat) | `restore()` rejects any save whose Undo entries exceed the chips on each bet, plus invalid history or settings. |
| 3 | `:has()` CSS selectors fail silently in older Firefox and Safari | Low | Replaced with plain classes. |
| 4 | On a 375 px phone in live mode, the dealer status text widened the fixed control bar past the screen and hid the €50 chip | Medium (visual) | Fixed the flex layout. The browser tests now check that nothing is wider than the screen, in both tabs and both modes. |
| 5 | Tab-hidden pause, reload mid-drop and crash recovery | — | Verified working; no change needed. |
| RNG | `crypto.getRandomValues` with rejection sampling (no modulo bias), no input from game state | — | **No flaw found; not modified.** |

## 3. Automated tests

**Unit tests: `npm test`, 64 tests, all pass.**
- **Every bet × every number:** an independent rebuild of all 157 layout positions from grid geometry, settled against every number 0–36 at 5 stake sizes. Expected payouts come from the rulebook rule 36 ÷ k − 1, where k is the number of numbers covered. 29,045 checks.
- **Racetrack:** all 152 call bets (4 sector bets + 37 numbers × 4 neighbour counts) × 5 chip values × 37 numbers, against chip patterns written out from the rulebook (28,120 checks). Every pair of sector bets placed together settles as the sum of its parts.
- **Rulebook constants:** wheel order, colours, and zero handling (no La Partage or En Prison).
- **Dealer:** mode switching in every phase (allowed only while betting is open), spam-clicking Spin, one outcome per round.
- **Recovery:** closing the browser during the drop or the result, in live and manual mode: no second outcome and exactly one payout.
- **Multi-tab lock:** simulated races with storage events arriving reordered, an outdated tab trying to save, ownership handed back, an owner crashing, and an outdated dealer firing after a takeover.
- **Ball position:** 20,000 simulated drops all end on the drawn number.

**Browser tests: `npm run e2e`, with Playwright, real mouse clicks and a fake clock.**

| Engine | Version | Checks | Failures | Fully verified rounds |
|---|---|---:|---:|---:|
| Chromium | 159.0.8154.6 | 599 | 0 | 43 |
| WebKit (Safari engine) | 27.2 | 599 | 0 | 43 |
| Firefox | 1572 build | not run | — | — |

What each verified round checks:
- the ball's resting pocket, the drawn number, the result banner and the history all agree;
- the net is re-computed independently, and the balance is credited correctly with keep-winners on and off;
- money is conserved and the round is settled exactly once;
- the outcome is saved before the animation starts.

The browser runs also cover:
- every bet type placed by a real mouse click on its exact line or corner, and all racetrack sectors and neighbours;
- live-mode switching refused during last bets, the drop and the result;
- refreshing the page mid-drop, and closing the tab mid-drop;
- two tabs taking over 10 times simultaneously (exactly one tab plays each time), a takeover mid-drop (one outcome, one payout), and recovery after the owner tab crashes;
- the phone layout at 375×812;
- reduced-motion mode.

Screenshots are in `reports/screens/`.

**Firefox:** Playwright's Firefox build exits on this Mac (macOS 27.2.1) with "Could not find profile folder" before any page loads, wherever the profile is placed and with the sandbox off. Fixing that would need system changes, which were out of scope. Firefox is therefore covered only by code review: no `:has()`, and standard ES modules, `<dialog>`, `aspect-ratio`, `clip-path` and `crypto.getRandomValues`.

## 4. Statistical validation: 10,000,000 spins

`npm run validate` took 112 s. All p-values are as drawn; nothing was re-drawn or tuned. A check is flagged only below p = 0.001. **Result: 26 of 26 passed.** Full tables are in `reports/validation.md`.

| Area | Result |
|---|---|
| Each number 1/37 | χ² = 37.81 (36 df), p = 0.39. The most deviant single number has z = 3.19, Bonferroni p = 0.053. |
| Red / black / green | 48.636% / 48.657% / 2.707% (expected 48.649 / 48.649 / 2.703); p = 0.53 |
| Odd / even | 48.651% / 48.642%; p = 0.65 |
| Low / high | 48.637% / 48.656%; p = 0.56 |
| Dozens / columns / wheel quarters | p = 0.80 / **0.015** / 0.52 |
| Independence | Lag-1 and lag-2 37×37 tables: p = 0.40 and 0.10. Serial correlation lags 1–10: max \|r\| = 5.9e-4. Runs tests for red, odd and low: p = 0.13, 0.91, 0.17. |
| Streaks | Red and black streak lengths follow the geometric law (p = 0.61, 0.47). Longest red streak 21, black 22; about 21.4 is typical for 10M spins. |
| Repeats | Same number twice in a row: 270,027 vs 270,270 expected. Three times: 7,382 vs 7,305. |
| House edge | Exactly 1/37 for all 157 positions and 152 call bets. Simulated edges by type average 2.57%–2.74%, all within sampling error (worst \|z\| = 3.19 over 309 bets, p = 0.44 after correction). |
| Game engine | 10M rounds by a random player (2.3M call bets, 4.4M rounds with keep-winners off). Edge 2.527% ± 0.202%, z = −1.70, p = 0.09. |
| Payouts and balance | 0 payout errors in 10M independently recomputed rounds; 0 money-conservation failures; 0 negative balances; 0 double payouts. |
| No manipulation | Outcomes don't follow the numbers the player covers (p = 0.34) or the player's balance (p = 0.53). |

**Notes on the low values:**
- The columns test (p = 0.015) and the most-deviant-number test (p = 0.053) are the lowest of 26 tests. With 26 tests, one or two values under 0.05 are expected by chance.
- The 1M-spin run and the 200k smoke run showed no column effect.
- The engine edge of 2.53% is 1.7 standard errors from 2.70%. Its large error bar comes from the high-variance straight-up and split bets the random player makes.
- None of these was adjusted.

## 5. Remaining limitations

- **Firefox** was not tested in a real engine, because Playwright's Firefox won't start on this macOS version.
- **Real phones and real Safari** were not tested. WebKit with touch at 375×812 was tested instead.
- **The video review** of real casino play was frame sampling with no audio.
- **No table limits** apply besides the player's balance. The racetrack offers the standard call bets but not every regional variant (e.g. "Final" bets).
- **Statistics can't prove randomness.** They can only fail to detect bias. Fairness rests on the browser's CSPRNG and the rejection sampling, which are reviewed and tested.
- **The save lives in localStorage,** so a player can edit their own save. Edits are consistency-checked but can't be prevented without a server.
- **Pausing while hidden:** live mode pauses betting while the tab is hidden, which a real table wouldn't do. A ball already dropping always finishes.
- **The small phone wheel** (134 px) has small numbers. The history strip and the full-screen wheel during the drop are readable.

---

## 6. Multiplayer (version 3)

Approved design: one shared table per room, server-authoritative, chip stacks per spot
(“option C”: one stack, player-coloured ring, player count, gold ring on your own share,
details on demand). See `MULTIPLAYER.md` for setup and architecture.

### What was built
- `server/room.js`: rooms in memory — rounds, host-configurable betting time (10–60 s, default
  20) and player limit (≤ 10), live countdown or host-only manual spin, Ready (reset by any bet
  change, host may start early when all connected players are ready), one draw per round with
  the unchanged `spinWheel()`, per-player settlement with the unchanged `settle()`, per-player
  “keep winning bets”, join-mid-spin waits for the next betting phase, leave/disconnect/host
  hand-over, and housekeeping.
- `server/server.js`: static files (allow-listed paths only) + one WebSocket endpoint (`ws`
  library), private session tokens separate from invitation ids, one live connection per seat,
  input validation, 4 KB message cap, rate limit, security headers (CSP, no-referrer).
- `scripts/share.js` (`npm run share`): server + ngrok tunnel, public invitation URL shown in
  the app, setup instructions when ngrok is missing; never touches the authtoken.
- Client (`mp.html`, `src/mp/`): lobby, join page, shared table with live players list,
  synchronized countdown and wheel, option-C stacks, “Show only my bets”, right-click remove with
  denomination feedback, drag-to-move and drag-to-remove area (desktop), long-press sheet and
  “Move to…” (phone), stack inspector, My bets list with keyboard support, per-player results.

### Tests (all passing)

| Suite | Result |
|---|---|
| `npm test` (all unit + integration, incl. single-player regression) | 89 / 89, three consecutive runs |
| Room logic (`tests/room.test.js`) | 17 tests: ownership, atomic moves, duplicates, deadline at the last millisecond, stale rounds, exactly-once settlement, Ready reset, host start/spin rights, join mid-spin, disconnect payouts, host hand-over, leave, repeat/undo, 10-player random play with money conservation after every action |
| Real server + WebSocket clients (`tests/mp-integration.test.js`) | 2, 4, 6 and 10 players × 4 rounds with up to 120 ms random latency each way: simultaneous bets on the same spots, duplicate messages, remove/move inside shared stacks, attempts on other players' chips (refused, server state verified), identical number and history on every client, every payout re-computed independently; reconnection in betting/spinning/result; second tab replaces the first; host disconnect → hand-over; live deadline (bet 150 ms before accepted, after refused); malformed/oversized messages |
| Browsers (`scripts/mp-e2e.js`) | Chromium 40 checks, WebKit 39 checks, 0 failures: 4 people (3 desktop, 1 phone) via real clicks; shared stack totals and counts on every screen; right-click removal; drag-move; invalid drop leaves bets unchanged; drop-to-remove area; foreign chips not grabbable; inspector; phone long-press sheet (Chromium); no phone overflow; “Show only my bets”; Ready reset; same number, banner and ball position on every screen; exact balances; reload during betting and spin; host leaves → hand-over |
| Single-player regression | `scripts/e2e.js`: Chromium and WebKit 599 checks each, 0 failures. `src/rng.js`, `bets.js`, `payout.js`, `wheel.js`, `announced.js`, `game.js`, `dealer.js` unchanged (git diff empty); 1M-spin re-check 26/26 |

### Bugs found and fixed during testing
- An oversized WebSocket frame raised an unhandled error on the server → connection-level error handler.
- Drop on the remove area was read after the area was hidden → read the target first.
- Clicking a stack's player badge started a drag and placed a chip → badge excluded from dragging.
- A phone long-press also fired `contextmenu` (which removes a chip on desktop) → ignored for touch.
- The click that follows lifting the finger closed the long-press sheet immediately → ignored for 700 ms.
- Touch “hover” tooltip stayed on screen after a tap → no hover tooltip on touch.
- The client re-sent its create/join message after receiving its session (loop) → separate “remember for reconnect”.

### Limitations
- **ngrok not verified end-to-end here**: ngrok is not installed on this computer and needs your
  account/authtoken. The tunnel path (HTTPS + `wss://` on the same host, `X-Forwarded-Proto`)
  is implemented and documented; run `npm run share` after the one-time setup to try it.
- Firefox could not be launched by Playwright on this macOS version (see section 3); WebKit's
  long-press was not automated (Chromium's was).
- State lives in server memory: restarting the server ends all tables (by design, no database).
- The host may switch modes or settings only while betting is open; players who leave and come
  back with the link start a fresh seat with €100.

---

## 7. Production-readiness review (version 3.1)

### Fixed (no visual redesign)
| Finding | Severity | Fix |
|---|---|---|
| A connection lost after "join"/"create" reached the server but before the reply caused the retry to make a **second seat** (or second table); on a full table the player could not get in | High | Create/join carry a random attempt key; a retry returns the original seat. Covered by the network test |
| No WebSocket origin check (another website could open sockets from a visitor's browser) | Medium | Same-host / `PUBLIC_URL` origin check |
| No per-address connection cap or table-creation limit | Medium | 30 sockets per address, 10 tables per address per hour, 1,000 sockets total |
| Every action broadcast a full snapshot to every player (bursts multiplied traffic) | Medium | Snapshots coalesced every 40 ms; chips capped at 150 per player (snapshot ≤ ~104 KB) |
| Phones that lock or background a tab could keep a dead socket open | Medium | Reconnect on `visibilitychange` / `online` / `pageshow` / focus, ping with 4 s timeout replaces dead sockets |
| On slow mobile networks a tap showed nothing until the server answered | UX friction | Chips appear at once as “pending” and are withdrawn with a message if refused |
| Moving or removing a whole stack needed the inspector | UX friction | Shift-drag acts on all your chips on that spot |
| The stack badge was hard to hit on desktop; enlarging it then stole taps on narrow phone spots | UX friction | Slightly larger desktop hit area; badge ignores taps on the phone layout (long-press opens details) |
| Unseated sockets could stay open forever | Low | Closed after 10 minutes |

### Verification
| Check | Result |
|---|---|
| `npm test` (97 tests: rules, payouts, single player, room logic, integration, security, network) | 97 / 97 |
| Network test: 6 players, 150–350 ms latency each way, connections cut every 0.8–3.3 s, 5 rounds | 4 consecutive passes (11–55 cuts per run): one number per round on every client, no duplicate chips from re-sent actions, money conserved, all clients converge |
| Security test | origin refusal, per-address caps, table-creation limit, token isolation, invitation URL contents, no file leaks or traversal, snapshot coalescing, memory (200 × 10 players at the chip cap ≈ 108 MB) |
| Resilience browsers (`scripts/mp-resilience-e2e.js`) | Chromium 12 / WebKit 10 checks pass: HTTPS tunnel with `wss://`, invitation URL is the public HTTPS address without token, cross-site socket refused, pending chip visible at once, Shift-drag, phone offline during a round catches up, frozen tab (Chromium) catches up |
| Multiplayer browsers (`scripts/mp-e2e.js`) | Chromium 40 / WebKit 39 checks pass |
| Single-player browsers | Chromium / WebKit 599 checks each |
| **Live ngrok tunnel** (`scripts/ngrok-check.js`) | Real public HTTPS address; Chromium desktop, WebKit phone and Chromium phone seated through it; two rounds; same number on every device; click → confirmed chip 98–173 ms |
| Validated engine | `src/rng.js`, `bets.js`, `payout.js`, `wheel.js`, `announced.js`, `game.js`, `dealer.js` unchanged |

### Limitations
- The live ngrok test ran three browsers on this computer through the public internet; it did not use separate physical devices or mobile networks, and no real iPhone/Android or Safari app was available. Mobile networks were simulated (latency, drops, offline, frozen tab).
- Firefox still cannot be launched by Playwright on this macOS version.
- ngrok's free plan may show its own one-time notice page to first-time visitors.
- Server memory is the only store: restarting the server ends every table.

### Approved and built (version 3.2)
- **Out of chips:** in-place “Get €100 more chips” (panel on desktop, bottom sheet on phones, “Just watch for now”), only when a player has nothing in hand or on the table; host can disable top-ups; announced to the table.
- **Separate totals:** per player *received* (start + top-ups) and *result* (chips now − received); the server's money check now verifies `balance + on table = received + net` and `received = €100 + top-ups × €100`.
- **Host restart:** confirmed, only while betting is open; chips returned, everyone to €100, totals and history cleared, a new round id so anything sent before the restart is refused as stale.

Tests: 3 new room tests (top-up rules, host switch, restart incl. stale-message refusal); multiplayer browser test extended with the phone out-of-chips sheet, “Just watch”, reopen, top-up announcement, received/result tracking and a restart through the settings dialog (Chromium 49 checks, WebKit 48, 0 failures). Full suite 100/100; single-player 599/599 per engine; resilience suite passes; live ngrok check passes again (105–158 ms). Validated engine files unchanged.
