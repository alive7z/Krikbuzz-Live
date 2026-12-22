// Usage: BASE_URL=https://your-deployed-link npm run test:live
// Optional env vars:
//   LIVE_DURATION_MS=18000   Duration of the 50-client WebSocket test window
//   ADMIN_TOKEN=<jwt>        If set, also tests admin POST /api/matches/demo/simulate -> 201
//
// Creates temporary fan user(s) named qa_<timestamp> and NEVER deletes database data.
// To inspect/clean qa_ records later, run:
//   npm run cleanup:qa                 (dry run)
//   npm run cleanup:qa -- --confirm    (delete only qa_ records)

import crypto from 'node:crypto';
import WebSocket from 'ws';

const rawBaseUrl = (process.env.BASE_URL || process.argv[2] || '').trim();
if (!rawBaseUrl) {
  console.error('Usage: BASE_URL=https://your-deployed-link npm run test:live');
  process.exit(1);
}

let parsedBase;
try {
  parsedBase = new URL(rawBaseUrl);
} catch {
  console.error(`Invalid BASE_URL: "${rawBaseUrl}"`);
  process.exit(1);
}

if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
  console.error(`BASE_URL must start with http:// or https:// (got ${parsedBase.protocol})`);
  process.exit(1);
}

const baseUrl = rawBaseUrl.replace(/\/+$/, '');
const wsProto = parsedBase.protocol === 'https:' ? 'wss:' : 'ws:';
const wsBaseUrl = `${wsProto}//${parsedBase.host}${parsedBase.pathname.replace(/\/+$/, '')}`;
const durationMs = Number(process.env.LIVE_DURATION_MS ?? 18_000);
const adminToken = (process.env.ADMIN_TOKEN || '').trim() || null;

if (!Number.isFinite(durationMs) || durationMs < 4_000) {
  console.error('LIVE_DURATION_MS must be a number >= 4000');
  process.exit(1);
}

const ts = Date.now();
const qaName = `qa_${ts}`;
const qaEmail = `qa_${ts}@qa.krikbuzz.local`;
const qaPassword = crypto.randomBytes(18).toString('base64url');

const results = [];
let passed = 0;
let failed = 0;
let skipped = 0;

function record(status, label, detail = '') {
  results.push({ status, label, detail });
  const suffix = detail ? ` — ${detail}` : '';
  console.log(`[${status}] ${label}${suffix}`);
  if (status === 'PASS') passed += 1;
  else if (status === 'FAIL') failed += 1;
  else skipped += 1;
}

async function check(label, fn) {
  try {
    const detail = await fn();
    record('PASS', label, typeof detail === 'string' ? detail : '');
  } catch (err) {
    record('FAIL', label, err?.message || String(err));
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function httpJson(path, { method = 'GET', token = null, body = undefined, timeoutMs = 15_000 } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, json, text };
  } finally {
    clearTimeout(timer);
  }
}

