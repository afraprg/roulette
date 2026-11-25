// npm run share — start the multiplayer server and expose it through an ngrok HTTPS tunnel.
//
// Uses the ngrok command-line agent you install and log in to yourself; this script never
// reads, prints or stores your ngrok authtoken. If ngrok is missing or not configured it
// explains how to set it up and keeps the table running locally.

import { spawn, spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { createServer } from '../server/server.js';

const PORT = Number(process.env.PORT ?? 8080);
const say = (m = '') => console.log(m);

const SETUP = `
  ngrok is not set up on this computer yet. One-time setup (no admin password needed):

    1. Create a free account at https://dashboard.ngrok.com/signup
    2. Install the agent:   brew install ngrok/ngrok/ngrok
       (or download it from https://ngrok.com/download and put it on your PATH)
    3. Add your authtoken from https://dashboard.ngrok.com/get-started/your-authtoken :
         ngrok config add-authtoken <your-token>
       The token is stored in ngrok's own config file, never in this project.
    4. Run again:           npm run share
`;

function lanAddresses() {
  return Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
}

async function pollApi(tries = 40) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch('http://127.0.0.1:4040/api/tunnels');
      const data = await res.json();
      const t = (data.tunnels ?? []).find((x) => x.public_url?.startsWith('https://'));
      if (t) return t.public_url;
    } catch { /* agent still starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

const app = createServer({ port: PORT, host: process.env.HOST ?? '127.0.0.1', log: (m) => say(`[roulette] ${m}`) });
await app.listen();
say(`\n  Roulette server running on http://localhost:${PORT}  (multiplayer lobby: http://localhost:${PORT}/mp)`);

const hasNgrok = spawnSync('ngrok', ['version'], { stdio: 'ignore' }).status === 0;
if (!hasNgrok) {
  say(SETUP);
  say('  Meanwhile, players on the same Wi-Fi can use (start the server with HOST=0.0.0.0):');
  for (const a of lanAddresses()) say(`    http://${a}:${PORT}/mp`);
  say('\n  Press Ctrl+C to stop.\n');
} else {
  const agent = spawn('ngrok', ['http', String(PORT), '--log', 'stdout', '--log-format', 'logfmt'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let notConfigured = false;
  const watch = (buf) => {
    const s = buf.toString();
    if (/ERR_NGROK_4018|authtoken|ERR_NGROK_105|authentication failed/i.test(s)) notConfigured = true;
  };
  agent.stdout.on('data', watch);
  agent.stderr.on('data', watch);
  agent.on('exit', (code) => {
    if (notConfigured || code) {
      say(notConfigured ? '\n  ngrok needs your authtoken.' : `\n  ngrok stopped (exit ${code}).`);
      say(SETUP);
    }
  });
  const url = await pollApi();
  if (url) {
    app.setPublicUrl(url);
    say(`\n  Public address:  ${url}`);
    say(`  Open ${url}/mp to create a table, then use "Copy invitation link" inside the app.`);
    say('  Friends need nothing installed: they just open the link on a phone or computer.\n  Press Ctrl+C to stop sharing.\n');
  } else if (!notConfigured) {
    say('\n  Could not read the ngrok address from http://127.0.0.1:4040. Is another ngrok agent running?');
  }
  const stop = () => { agent.kill('SIGTERM'); app.close().then(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
