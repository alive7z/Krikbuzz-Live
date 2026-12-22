// Usage: node loadtest.mjs wss://your-domain [durationMs=60000]
// Tests 50 concurrent WebSocket clients, including mid-run disconnect + ?since= replay.
// Note: min and worst latency depend on both computers' clocks being synced.
// A negative min value signals clock skew between this machine and the server.
import WebSocket from 'ws';

const CLIENT_COUNT = 50;
const RECONNECT_COUNT = 25;
const RECONNECT_GAP_MS = 3_500;
const rawBaseUrl = process.argv[2];
const rawDuration = process.argv[3];

if (!rawBaseUrl) {
  console.error('Usage: node loadtest.mjs wss://your-domain [durationMs=60000]');
  process.exit(1);
}

const durationMs = rawDuration === undefined ? 60_000 : Number(rawDuration);
if (!Number.isFinite(durationMs) || durationMs <= 0) {
  console.error(`Invalid durationMs: "${rawDuration}". Provide a positive number in milliseconds.`);
  process.exit(1);
}

const baseUrl = rawBaseUrl.replace(/\/+$/, '');
const reconnectAtMs = Math.min(Math.floor(durationMs * 0.35), 10_000);

let got = 0;
let min = Infinity;
let worst = -Infinity;
let gaps = 0;
let duplicates = 0;
let errors = 0;
let openCount = 0;
let reconnected = 0;
let replayed = 0;

const states = [];
let shuttingDown = false;

function openClient(state, sinceSeq = null) {
  const qs = sinceSeq === null ? 'matchId=demo' : `matchId=demo&since=${sinceSeq}`;
  const ws = new WebSocket(`${baseUrl}/ws?${qs}`);
  let countedOpen = false;
  state.ws = ws;

  ws.on('open', () => {
    countedOpen = true;
    openCount += 1;
    if (sinceSeq !== null) {
      reconnected += 1;
    }
  });

  ws.on('close', () => {
    if (countedOpen) {
      countedOpen = false;
      openCount -= 1;
    }
  });

  ws.on('error', () => {
    if (!shuttingDown) {
      errors += 1;
    }
  });

  ws.on('message', (data) => {
    let m;
    try {
      m = JSON.parse(data.toString());
    } catch {
      errors += 1;
      return;
    }

    if (m.type !== 'ball') return;

    got += 1;
    const delay = Date.now() - m.ts;
    min = Math.min(min, delay);
    worst = Math.max(worst, delay);

    if (sinceSeq !== null && state.replaying && m.seq > sinceSeq) {
      replayed += 1;
    }

    if (state.last !== null) {
      if (m.seq <= state.last) {
        duplicates += 1;
        return;
      }
      if (m.seq !== state.last + 1) {
        gaps += 1;
      }
    }
    state.last = m.seq;
  });
}

for (let i = 0; i < CLIENT_COUNT; i += 1) {
  const state = {
    index: i,
    last: null,
    replaying: false,
    ws: null,
    reconnectTimer: null,
  };
  states.push(state);
  openClient(state, null);
}

// Disconnect half the clients mid-run, wait RECONNECT_GAP_MS, then reconnect with ?since=.
const disconnectTimer = setTimeout(() => {
  if (shuttingDown) return;
  for (let i = 0; i < RECONNECT_COUNT; i += 1) {
    const state = states[i];
    if (state.last === null || !state.ws) continue;
    const savedSeq = state.last;
    state.replaying = true;
    try {
      state.ws.close();
    } catch {
      // Ignore already-closed socket.
    }
    state.reconnectTimer = setTimeout(() => {
      if (!shuttingDown) {
        openClient(state, savedSeq);
      }
    }, RECONNECT_GAP_MS);
  }
}, reconnectAtMs);

setTimeout(() => {
  shuttingDown = true;
  clearTimeout(disconnectTimer);
  for (const state of states) {
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
  }

  const summary = {
    got,
    min: got === 0 ? null : min,
    worst: got === 0 ? null : worst,
    gaps,
    duplicates,
    errors,
    openCount,
    reconnected,
    replayed,
  };

  console.log(summary);

  for (const state of states) {
    try {
      state.ws?.close();
      state.ws?.terminate();
    } catch {
      // Ignore already-closed sockets during shutdown.
    }
  }

  const failed = got === 0 || gaps > 0 || duplicates > 0 || errors > 0 || reconnected === 0;
  process.exit(failed ? 1 : 0);
}, durationMs);
