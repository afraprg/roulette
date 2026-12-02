# European Roulette

A single-zero European roulette table in the browser, with virtual chips and a €100 starting
balance. There are no accounts, no database and no real money. You can play alone (it all runs
in the browser) or open a private table and share a link so up to 10 friends can play at the
same wheel from their own phones or computers.

![The roulette table: wheel, betting layout, your bets and the chip tray](docs/screenshots/table.png)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/result.png" alt="End of a round: the winning number is announced and the bets are settled"></td>
    <td width="50%"><img src="docs/screenshots/racetrack.png" alt="The racetrack: call bets and neighbour bets"></td>
  </tr>
  <tr>
    <td align="center">End of a round</td>
    <td align="center">Racetrack: Voisins, Tiers, Orphelins, Zéro and neighbours</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/multiplayer.png" alt="A multiplayer table with six players"></td>
    <td width="50%"><img src="docs/screenshots/lobby.png" alt="The lobby where you open a private table"></td>
  </tr>
  <tr>
    <td align="center">Playing with friends: six players at one table</td>
    <td align="center">Opening a private table</td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/phone.png" alt="The game on a phone" width="300"><br>
  On a phone
</p>

## Features

- **All the bets of a real table:** straight up, splits, streets, corners, six lines, trios,
  first four, dozens, columns and even-money bets (157 layout bets in all).
- **Racetrack:** Voisins du Zéro, Tiers du Cylindre, Orphelins, Jeu Zéro, and any number with
  1–4 neighbours on each side.
- **Two ways to play a round:** *Live dealer* (a betting countdown, then "No more bets" while the
  ball is spinning) or *Manual spin* (the wheel waits until you press Spin).
- **Like a real table:** chips stay on the layout while the number is announced, the dealer
  sweeps the losing chips and pays the winners, and winning bets can stay on for the next spin.
- **Fair draw:** numbers come from `crypto.getRandomValues` with rejection sampling, and a
  10,000,000-spin statistical check is included.
- **Sound** made in the browser (no audio files), and a mute button.
- **Works on any screen:** desktop, laptop, tablet, and phones held upright or sideways.
- **Multiplayer:** a private table for up to 10 people, each with their own €100 in chips, one
  shared wheel and countdown. The server decides every result, so nobody can cheat from the
  browser. Friends only need the link; they install nothing.

## Install

You need:

