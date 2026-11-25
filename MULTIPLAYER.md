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

## Your chips

| | Desktop | Phone |
|---|---|---|
| Place | click a spot | tap a spot |
| Remove one chip | right-click your chip (or the spot); drag it onto the red **Drop here to remove** area | long-press → − |
| Move | drag your chip to another spot (valid spots light up green) | long-press → **Move to…** → tap the new spot |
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

## Tests

```bash
npm run test:mp     # room logic + real-server integration (2, 4, 6, 10 players, latency)
npm run e2e:mp      # browsers: several people at one table (Chromium, WebKit)
npm test            # everything, including the single-player regression suite
```