async function runContractTests() {
  console.log(`\n=== Contract Tests (${baseUrl}, user: ${qaName}) ===`);

  let demoMatch = null;
  let qaToken = null;
  let qaUserId = null;
  let latestSeq = 0;
  let chatMarker = `QA live check ${ts}`;

  await check('GET /api/health returns { status: "ok" }', async () => {
    const res = await httpJson('/api/health');
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(res.json?.status === 'ok', `expected status "ok", got ${JSON.stringify(res.json)}`);
  });

  await check('GET /api/matches includes "demo" match', async () => {
    const res = await httpJson('/api/matches');
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const list = Array.isArray(res.json) ? res.json : res.json?.matches;
    assert(Array.isArray(list), 'expected array of matches');
    demoMatch = list.find((m) => (m.id ?? m._id) === 'demo') || null;
    assert(demoMatch, 'demo match missing from GET /api/matches');
    return `innings=${demoMatch.state?.innings ?? demoMatch.innings ?? '?'} lastSeq=${demoMatch.lastSeq ?? '?'}`;
  });

  await check('GET /api/matches/demo/balls?since=0 returns contiguous increasing balls', async () => {
    const res = await httpJson('/api/matches/demo/balls?since=0');
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const balls = res.json?.balls;
    assert(Array.isArray(balls), 'expected { balls: [] }');
    for (let i = 1; i < balls.length; i += 1) {
      assert(
        Number.isInteger(balls[i].seq) && balls[i].seq > balls[i - 1].seq,
        `non-increasing seq at index ${i}: ${balls[i - 1].seq} -> ${balls[i].seq}`
      );
    }
    latestSeq = balls.length > 0 ? balls[balls.length - 1].seq : 0;
    return `count=${balls.length}, latestSeq=${latestSeq}`;
  });

  await check('GET /api/matches/demo/balls?since=<past-latest> returns empty array', async () => {
    const futureSeq = latestSeq + 10_000;
    const res = await httpJson(`/api/matches/demo/balls?since=${futureSeq}`);
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(Array.isArray(res.json?.balls) && res.json.balls.length === 0, 'expected empty balls array');
  });

  await check('POST /api/auth/signup ignores role="admin" injection and forces fan', async () => {
    const res = await httpJson('/api/auth/signup', {
      method: 'POST',
      body: { email: qaEmail, password: qaPassword, name: qaName, role: 'admin' },
    });
    assert(res.status === 201, `expected 201, got ${res.status} (${res.json?.error || res.text})`);
    assert(typeof res.json?.token === 'string' && res.json.token.length > 10, 'missing token');
    assert(res.json?.user?.role === 'fan', `expected role "fan", got ${res.json?.user?.role}`);
    qaToken = res.json.token;
    qaUserId = res.json.user.id;
  });

  await check('POST /api/auth/login succeeds for temporary qa_ user', async () => {
    const res = await httpJson('/api/auth/login', {
      method: 'POST',
      body: { email: qaEmail, password: qaPassword },
    });
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(typeof res.json?.token === 'string', 'missing token');
    assert(res.json?.user?.id === qaUserId, 'user id mismatch');
    qaToken = res.json.token;
  });

  await check('GET /api/auth/me requires token (401)', async () => {
    const res = await httpJson('/api/auth/me');
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });

  await check('GET /api/auth/me returns qa_ user profile with valid token', async () => {
    const res = await httpJson('/api/auth/me', { token: qaToken });
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(res.json?.id === qaUserId, 'unexpected user id');
    assert(res.json?.passwordHash === undefined, 'passwordHash must never be exposed');
  });

  await check('POST /api/matches/demo/simulate rejects unauthenticated request (401)', async () => {
    const res = await httpJson('/api/matches/demo/simulate', { method: 'POST' });
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });

  await check('POST /api/matches/demo/simulate rejects fan token (403)', async () => {
    const res = await httpJson('/api/matches/demo/simulate', { method: 'POST', token: qaToken });
    assert(res.status === 403, `expected 403, got ${res.status}`);
  });

  if (adminToken) {
    await check('POST /api/matches/demo/simulate accepts admin token (201)', async () => {
      const res = await httpJson('/api/matches/demo/simulate', { method: 'POST', token: adminToken });
      assert(res.status === 201, `expected 201, got ${res.status}`);
      assert(Number.isInteger(res.json?.seq), 'expected integer seq in simulate response');
      latestSeq = Math.max(latestSeq, res.json.seq);
      return `seq=${res.json.seq}`;
    });
  } else {
    record('SKIP', 'POST /api/matches/demo/simulate as admin (201)', 'set ADMIN_TOKEN to test');
  }

  await check('POST /api/matches/demo/predictions rejects invalid bucket (400)', async () => {
    const res = await httpJson('/api/matches/demo/predictions', {
      method: 'POST',
      token: qaToken,
      body: { innings: 1, over: 1, bucket: '12+' },
    });
    assert(res.status === 400, `expected 400, got ${res.status}`);
  });

  await check('POST /api/matches/demo/predictions accepts next open over (201)', async () => {
    // Re-read fresh match snapshot right before posting to minimize race with live over lock.
    const matchesRes = await httpJson('/api/matches');
    const list = Array.isArray(matchesRes.json) ? matchesRes.json : matchesRes.json?.matches || [];
    const fresh = list.find((m) => (m.id ?? m._id) === 'demo');
    const lockedOver = fresh?.lockedOver ?? null;
    const innings = fresh?.state?.innings ?? fresh?.innings ?? 1;
    const nextOver = lockedOver === null ? 1 : lockedOver + 1;

    if (nextOver > 20) {
      throw new Error('No open over available right now (over 20 is currently locked)');
    }

    const res = await httpJson('/api/matches/demo/predictions', {
      method: 'POST',
      token: qaToken,
      body: { innings, over: nextOver, bucket: '6-10' },
    });
    if (res.status === 409) {
      // Retry once against the new next over if it locked mid-request.
      const retryOver = nextOver + 1;
      if (retryOver <= 20) {
        const retry = await httpJson('/api/matches/demo/predictions', {
          method: 'POST',
          token: qaToken,
          body: { innings, over: retryOver, bucket: '6-10' },
        });
        assert(retry.status === 201, `expected 201 on retry, got ${retry.status} (${retry.json?.error || ''})`);
        return `innings=${innings}, over=${retryOver}, bucket=6-10 (retried after over lock)`;
      }
    }
    assert(res.status === 201, `expected 201, got ${res.status} (${res.json?.error || res.text})`);
    return `innings=${innings}, over=${nextOver}, bucket=6-10`;
  });

  await check('GET /api/matches/demo/leaderboard returns public rankings without PII', async () => {
    const res = await httpJson('/api/matches/demo/leaderboard');
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const body = JSON.stringify(res.json ?? {});
    assert(!body.includes('"email"'), 'leaderboard must not expose email');
    assert(!body.includes('"passwordHash"'), 'leaderboard must not expose passwordHash');
  });

  await check('POST /api/matches/demo/chat requires token (401)', async () => {
    const res = await httpJson('/api/matches/demo/chat', {
      method: 'POST',
      body: { text: 'hello' },
    });
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });

  await check('POST /api/matches/demo/chat allows clean message (201)', async () => {
    const res = await httpJson('/api/matches/demo/chat', {
      method: 'POST',
      token: qaToken,
      body: { text: chatMarker },
    });
    assert(res.status === 201, `expected 201, got ${res.status} (${res.json?.error || res.text})`);
  });

  await check('POST /api/matches/demo/chat blocks abusive message (422)', async () => {
    const res = await httpJson('/api/matches/demo/chat', {
      method: 'POST',
      token: qaToken,
      body: { text: 'I will kill you idiot' },
    });
    assert(res.status === 422, `expected 422, got ${res.status}`);
  });

  await check('GET /api/matches/demo/chat contains clean message and omits blocked text', async () => {
    const res = await httpJson('/api/matches/demo/chat?limit=50');
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const messages = res.json?.messages || [];
    assert(messages.some((m) => m.text === chatMarker), 'clean qa_ message not found in chat history');
    assert(!messages.some((m) => m.text === 'I will kill you idiot'), 'blocked abusive message leaked into chat');
  });

  await check('POST /api/matches/demo/ask requires token (401)', async () => {
    const res = await httpJson('/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'What is the score?' },
    });
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });

  await check('POST /api/matches/demo/ask answers current score question (200)', async () => {
    const res = await httpJson('/api/matches/demo/ask', {
      method: 'POST',
      token: qaToken,
      body: { question: 'What is the current score?' },
    });
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(typeof res.json?.answer === 'string' && res.json.answer.trim().length > 0, 'empty answer');
    return res.json.answer.slice(0, 72);
  });

  await check('POST /api/matches/demo/ask refuses out-of-scope past match question (200)', async () => {
    const res = await httpJson('/api/matches/demo/ask', {
      method: 'POST',
      token: qaToken,
      body: { question: 'Who won the 2019 World Cup final?' },
    });
    assert(res.status === 200, `expected 200, got ${res.status}`);
    assert(
      /only answer|this match|current match|cannot|can't/i.test(res.json?.answer || ''),
      `expected refusal answer, got "${res.json?.answer}"`
    );
    return res.json.answer.slice(0, 72);
  });

  await check('GET /api/matches/demo/analytics returns 200', async () => {
    const res = await httpJson('/api/matches/demo/analytics');
    assert(res.status === 200, `expected 200, got ${res.status}`);
  });

  await check('GET /api/matches/demo/scorecard?full=true returns 200', async () => {
    const res = await httpJson('/api/matches/demo/scorecard?full=true');
    assert(res.status === 200, `expected 200, got ${res.status}`);
  });

  await check('GET /api/status returns 200 with zero sensitive keys', async () => {
    const res = await httpJson('/api/status');
    assert(res.status === 200, `expected 200, got ${res.status}`);
    const forbidden = ['passwordHash', 'mongodbUri', 'MONGODB_URI', 'redisUrl', 'REDIS_URL', 'apiKey', 'jwtSecret', 'JWT_SECRET'];
    for (const key of forbidden) {
      assert(!res.text.includes(key), `forbidden key "${key}" found in /api/status`);
    }
  });

  await check('POST /api/tts requires token (401)', async () => {
    const res = await httpJson('/api/tts', {
      method: 'POST',
      body: { text: 'Four runs.' },
    });
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });

  return { latestSeq };
}

