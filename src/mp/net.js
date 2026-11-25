// Multiplayer connection: one WebSocket, automatic reconnection, server-clock sync,
// and request/ack tracking. The server is the source of truth; this only relays.

const ACK_TIMEOUT_MS = 8000;

export function randomId(bytes = 12) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createConnection({ onState, onSession, onError, onStatus, onPreview }) {
  let ws = null;
  let attempt = 0;
  let wantOpen = true;
  let hello = null; // message to (re)send after every connect: create / join / resume
  let offset = 0; // serverNow - Date.now()
  let bestRtt = Infinity;
  let lastVersion = -1;
  let pingTimer = null;
  let retryTimer = null;
  let pongTimer = null;
  const pending = new Map(); // actionId -> { resolve, timer }
  const queue = [];

  function url() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}/ws`;
  }

  function open() {
    onStatus('connecting');
    ws = new WebSocket(url());
    ws.onopen = () => {
      attempt = 0;
      onStatus('open');
      if (hello) raw(hello);
      while (queue.length) raw(queue.shift());
      ping();
      clearInterval(pingTimer);
      pingTimer = setInterval(ping, 15000);
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      switch (m.type) {
        case 'state':
          if (m.version <= lastVersion) return; // never apply an older view over a newer one
          lastVersion = m.version;
          if (!Number.isFinite(bestRtt)) offset = m.serverNow - Date.now();
          onState(m);
          break;
        case 'session':
          lastVersion = -1;
          onSession(m);
          break;
        case 'ack': {
          const p = pending.get(m.actionId);
          if (p) { clearTimeout(p.timer); pending.delete(m.actionId); p.resolve(m); }
          break;
        }
        case 'pong': {
          clearTimeout(pongTimer);
          const rtt = Date.now() - m.t;
          if (rtt <= bestRtt + 20) { bestRtt = Math.min(bestRtt, rtt); offset = m.serverNow + rtt / 2 - Date.now(); }
          break;
        }
        case 'preview':
          onPreview?.(m);
          break;
        case 'error':
          onError(m);
          if (m.code === 'replaced') wantOpen = false;
          break;
        default:
      }
    };
    ws.onclose = () => {
      clearInterval(pingTimer);
      onStatus('closed');
      for (const [id, p] of pending) { clearTimeout(p.timer); p.resolve({ actionId: id, ok: false, code: 'offline', error: 'Connection lost — try again.' }); }
      pending.clear();
      if (!wantOpen) return;
      attempt += 1;
      const wait = Math.min(8000, 300 * 2 ** Math.min(attempt, 5)) * (0.7 + Math.random() * 0.6);
      clearTimeout(retryTimer);
      retryTimer = setTimeout(open, wait);
    };
  }

  /**
   * Phones freeze background tabs and drop sockets when locked; a socket can also look open
   * while the network under it is gone. When the page comes back (or the network does),
   * reconnect at once, or prove the open socket is alive with a ping and replace it if not.
   */
  function wake() {
    if (!wantOpen) return;
    if (!ws || ws.readyState === 2 || ws.readyState === 3) {
      clearTimeout(retryTimer);
      attempt = 0;
      open();
      return;
    }
    if (ws.readyState === 1) {
      ping();
      clearTimeout(pongTimer);
      pongTimer = setTimeout(() => { try { ws.close(); } catch { /* already closing */ } }, 4000);
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); });
  addEventListener('online', wake);
  addEventListener('pageshow', (e) => { if (e.persisted) wake(); });
  addEventListener('focus', wake);

  function raw(m) {
    if (ws && ws.readyState === 1) ws.send(JSON.stringify(m));
    else queue.push(m);
  }

  function ping() { raw({ type: 'ping', t: Date.now() }); }

  open();

  return {
    serverNow: () => Date.now() + offset,
    /** Sends a first message now and re-sends it after every reconnect. */
    setHello(m) { hello = m; if (m) raw(m); },
    /** Remembers what to send after a reconnect, without sending it now. */
    rememberHello(m) { hello = m; },
    peek(invite) { raw({ type: 'peek', invite }); },
    /** Sends an action; resolves with the server's ack ({ ok, code, error, ... }). */
    act(action) {
      const actionId = randomId();
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(actionId); resolve({ actionId, ok: false, code: 'timeout', error: 'No answer from the table — check your connection.' }); }, ACK_TIMEOUT_MS);
        pending.set(actionId, { resolve, timer });
        if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'act', action: { ...action, actionId } }));
        else { clearTimeout(timer); pending.delete(actionId); resolve({ actionId, ok: false, code: 'offline', error: 'Reconnecting… try again in a moment.' }); }
      });
    },
    reopen() { wantOpen = true; if (!ws || ws.readyState > 1) open(); else if (hello) raw(hello); },
    wake,
    close() { wantOpen = false; ws?.close(); },
  };
}
