// Usage: node loadtest.mjs wss://your-domain [durationMs=60000]
// Note: min and worst latency depend on both computers' clocks being synced.
// A negative min value signals clock skew between this machine and the server.
import WebSocket from 'ws';

const CLIENT_COUNT = 50;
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
const wsUrl = `${baseUrl}/ws?matchId=demo`;

let got = 0;
let min = Infinity;
let worst = -Infinity;
let gaps = 0;
let duplicates = 0;
let errors = 0;
let openCount = 0;

const sockets = [];

for (let i = 0; i < CLIENT_COUNT; i++) {
  const ws = new WebSocket(wsUrl);
  let last = null;
  let countedOpen = false;

  ws.on('open', () => {
    countedOpen = true;
    openCount += 1;
  });

  ws.on('close', () => {
    if (countedOpen) {
      countedOpen = false;
      openCount -= 1;
    }
  });

  ws.on('error', () => {
    errors += 1;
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

    if (last !== null) {
      if (m.seq <= last) {
        duplicates += 1;
        return;
      }
      if (m.seq !== last + 1) {
        gaps += 1;
      }
    }
    last = m.seq;
  });

  sockets.push(ws);
}

setTimeout(() => {
  const summary = {
    got,
    min: got === 0 ? null : min,
    worst: got === 0 ? null : worst,
    gaps,
    duplicates,
    errors,
    openCount,
  };

  console.log(summary);

  for (const ws of sockets) {
    try {
      ws.close();
      ws.terminate();
    } catch {
      // Ignore already-closed sockets during shutdown.
    }
  }

  const failed = got === 0 || gaps > 0 || duplicates > 0 || errors > 0;
  process.exit(failed ? 1 : 0);
}, durationMs);
