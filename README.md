# European Roulette

A single-zero European roulette table with virtual chips and a fixed €100 starting balance:
no sign-up, no database, no real money. Single player runs entirely in the browser; the
optional multiplayer mode adds a tiny Node.js server so friends can share one table
(see [MULTIPLAYER.md](MULTIPLAYER.md)).

## Run

Any static file server works (ES modules need http, not `file://`):

```bash
python3 -m http.server 5173
```

Then open http://localhost:5173.

Multiplayer (needs Node.js 20+):

```bash
npm install
npm run serve        # http://localhost:8080 (single player) and /mp (play with friends)
npm run share        # same, plus a public ngrok link for friends anywhere
```

## Play

- **Start:** every new game starts with €100. A saved game on the device can be continued.
- **Chip tray:** your balance is shown as stacks of chips in the dock (a full stack is €20, worth
  more once you hold a lot), and the selected chip shows how many of it you can still place.
- **Bets:** pick a chip (€1–€50) and click the layout: numbers, lines (splits, streets), corners,
  six lines, trios, first four, dozens, columns and even-money bets.
- **Racetrack:** Voisins du Zéro, Tiers du Cylindre, Orphelins, Jeu Zéro, and any number with
  1–4 neighbours each side. Each call bet is placed as its standard pattern of layout chips.
- **Live dealer mode:** "Place your bets" for at least 10 s, the ball is launched while bets are
  still open, and "No more bets" is called at a random moment 4–12 s later.
- **Manual spin mode:** the table waits for you to press Spin.
- **Keep winning bets on the table:** on, winning stakes ride the next spin (casino style);
  off, they come back to your balance with the winnings.
- **End of a round:** as at a real table, every chip stays on the layout while the number is
  announced. The dealer then sweeps the losing chips into the float (the chip stacks around
  the wheel, one stack per colour), takes each payout from it and sets it beside its winning
  stake, and pushes the money to your balance; the balance moves when it arrives. Winning
  stakes that ride stay on the table. The next round opens 7 s after the ball lands.
- **Sound:** chip, ball and result sounds are synthesized in the browser (no audio files). The
  speaker button in the top bar mutes them; the choice is remembered on the device.
- **Layouts:** large windows show the table and the racetrack together; laptop-height windows,
  phones and phones on their side show them behind two tabs. Animations are skipped when the
  system asks for reduced motion.

## Test and validate

```bash
npm test             # unit tests: rules, payouts, every bet × every pocket, racetrack, dealer, recovery, tab lock
npm run e2e          # Playwright: real browsers, mouse clicks, many rounds (npm i; npx playwright install)
npm run validate     # 10,000,000-spin statistical validation → reports/validation.md
npm run test:mp      # multiplayer room logic + real-server integration (2–10 players)
npm run e2e:mp       # multiplayer in real browsers
```

## Code layout

| File | Responsibility |
|---|---|
| `src/wheel.js` | Pocket order, colours, neighbours |
| `src/rng.js` | `crypto.getRandomValues` + rejection sampling; `spinWheel()` |
| `src/bets.js` | All 157 layout bets and their payouts |
| `src/announced.js` | Racetrack call bets as patterns of layout bets |
| `src/payout.js` | Settlement of a layout against a number |
| `src/game.js` | Pure game state: balance, layout, settings, exactly-once settlement |
| `src/dealer.js` | Round timing: live dealer and manual spin |
| `src/storage.js` | localStorage persistence and the one-tab-at-a-time lock |
| `src/ui/` | Board and racetrack geometry, SVG wheel (`wheelView.js`), sounds (`sound.js`), the dealer's sweep and payout (`croupier.js`), the float by the wheel (`bank.js`), small effects (`fx.js`), DOM wiring |
| `styles.css` | Design system and the four layouts (desktop, tablet, phone, phone landscape) |
| `scripts/validate.js` | Statistical validation |
| `scripts/e2e.js` | Cross-browser end-to-end tests |
| `server/room.js` | Multiplayer table: rounds, chips, balances, settlement (server-authoritative) |
| `server/server.js` | Static files + WebSocket endpoint, sessions, validation, rate limits |
| `scripts/share.js` | `npm run share`: server + ngrok tunnel |
| `mp.html`, `mp.css`, `src/mp/` | Multiplayer lobby, join page and shared table |
| `scripts/mp-e2e.js` | Multiplayer browser tests |
| `scripts/screens.js` | Design-review screenshots of every layout → `reports/redesign/` (`npm run screens -- <label>`) |

See `REPORT.md` for the audit, test results, statistics and limitations.