- [Git](https://git-scm.com/downloads)
- [Node.js](https://nodejs.org/) **20 or newer** (check with `node -v`)

Then:

```bash
git clone https://github.com/afraprg/roulette.git
```

```bash
cd roulette
```

```bash
npm install
```

## Play alone

```bash
npm run serve
```

Open http://localhost:8080 and press **Start a new game with €100**. Stop the server with `Ctrl+C`.

The single-player game is just static files, so any web server works too, for example
`python3 -m http.server 5173` and then http://localhost:5173. (Opening `index.html` directly
from disk does not work, because the browser blocks JavaScript modules on `file://`.)

## Play with friends on the same Wi-Fi

```bash
HOST=0.0.0.0 npm run serve
```

Open http://localhost:8080/mp, type your name and press **Create table**. Friends on the same
network open `http://<your-computer's-ip>:8080/mp` (on a Mac, find your IP under
System Settings → Wi-Fi → Details), or use **Invite** inside the app to copy the link.

## Play with friends anywhere (ngrok)

[ngrok](https://ngrok.com) gives your computer a public HTTPS address for as long as the game
is running, so friends anywhere in the world can join. The free plan is enough.

### 1. Create an ngrok account

Sign up for free at https://dashboard.ngrok.com/signup.

### 2. Install the ngrok agent

| System | Command |
|---|---|
| macOS | `brew install ngrok/ngrok/ngrok` |
| Windows | `winget install ngrok -s msstore` (or `choco install ngrok`) |
| Linux | `snap install ngrok` |

Or download it from https://ngrok.com/download and put it on your `PATH`. Check that it
works:

```bash
ngrok version
```

### 3. Get your authtoken

1. Log in to the ngrok dashboard.
2. In the left menu, open **Getting Started → Your Authtoken**
   (direct link: https://dashboard.ngrok.com/get-started/your-authtoken).
3. Press **Copy** next to the token. It is a long string of letters and numbers.

### 4. Give the token to ngrok (once per computer)

```bash
ngrok config add-authtoken YOUR_TOKEN_HERE
```

This saves the token in ngrok's own settings file on your computer
(`~/Library/Application Support/ngrok/ngrok.yml` on macOS, `~/.config/ngrok/ngrok.yml` on Linux,
`%HOMEPATH%\AppData\Local\ngrok\ngrok.yml` on Windows). The game never reads, prints or stores
it, and it is never part of this repository. To check that it was saved:

```bash
ngrok config check
```

### 5. Start the game with a public link

```bash
npm run share
```

This starts the game server and the ngrok tunnel together and prints something like:

```text
  Public address:  https://a1b2-203-0-113-7.ngrok-free.app
  Open https://a1b2-203-0-113-7.ngrok-free.app/mp to create a table, then use "Copy invitation link" inside the app.
```

Open that `/mp` address, enter your name, press **Create table**, then press **Invite** and send
the link to your friends. They open it on a phone or computer and pick a name; that's all.
The link works until you press `Ctrl+C`. Each time you run `npm run share` you get a new address
(unless you have a fixed ngrok domain).

The first time a friend opens a free-plan ngrok link, ngrok shows its own notice page
("You are about to visit…"). They press **Visit Site** once and the table opens.

### Other ways to use the token

- **Without saving it:** ngrok also reads the token from an environment variable, so this works
  for one run only:

  ```bash
  NGROK_AUTHTOKEN=YOUR_TOKEN_HERE npm run share
  ```

- **Running ngrok yourself:** start the tunnel in one terminal, then the server in another,
  passing the address ngrok shows next to *Forwarding*:

  ```bash
  ngrok http 8080
  ```

  ```bash
  PUBLIC_URL=https://a1b2-203-0-113-7.ngrok-free.app npm run serve
  ```

### Keep your token private

Your authtoken lets anyone open tunnels on your ngrok account. Never put it in a file in this
project, a commit, an issue or a screenshot. If it ever leaks, open
https://dashboard.ngrok.com/get-started/your-authtoken and press **Reset Authtoken**, then run
step 4 again with the new one.

### Troubleshooting

| What you see | What to do |
|---|---|
| `ngrok is not set up on this computer yet` | ngrok is not installed or not on your `PATH`: do step 2. The game keeps running locally meanwhile. |
| `ngrok needs your authtoken` or `ERR_NGROK_4018` | Do steps 3 and 4. |
| `ERR_NGROK_108` (only one agent session) | The free plan allows one ngrok agent at a time. Close the other ngrok window, or stop it with `pkill ngrok`, and try again. |
| `Could not read the ngrok address from http://127.0.0.1:4040` | Another ngrok agent is already using that port. Stop it and run `npm run share` again. |
| Port 8080 is already in use | Pick another port: `PORT=3000 npm run share`. |

To test a live tunnel end to end (three browsers join through the public address and play two
rounds): `npm run check:ngrok`.

More about how multiplayer works (rounds, moving and removing chips, top-ups, restarting the
table, security limits): [MULTIPLAYER.md](MULTIPLAYER.md).

## How to play

- **Start:** every new game starts with €100. A saved game on the device can be continued.
- **Chips:** pick a chip (€1–€50) in the tray at the bottom, then click or tap the table to bet.
  Your balance is shown as stacks of chips, and the selected chip shows how many you can still
  place.
- **Undo / Clear / Repeat:** take back the last chip, clear all bets, or place last round's bets
  again.
- **Live dealer:** "Place your bets" for at least 10 s; the ball is launched while bets are still
  open, and "No more bets" is called at a random moment 4–12 s later.
- **Manual spin:** place your bets and press **Spin**.
- **Keep winning bets on the table:** on, winning stakes ride the next spin (casino style); off,
  they come back to your balance with the winnings.
- **Racetrack:** tap a number to bet it with its neighbours (set how many with − / +), or tap a
  sector for the whole call bet.
- **Sound:** the speaker button in the top bar mutes it; the choice is remembered.

## Tests

```bash
npm test             # unit tests: rules, payouts, every bet × every pocket, racetrack, dealer, multiplayer
npm run validate     # 10,000,000-spin statistical validation → reports/validation.md
npm run test:mp      # multiplayer room logic + a real server with 2–10 players
```

Browser tests use Playwright (installed by `npm install`; download its browsers once with
`npx playwright install`):

```bash
npm run e2e              # single player in Chromium, Firefox and WebKit, many rounds
npm run e2e:mp           # several people at one table
npm run e2e:resilience   # HTTPS tunnel, cross-site refusal, offline phone, frozen tab
npm run screens -- name  # screenshots of every layout → reports/redesign/
```

See [REPORT.md](REPORT.md) for the audit, test results, statistics and limitations.

## Project layout

| File | Responsibility |
|---|---|
| `index.html`, `styles.css` | Single-player page and the design for every screen size |
| `src/wheel.js` | Pocket order, colours, neighbours |
| `src/rng.js` | `crypto.getRandomValues` + rejection sampling; `spinWheel()` |
| `src/bets.js` | All 157 layout bets and their payouts |
| `src/announced.js` | Racetrack call bets as patterns of layout bets |
| `src/payout.js` | Settlement of a layout against a number |
| `src/game.js` | Game state: balance, layout, settings, exactly-once settlement |
| `src/dealer.js` | Round timing: live dealer and manual spin |
| `src/storage.js` | Saving to the browser and the one-tab-at-a-time lock |
| `src/ui/` | Board and racetrack, SVG wheel, sounds, the dealer's sweep and payout, chip tray |
| `mp.html`, `mp.css`, `src/mp/` | Multiplayer lobby, join page and shared table |
| `server/server.js` | Static files + WebSocket endpoint, sessions, validation, rate limits |
| `server/room.js` | Multiplayer table: rounds, chips, balances, settlement |
| `scripts/share.js` | `npm run share`: server + ngrok tunnel |
| `scripts/` | Statistical validation, browser tests, screenshots |
| `tests/` | Unit and integration tests (`node --test`) |

## Disclaimer

This is a free game for entertainment only. It is not gambling and offers no real-money
gambling:

- The chips are virtual and have **no monetary value**. They cannot be bought, sold, traded,
  exchanged or cashed out, and nothing of value can be won.
- Playing gives no skill or advantage at real-money roulette. In real roulette the house always
  has an edge (2.7% on a single-zero wheel).
- Do not use this game to settle real bets. If you host a table for others, you are responsible
  for following the laws where you and your players live.
- Intended for adults (18+, or the legal age in your country).

If gambling is causing you problems, help is available, for example at
[BeGambleAware](https://www.begambleaware.org) (UK), [1-800-GAMBLER](https://www.1800gambler.net)
(US) or [Gambling Therapy](https://www.gamblingtherapy.org) (worldwide).

## License

[MIT](LICENSE) © 2026 Mostafa Hosseini. You may use, copy, change and share this code, including
for commercial use, as long as the copyright notice and license are kept. It comes with no
warranty.
