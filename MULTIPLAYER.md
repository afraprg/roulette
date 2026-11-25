# Multiplayer: play with friends

A private table for up to 10 people, each with their own €100 in virtual chips, sharing one
wheel, one countdown and one result. No accounts, no database, no real money.

## Start a table on your computer

Requirements: Node.js 20 or newer.

```bash
npm install
npm run serve
```

Open http://localhost:8080/mp, enter your name, pick the betting time (10–60 s, default 20),
the maximum number of players (up to 10) and who spins (live dealer countdown, or manual where
only the host presses Spin), then **Create table**.

## Invite friends anywhere with ngrok

`npm run share` starts the same server and an ngrok HTTPS tunnel, then shows the public
address. The invitation link inside the app (**Copy invitation link**) uses it automatically.

One-time ngrok setup (no administrator password needed):

1. Create a free account at https://dashboard.ngrok.com/signup
2. Install the agent: `brew install ngrok/ngrok/ngrok` (or download from https://ngrok.com/download)
3. Add your authtoken: `ngrok config add-authtoken <your-token>`
   (stored in ngrok's own config file — never in this project, never printed by the app)
4. `npm run share`

Then open the printed `https://….ngrok-free.app/mp` address, create a table and share the link.
Friends just open it on a phone or computer: nothing to install. WebSockets run over the same
HTTPS tunnel (`wss://`).

The first time a friend opens an ngrok free-plan link in a browser, ngrok may show its own
notice page ("You are about to visit…"); they tap **Visit Site** once and the table opens.

To check a live tunnel end to end (three browsers through the public address, two rounds):
`npm run check:ngrok`.

Without ngrok, `npm run share` explains the setup and keeps running locally. Players on the
same Wi-Fi can join if you start it with `HOST=0.0.0.0 npm run share`.

## How a round works

1. **Betting** — everyone places chips during the shared countdown (or until the host spins in
   manual mode). The host can start early when every connected player has pressed **I'm ready**;
   changing your bets withdraws your Ready.
2. **No more bets** — the server closes betting for everyone at its own deadline and draws one
   number with the validated `spinWheel()`.
3. **Spin** — every screen animates the same drop to the same pocket.
4. **Result** — the server settles each player independently, exactly once. Winning bets stay
   on the table if you keep "Keep my winning bets on the table" on.

## Running out of chips, totals and restarting

- **Out of chips** (nothing in hand, nothing on the table): a panel (a bottom sheet on phones)
  offers **Get €100 more chips**, free and virtual, without leaving the table. "Just watch for
  now" hides it and leaves a **Get €100 chips** button in the bar. The whole table is told
  ("Lena took €100 more chips (2nd time)"). The host can switch top-ups off in Table settings.
- **Totals kept apart:** every player shows *received* (the €100 start plus top-ups) and
  *result* (chips now − received), so top-ups never hide losses. Your result is also in the header.
- **Restart the table** (host, Table settings → Restart table…, confirmed; only while betting is
  open): chips on the table go back to their owners, everyone returns to €100, totals and history
  are cleared, players keep their seats. Everyone is told.

## Your chips

| | Desktop | Phone |
|---|---|---|
| Place | click a spot | tap a spot |
| Remove one chip | right-click your chip (or the spot); drag it onto the red **Drop here to remove** area | long-press → − |
| Move | drag your chip to another spot (valid spots light up green) | long-press → **Move to…** → tap the new spot |
| Move or remove your whole stack | Shift-drag | long-press → Move to… / Remove all mine |
| See who bet on a spot | hover it, or click the number badge on the stack | long-press |
| Without gestures | **My bets** list (−€5, Remove), keyboard: Tab · Enter adds · Delete removes | same |

A dropped chip that lands nowhere valid (or Escape) cancels the move — the bet stays as it was.
Other players' chips never react to anything you do. **Show only my bets** hides everyone else's.

## Architecture

```
browser ──HTTPS/WSS──▶ ngrok ──▶ node server/server.js  (static files + /ws)
                                      └─ Room objects in memory (server/room.js)
```

- **Server-authoritative.** The server owns the deadline, the draw, every chip, every balance
  and every payout. Browsers send requests and render the server's state.
- **Validated actions.** Each action carries an action id (duplicates replay the first reply),
  the round id (stale messages are refused) and is checked against the server's deadline
  clock, the player's balance and chip ownership. Moves are atomic.
- **Identifiers.** The invitation id (in the link) is separate from each player's private
  session token (kept on their device, never sent to anyone else). Both are 128+ bit random.
- **Reconnection.** Reloading or losing the connection puts a player back in their seat with
  their balance and chips. Disconnected players' bets stay and are settled. The host role
  passes to the longest-seated connected player after 15 s away. One seat = one live tab.
- **Housekeeping.** Rooms close 10 minutes after the last player leaves; idle seats without
  chips are freed after 10 minutes. Messages are size-capped and rate-limited.
- **Unchanged rules.** Multiplayer reuses `src/rng.js`, `src/bets.js`, `src/payout.js` and
  `src/announced.js` without modification. Single player (`/`) works as before.

## Running it in public: limits and protections

| Protection | Setting |
|---|---|
| WebSocket origin check | only pages from the same host (or `PUBLIC_URL`) may connect |
| Connections | 1,000 total, 30 per address (real address from ngrok's `X-Forwarded-For`, trusted only from the local agent) |
| Tables | 200 at once, 10 new tables per address per hour (the host computer itself is exempt) |
| Messages | 4 KB max, 60 per 2 s per connection; snapshots coalesced (≤ 25 per second per table) |
| Memory | ≤ 150 chips per player; a full server (200 tables × 10 players at the cap) ≈ 110 MB |
| Idle | sockets that never join close after 10 min; empty tables after 10 min; idle seats after 10 min |
| Sessions | invitation id ≠ session token; tokens only ever sent to their owner; retried create/join reuse the same seat |
| Files | only `index.html`, `mp.html`, the CSS and `src/` are served; CSP, no-referrer, no framing |

## Tests

```bash
npm run test:mp     # room logic + real-server integration (2, 4, 6, 10 players, latency)
npm run e2e:mp      # browsers: several people at one table (Chromium, WebKit)
npm run e2e:resilience  # HTTPS tunnel, cross-site refusal, offline phone, frozen tab, pending chips
npm run check:ngrok     # live public tunnel (needs ngrok logged in)
npm test            # everything, including the single-player regression suite
```
