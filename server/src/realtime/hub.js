import { WebSocketServer } from 'ws';
import { Ball, toPublicBallMessage } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { REACTION_KEYS } from './reactions.js';

const REPLAY_BATCH_SIZE = 200;
const MAX_BUFFERED_BYTES = 1_000_000;
const MAX_WS_REACTION_BYTES = 200;
const MAX_WS_REACTIONS_PER_SEC = 5;
const WS_REACTION_WINDOW_MS = 1_000;
const REACTION_KEY_SET = new Set(REACTION_KEYS);
const STRICT_NON_NEG_INT = /^\d+$/;
const CLOSE_TERMINATE_FALLBACK_MS = 2_000;

function closeWithPolicy(ws, code, reason) {
  let closed = false;
  const fallback = setTimeout(() => {
    if (!closed && ws.readyState !== 3) {
      ws.terminate();
    }
  }, CLOSE_TERMINATE_FALLBACK_MS);
  fallback.unref?.();

  ws.once('close', () => {
    closed = true;
    clearTimeout(fallback);
  });

  // Yield briefly so reverse proxies flush HTTP 101 before sending the close frame.
  const timer = setTimeout(() => {
    if (ws.readyState === 1) {
      ws.close(code, reason);
    } else if (ws.readyState === 0) {
      ws.once('open', () => {
        if (ws.readyState === 1) ws.close(code, reason);
      });
    }
  }, 10);
  timer.unref?.();
}

function getMessageByteLength(data) {
  if (Buffer.isBuffer(data)) return data.length;
  if (Array.isArray(data)) return data.reduce((sum, chunk) => sum + chunk.length, 0);
  if (data instanceof ArrayBuffer) return data.byteLength;
  return Buffer.byteLength(String(data));
}

function parseSinceParam(searchParams) {
  if (!searchParams.has('since') || searchParams.get('since') === '') {
    return { ok: true, value: null }; // live-only
  }

  const raw = searchParams.get('since');
  if (!STRICT_NON_NEG_INT.test(raw)) {
    return { ok: false, value: null };
  }

  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { ok: false, value: null };
  }

  return { ok: true, value: parsed };
}

export function createWsHub({
  server,
  path = '/ws',
  heartbeatMs = 30_000,
  onReaction = null,
  clockFn = Date.now,
} = {}) {
  const wss = new WebSocketServer({ server, path });
  const rooms = new Map(); // matchId -> Set<WebSocket>

  function removeFromRoom(matchId, ws) {
    const room = rooms.get(matchId);
    if (!room) return;
    room.delete(ws);
    if (room.size === 0) {
      rooms.delete(matchId);
    }
  }

  wss.on('connection', async (ws, req) => {
    let joinedMatchId = null;

    const cleanup = () => {
      if (!joinedMatchId) return;
      removeFromRoom(joinedMatchId, ws);
      joinedMatchId = null;
    };

    // Register lifecycle handlers FIRST, before any await, so early drops never leak sockets.
    ws.on('close', cleanup);
    ws.on('error', () => ws.terminate());
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
    ws._reactionTimestamps = [];
    ws.on('message', (data, isBinary) => {
      if (isBinary || !joinedMatchId || !onReaction) return;
      if (getMessageByteLength(data) > MAX_WS_REACTION_BYTES) return;

      const now = clockFn();
      const recent = ws._reactionTimestamps.filter((ts) => now - ts < WS_REACTION_WINDOW_MS);
      if (recent.length >= MAX_WS_REACTIONS_PER_SEC) {
        ws._reactionTimestamps = recent;
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(data.toString('utf8'));
      } catch {
        return;
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      if (typeof parsed.type !== 'string' || !REACTION_KEY_SET.has(parsed.type)) return;

      recent.push(now);
      ws._reactionTimestamps = recent;
      try {
        onReaction(joinedMatchId, parsed.type);
      } catch {
        // Ignore invalid reaction handler errors so sockets stay healthy.
      }
    });

    try {
      const q = new URL(req.url || '/', 'http://localhost').searchParams;
      const matchId = q.get('matchId')?.trim();
      if (!matchId) {
        closeWithPolicy(ws, 1008, 'matchId required');
        return;
      }

      const sinceResult = parseSinceParam(q);
      if (!sinceResult.ok) {
        closeWithPolicy(ws, 1008, 'Invalid since');
        return;
      }
      const since = sinceResult.value;

      const exists = await Match.exists({ _id: matchId });
      if (!exists) {
        closeWithPolicy(ws, 1008, 'Match not found');
        return;
      }

      // Guard against disconnects that occurred during the DB lookup above.
      if (ws.readyState !== 1) return;

      // Join room FIRST with pending buffer (when replaying) so no live ball slips through.
      ws.pending = since !== null ? [] : null;
      if (!rooms.has(matchId)) {
        rooms.set(matchId, new Set());
      }
      rooms.get(matchId).add(ws);
      joinedMatchId = matchId;

      if (since !== null) {
        let last = since;

        while (ws.readyState === 1) {
          const batch = await Ball.find({ matchId, seq: { $gt: last } })
            .sort({ seq: 1 })
            .limit(REPLAY_BATCH_SIZE)
            .lean();

          if (!batch.length) break;

          await Promise.all(
            batch.map(
              (b) =>
                new Promise((done) => {
                  if (ws.readyState !== 1) return done();
                  ws.send(JSON.stringify(toPublicBallMessage(b)), () => done());
                })
            )
          );

          last = batch.at(-1).seq;
        }

        // Drain held live balls synchronously (no awaits) to eliminate any gap/duplicate race.
        const pending = Array.isArray(ws.pending) ? ws.pending : [];
        pending.sort((a, b) => a.seq - b.seq);
        for (const b of pending) {
          if (b.seq > last && ws.readyState === 1) {
            ws.send(JSON.stringify(toPublicBallMessage(b)));
            last = b.seq;
          }
        }
        ws.pending = null;
      }
    } catch (err) {
      console.error('WebSocket connection error:', err);
      if (ws.readyState === 1) {
        ws.close(1011, 'Internal server error');
      }
    }
  });

  function fanOut(ball) {
    if (!ball || !ball.matchId) {
      console.warn('hub.fanOut skipped: missing ball.matchId');
      return;
    }

    const msg = JSON.stringify(toPublicBallMessage(ball));
    for (const ws of rooms.get(ball.matchId) ?? []) {
      if (Array.isArray(ws.pending)) {
        ws.pending.push(ball);
      } else if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        ws.terminate();
      } else if (ws.readyState === 1) {
        ws.send(msg);
      }
    }
  }

  function broadcast(matchId, payload) {
    if (!matchId) return;
    const msg = JSON.stringify(payload);
    for (const ws of rooms.get(matchId) ?? []) {
      // Live only: never push non-ball events into ws.pending (seq dedupe expects balls).
      if (Array.isArray(ws.pending)) continue;
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        ws.terminate();
      } else if (ws.readyState === 1) {
        ws.send(msg);
      }
    }
  }

  function getClientCount(matchId) {
    if (matchId !== undefined) {
      return rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of rooms.values()) {
      total += room.size;
    }
    return total;
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, heartbeatMs);

  heartbeat.unref?.();

  function close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) {
      ws.terminate();
    }
    rooms.clear();
    return new Promise((resolve) => {
      wss.close(() => resolve());
    });
  }

  return {
    fanOut,
    broadcast,
    getClientCount,
    close,
  };
}
