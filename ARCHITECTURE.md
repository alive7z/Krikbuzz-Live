# How Krikbuzz Live Works

A simple breakdown of how the app is wired together, how reconnecting fans catch up on missed balls, what gets stored in MongoDB, the trade-offs I made, and what would break first at 100,000 fans.

---

## System Overview

```mermaid
flowchart LR
  C["Clients (React 19 PWA)"] -->|"HTTPS / WSS"| P["Proxy (Render single origin or Caddy)"]
  P --> A1["api-1 (Express 5 + ws)"]
  P -.->|"Optional G1 cluster"| A2["api-2 (Express 5 + ws)"]

  A1 <-->|"Pub/Sub · Lua lock · Rate limit"| R[("Redis 7")]
  A2 <-->|"Pub/Sub · Lua lock · Rate limit"| R

  A1 -->|"Read/Write"| M[("MongoDB")]
  A2 -->|"Read/Write"| M

  A1 -.->|"Async commentary, mod, ask, summary, TTS"| AI["Gemini / Groq"]
  A1 -.->|"Opt-in wicket/milestone alerts"| Push["Web Push (VAPID)"]
  A1 -.->|"Read-only snapshot sync"| CD["CricketData.org API"]
```

- **Single server (what runs live on Render):** When `REDIS_URL` is not set, one Node process handles everything: the built React app (`client/dist`), the REST API (`/api/*`), WebSockets (`/ws`), and the `demo` ball simulator.
- **Two+ servers (`G1`, via `docker-compose.yml`):** When `REDIS_URL` is set, only the server holding the Redis leader lock (`krikbuzz:leader:demo`) runs the ball simulator and background jobs. Every server sends balls and chat messages to its own WebSocket clients through Redis pub/sub.

---

## How Reconnect & Missed Balls Work

```mermaid
sequenceDiagram
  participant Client
  participant Hub as WS Hub (hub.js)
  participant DB as MongoDB (Ball)

  Client->>Hub: Connect /ws?matchId=demo&since=42
  Note over Hub: Attach ws.pending = [] and join room FIRST
  Hub->>DB: Find { matchId: "demo", seq: { $gt: 42 } } (batches of 200)
  Note over Hub: Any live ball arriving now goes into ws.pending
  DB-->>Hub: Balls 43, 44, 45
  Hub-->>Client: Send balls 43, 44, 45 in order
  Note over Hub: Sort & drain ws.pending synchronously (no await gap)
  Hub-->>Client: Send buffered live ball 46 (if seq > last)
  Note over Hub: Set ws.pending = null -> live streaming resumes
```

Why it works in this order:
- **No missed balls:** Joining the room *before* querying MongoDB means any live ball bowled during the DB lookup gets saved in `ws.pending` instead of slipping past.
- **No duplicates:** Draining `ws.pending` checks `b.seq > last` with no `await` in between, so every ball goes out once and in strict `seq` order.
- **Clean replay:** Chat messages and other non-ball events are skipped while `ws.pending` is active, so the client catches up cleanly before normal live traffic starts.

---

## MongoDB Collections

Live `demo` data and real CricketData.org match snapshots live in separate collections.

| Collection | Main fields | Indexes / rules | What it's for |
|---|---|---|---|
| `Match` (`Match.js`) | `_id` (`"demo"`), `title`, `status`, `cycle`, `lastSeq`, `state`, `lockedOver`, `lockedAt`, `overLocks`, `lastSummary` | Primary `_id` | Current match state, cycle number, last ball `seq`, and over lock times. |
| `Ball` (`Ball.js`) | `matchId`, `seq`, `cycle`, `innings`, `over`, `ball`, `kind` (`"ball"` \| `"snapshot"`), `batter`, `bowler`, `runs`, `batRuns`, `extraRuns`, `extraType`, `legal`, `wicket`, `score`, `commentary`, `commentaryHinglish`, `ts`, `createdAt` | Unique `{ matchId: 1, seq: 1 }`; TTL `{ createdAt: 1 }` (`86400s` / 24 h) | One record per delivery, used for replay, scorecards, charts, and Ask answers. |
| `User` (`User.js`) | `email`, `passwordHash`, `name` (1–40 chars), `role` (`"fan"` \| `"admin"`), `timestamps` | Unique `email` (lowercase, trimmed) | User accounts. Signup always saves `role: "fan"`. |
| `Prediction` (`Prediction.js`) | `matchId`, `cycle`, `userId`, `innings`, `over` (1–20), `bucket` (`"0-5"` \| `"6-10"` \| `"11+"`), `points`, `status` (`"pending"` \| `"scored"` \| `"voided"`), `createdAt` | Unique `{ matchId: 1, cycle: 1, userId: 1, innings: 1, over: 1 }`; `{ matchId, cycle, innings, over, status }`; `{ matchId, status, userId }` | Stops duplicate predictions (even if two requests hit at the same time) and keeps scoring/leaderboard queries fast. |
| `Message` (`Message.js`) | `matchId`, `userId`, `name`, `text`, `createdAt` | `{ matchId: 1, createdAt: 1 }` | Moderated fan chat history for each match. |
| `PushSubscription` (`PushSubscription.js`) | `userId`, `endpoint`, `keys` (`p256dh`, `auth`), device info | Max 5 devices per user; cleans up expired `410` endpoints | Opt-in browser push alerts for wickets, milestones, and innings end. |
| `ExternalCache` (`ExternalCache.js`) | `_id`, `matches[]`, `updatedAt`, `hitsToday`, `hitsLimit`, `utcDay`, `stale` | Primary `_id` | Read-only cache of real CricketData.org matches and daily API hit count. |