function runReconnectCatchUpTest(latestSeqBeforeWs) {
  return new Promise((resolve) => {
    console.log(`\n=== Reconnect Replay Test (${wsBaseUrl}/ws) ===`);
    const replayCount = Math.min(5, Math.max(0, latestSeqBeforeWs));
    const sinceSeq = Math.max(0, latestSeqBeforeWs - replayCount);
    if (replayCount === 0) {
      record('SKIP', 'WS ?since= catch-up replay', 'not enough balls stored yet');
      return resolve();
    }

    const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=${sinceSeq}`);
    const received = [];
    let closedEarly = false;

    const timer = setTimeout(() => {
      try {
        ws.close();
        ws.terminate();
      } catch {
        // Ignore close errors.
      }
      if (closedEarly) return;
      try {
        assert(received.length >= replayCount, `expected >= ${replayCount} replayed balls after since=${sinceSeq}, got ${received.length}`);
        for (let i = 0; i < received.length; i += 1) {
          assert(received[i] > sinceSeq, `received stale seq ${received[i]} <= ${sinceSeq}`);
          if (i > 0) {
            assert(received[i] === received[i - 1] + 1, `gap/dup in replay: ${received[i - 1]} -> ${received[i]}`);
          }
        }
        record('PASS', `WS ?since=${sinceSeq} replays missed balls in order`, `received=${received.length} (${received[0]}..${received[received.length - 1]})`);
      } catch (err) {
        record('FAIL', `WS ?since=${sinceSeq} replays missed balls in order`, err.message);
      }
      resolve();
    }, 3_500);

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'ball') received.push(msg.seq);
      } catch {
        // Ignore non-JSON frames.
      }
    });

    ws.on('error', (err) => {
      closedEarly = true;
      clearTimeout(timer);
      record('FAIL', `WS ?since=${sinceSeq} replays missed balls in order`, err.message);
      resolve();
    });
  });
}

function run50ClientTest() {
  return new Promise((resolve) => {
    console.log(`\n=== 50-Client Realtime + Mid-Run Reconnect Test (${durationMs}ms) ===`);
    const CLIENT_COUNT = 50;
    const RECONNECT_COUNT = 25;
    const RECONNECT_GAP_MS = 3_500;
    const reconnectAtMs = Math.min(Math.floor(durationMs * 0.35), 8_000);

    let got = 0;
    let min = Infinity;
    let worst = -Infinity;
    let liveMin = Infinity;
    let liveWorst = -Infinity;
    let gaps = 0;
    let duplicates = 0;
    let errors = 0;
    let openCount = 0;
    let reconnected = 0;
    let replayed = 0;
    let shuttingDown = false;
    const states = [];

    function openClient(state, sinceSeq = null) {
      const qs = sinceSeq === null ? 'matchId=demo' : `matchId=demo&since=${sinceSeq}`;
      const ws = new WebSocket(`${wsBaseUrl}/ws?${qs}`);
      let countedOpen = false;
      state.ws = ws;

      ws.on('open', () => {
        countedOpen = true;
        openCount += 1;
        if (sinceSeq !== null) reconnected += 1;
      });

      ws.on('close', () => {
        if (countedOpen) {
          countedOpen = false;
          openCount -= 1;
        }
      });

      ws.on('error', () => {
        if (!shuttingDown) errors += 1;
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
        // Track live broadcast latency exclusively from always-online clients (never masked by reconnect catch-up age).
        if (sinceSeq === null) {
          liveMin = Math.min(liveMin, delay);
          liveWorst = Math.max(liveWorst, delay);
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
      const state = { index: i, last: null, replaying: false, ws: null, reconnectTimer: null };
      states.push(state);
      openClient(state, null);
    }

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
          // Ignore already-closed sockets.
        }
        state.reconnectTimer = setTimeout(() => {
          if (!shuttingDown) openClient(state, savedSeq);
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
        liveMin: liveMin === Infinity ? null : liveMin,
        liveWorst: liveWorst === -Infinity ? null : liveWorst,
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
          // Ignore close errors.
        }
      }

      if (got > 0 && gaps === 0 && duplicates === 0 && errors === 0 && reconnected > 0 && replayed > 0) {
        const latencyNote = summary.liveWorst !== null && summary.liveWorst > 1000
          ? ` (warning: liveWorst=${summary.liveWorst}ms > 1000ms)`
          : '';
        record('PASS', '50-client live broadcast & mid-run reconnect', `got=${got}, reconnected=${reconnected}, replayed=${replayed}, liveWorst=${summary.liveWorst}ms, replayWorst=${summary.worst}ms${latencyNote}`);
      } else {
        record('FAIL', '50-client live broadcast & mid-run reconnect', JSON.stringify(summary));
      }
      resolve();
    }, durationMs);
  });
}

async function main() {
  const { latestSeq } = await runContractTests();
  await runReconnectCatchUpTest(latestSeq);
  await run50ClientTest();

  console.log(`\n=== Live QA Summary ===`);
  console.log(`User created (not deleted): ${qaName} (${qaEmail})`);
  console.log(`Passed: ${passed} | Failed: ${failed} | Skipped: ${skipped}`);
  console.log('Cleanup later with: npm run cleanup:qa   (add -- --confirm to delete only qa_ records)');

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Live test fatal error:', err?.message || err);
  process.exit(1);
});