> Live emoji reactions (`four`, `six`, `wicket`, `fire`) are **not** saved to MongoDB. They're batched in memory every **500 ms** (`server/src/realtime/reactions.js`) and pushed straight over WebSocket.

---

## Key Trade-Offs

| Choice | What I picked | Why |
|---|---|---|
| **Save before broadcast** | Write `Ball` then `Match` before calling `hub.fanOut` | Costs a few ms per ball, but a fan who reconnects right away will always find that ball in MongoDB. |
| **Native `ws` over Socket.IO** | Native `ws` | Fewer built-in fallbacks, but much lighter and matches `/ws?matchId=...&since=...` directly. |
| **Code math over AI math** | Plain JS (`applyBall.js`, `stats.js`) + 14 intent matchers + `numberCheck.js` | More code to write, but the AI can't make up scores or stats, and common questions answer quickly with no LLM call. |
| **Async AI commentary** | Batch 6 balls in the background only when someone is connected, with template fallbacks | Commentary upgrades a moment after the ball instead of instantly, but it never slows down the live score and saves API quota when idle. |
| **Duplicate ball (`E11000`) handling** | Stop the sim only in cluster mode (`onDuplicateKey`); auto-resync in single mode | During a rolling deploy on Render, two containers can overlap for a second. Auto-resync keeps the demo match alive instead of freezing it. |
| **One origin on Render** | Serve React `dist/`, `/api/*`, and `/ws` from the same server | Avoids CORS and WebSocket proxy issues (Vercel can't proxy raw `wss://` upgrades). |
| **24-hour TTL on balls** | MongoDB TTL index on `Ball.createdAt` | Keeps free-tier Atlas space under control while still storing a full day of replay history. |
| **Separate real match cache** | Keep CricketData snapshots in `ExternalCache` | Real matches don't have ball-by-ball feeds, so keeping them separate avoids mixing them into `Match` or `Ball`. |
| **Local filter before AI moderation** | Rate limit (`5/10 s`) → `localFilter.js` → `moderate.js` | Catches obvious spam and abuse (EN, HI, Hinglish, leetspeak) right away without paying for an AI call every time. |

---

## Security & Reliability Basics

- **Auth & roles:** `bcrypt` (10 rounds), 7-day JWT, strict `Bearer <token>` header check, login rate limit, signup locked to `role: "fan"`, `403` on admin-only routes.
- **Headers & input limits:** Helmet CSP (`script-src 'self'`, theme boot script moved to `client/public/theme-init.js`), 16 kb JSON body limit (`413`), clean `400` on bad JSON, no stack traces sent to clients, and `/api/status` only shows safe counters.
- **Push & reaction guards:** Push endpoints must be HTTPS on standard browser push domains; WebSocket reaction frames are capped at 200 bytes and 5/s per socket.
- **Separate scoring queue:** End-of-over prediction scoring runs in its own queue inside `simulator.js`, so slow DB queries don't delay the next delivery.
- **Slow client cutoff:** `hub.js` drops any socket with more than `1 MB` buffered so one stuck phone doesn't slow down everyone else.

---

## What Breaks First at 100,000 Fans

1. **First bottleneck:** A single Node process fanning out JSON over WebSockets in memory, plus heavy reads hitting MongoDB for scorecards, leaderboards, and chat.
2. **Already built here:** Redis pub/sub (`pubsub.js`), Redis Lua leader lock (`leader.js`), shared Redis rate limits (`rateLimit.js`), `docker-compose.yml` multi-instance config, 500 ms reaction batching (`reactions.js`), 2 s response caching (`/api/status`, `/analytics`), and demand-gated AI commentary.
3. **Next steps at 100k+:** Run multiple WS servers behind a load balancer with `REDIS_URL`, add MongoDB read replicas and Redis caching for hot reads, put static files on a CDN, and move high-volume chat writes onto a queue.
