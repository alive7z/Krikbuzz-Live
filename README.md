# Krikbuzz Live

Real-time T20 cricket scoreboard, ball-by-ball commentary, next-over predictions, moderated fan chat, match Q&A, analytics, and multi-instance WebSocket scaling — built for correctness under concurrency, reconnect resilience, and zero AI hallucinations.

> **Data disclosure:** The default live feed (`demo`) is a **simulated T20 match** with **fictional player names**. When CricketData.org is configured, real matches are fetched server-side, cached in MongoDB, labelled read-only, and kept completely isolated from `demo` (grouped by **T20 / ODI / Test**, labelled **LIVE / Upcoming / Finished**).

---

## Core Engineering Invariants

Every feature in this repository is built around three non-negotiable rules:

1. **Save first, then broadcast.** Every delivery persists to MongoDB with a strictly monotonic `seq` number before reaching WebSocket fans. Reconnecting clients pass `?since=<seq>` and receive every missed ball in order before live events resume.
2. **Code produces numbers; AI produces words.** Scores, overs (legal balls only), run rates, scorecards, Manhattan/Worm charts, win probability, streaks/badges, and Ask stats are computed deterministically. AI only writes commentary, innings highlights, moderation verdicts, and intent JSON.
3. **AI is never in the live delivery path.** Commentary batching, innings summaries, push notifications, and TTS run asynchronously with daily budgets and verified template fallbacks — provider timeouts or failures never stall a ball.

---

## Architecture

```mermaid
flowchart LR
  C["Clients (React 19 PWA)"] -->|"HTTPS / WSS"| P["Caddy Reverse Proxy"]
  P --> A1["api-1 (Express 5 + ws)"]
  P --> A2["api-2 (Express 5 + ws)"]
  A1 <-->|"Pub/Sub · Lua Lock · Rate Limit"| R[("Redis 7")]
  A2 <-->|"Pub/Sub · Lua Lock · Rate Limit"| R
  A1 -->|"Source of truth"| M[("MongoDB")]
  A2 -->|"Source of truth"| M
  A1 -.->|"Async, budgeted, non-blocking"| AI["AI Gateway (Gemini -> Groq)"]
  A1 -.->|"Read-only, backend-cached"| CD["CricketData.org API"]
```

- **Single-instance mode:** Omit `REDIS_URL` to run Express, WebSockets, the `demo` simulator, and sliding-window rate limiters directly in one Node process.
- **Cluster mode (`G1`):** Set `REDIS_URL` (or run `docker compose up --build`) for two identical API instances behind Caddy with atomic Lua lease election (`krikbuzz:leader:demo`), leader-only background jobs (simulator, CricketData sync, commentary, summaries, push), cross-instance pub/sub fan-out, serialized gap backfill from MongoDB, distributed Lua rate limiting, and non-leader `/simulate` command forwarding.

---

## Features & Scope

| Area | Implemented |
|---|---|
| **Live Engine (`M2`, `M3`)** | Deterministic T20 ball state machine, continuous 2.5 s `demo` loop across innings/cycles, monotonic `seq`, unbounded streamed `/balls?since=`, `WS /ws?matchId=&since=` catch-up replay, batched 500 ms emoji reactions (`four`, `six`, `wicket`, `fire`) |
| **Auth & Roles (`M1`)** | JWT + `bcrypt`, server-forced `fan` role on signup, `admin`-only `/simulate`, single-space `Bearer` parsing, strict route status ordering (`401 -> 400 -> 429 -> 422 -> 201`) |
| **Predictions (`M4`)** | Buckets `0-5`, `6-10`, `11+`, automatic over locking on ball 1 (including wides), 1 pick/fan/over, scoring (`10` exact / `3` adjacent / `0` miss), cycle rollover & voided overs, live leaderboard with streaks & badges (`Century Club`, `Half-Century`, `Consistent`, `Sharpshooter`, `On Fire`) |
| **Moderated Chat (`M5`)** | 5 messages / 10 s sliding window, local evasion filter (English, Hindi/Devanagari combining marks, Hinglish, leetspeak, spacing, zero-width chars) + AI moderation returning `422` on abuse |
| **AI Commentary & Ask (`M6`)** | Dual-language (`EN` / `Hinglish`) templates + single batched 6-ball AI call; `numberCheck` rejects invented digits, words & milestones across English, Hinglish, Devanagari words & digits; Ask answers 14 match intents from verified DB data, ignores hallucinated AI numbers, and refuses off-topic/past/future/injection queries |
| **Analytics & UI (`M7`)** | Responsive `360px`–desktop layout, **Aurora** dark & **Daylight** light themes (zero-flash toggle), cricket ball logo, **Feed** (2 over groups by default + instant filter chips), **Scorecard** (full batting/bowling/extras/FoW/yet-to-bat), **Charts** (Manhattan, Worm, CRR/RRR/Projected), deterministic **Win Probability Bar** (labelled *Model estimate*), keyboard tabs, ARIA live announcements, skeleton/empty/error states |
| **Cluster & Summary (`G1`, `G2`)** | Redis pub/sub + Lua leader election + Docker/Caddy failover; AI innings summary built strictly from 3 code-selected highlights (top scorer, best bowler, highest-scoring over) with per-line number validation & template fallback stored top-level on `Match` |
| **Bonus** | Opt-in VAPID Web Push alerts (wickets, 50/100 milestones ignoring extras, innings end, 10 s cooldown, auto-delete on `410`), offline PWA scorecard shell (`injectManifest`), live **Status** telemetry drawer (`/api/status`), serialized AI voice commentary (`/api/tts`, finishes current ball before playing latest) & browser SpeechRecognition voice Ask |

---

## Proof & Measured Results

### Automated test suite (`npm test`)

- **45 test files · 2,202 tests passing · ~15 s total** (fake clocks, in-memory MongoDB, fake Redis, zero external network or AI quota burned in CI).
- **1,971 spec tests** mapped requirement-by-requirement in [TRACE.md](TRACE.md):
  - `M1` auth (**239**) · `M2` live feed (**225**) · `M3` realtime (**220**) · `M4` predictions (**206**) · `M5` chat (**251**) · `M6a` commentary (**205**) · `M6b` Ask (**325**) · `G2` summary (**114**) · `M7` UI (**62**) · `G1` cluster (**62**) · `Bonus` (**62**).
- `server/test/simulator.test.js` runs deterministically via injected clock/timers (**20/20 consecutive passes**, `9/9` each).

### 50-client live WebSocket test (`npm run test:live`)

Measured locally with `BASE_URL=http://localhost:3000 npm run test:live` (18 s window, 50 concurrent WebSocket clients, 25 disconnected mid-run for 3.5 s and reconnected with `?since=`):

| Metric | Value | Meaning |
|---|---:|---|
| Contract checks | **26 pass · 0 fail · 1 skip** | Admin `201` simulate skipped when `ADMIN_TOKEN` is unset |
| Total deliveries (`got`) | **350** | Across 50 simultaneous sockets (`openCount: 50`) |
| Sequence integrity | **gaps: 0 · duplicates: 0 · errors: 0** | Strictly contiguous monotonic `seq` on every socket |
| Reconnect replay | **reconnected: 25 · replayed: 100** | All 25 dropped clients caught up cleanly via `?since=` |
| **Live delay** | **2–6 ms** (`liveWorst: 6ms`) | Delivery latency from ball creation to receipt on **always-online** clients |
| **Replay after reconnect** | **`replayWorst: 1734ms`** | Age of missed balls replayed after a 3.5 s offline window (includes disconnect time, not live broadcast lag) |

### Production bugs caught & fixed by the spec suite

1. Double-space `Bearer  <token>` headers previously passed auth middleware.
2. Devanagari combining-mark dot-splitting and spaced/dotted multi-word threats bypassed the local chat filter.
3. `"half-century"` triggered the `\bcentury\b` rejection rule, and earned `"fifty"` commentary lines were rejected.
4. Natural `score` phrasings missed the Ask pattern matcher, and thrown AI gateway errors bypassed the fallback handler.

---

## API & WebSocket Contract

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | Public | Liveness check (`{"status":"ok"}`) |
| `GET /api/status` | Public | Non-sensitive operational telemetry (2 s cached; zero keys/URIs/PII) |
| `POST /api/auth/signup` · `/login` | Public | Returns `{ token, user }` (forces `role: "fan"` on signup) |
| `GET /api/auth/me` | JWT | Current authenticated user |
| `GET /api/matches` | Public | Match list with live score & deterministic win probability |
| `GET /api/matches/:id/balls?since=` | Public | Every ball after `seq`, streamed from MongoDB (no 1,000-row cap) |
| `GET /api/matches/:id/scorecard?full=true` | Public | Live or full batting/bowling/extras/FoW scorecard |
| `GET /api/matches/:id/analytics` | Public | Manhattan, Worm, CRR/RRR/Projected (2 s cached) |
| `POST /api/matches/:id/predictions` | JWT | Submit `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `GET /api/matches/:id/predictions/me` | JWT | User picks (`?scope=current|all`) + all-time streaks/badges |
| `GET /api/matches/:id/leaderboard` | Public | Top 50 rankings with streaks & badges (no `email`/`passwordHash`) |
| `GET /api/matches/:id/chat` · `POST` | Public / JWT | Chat history; moderated send (`5/10s`, `422` on abuse) |
| `POST /api/matches/:id/ask` | JWT | Verified match Q&A (`10/60s`) returning `{ answer }` |
| `POST /api/matches/:id/reactions` | JWT | Batched emoji reaction (`12/5s`, `demo` only, zero DB write/tap) |
| `POST /api/matches/:id/simulate` | Admin | Advance `demo` by one ball (leader-forwarded in cluster mode) |
| `POST /api/tts` | JWT | Budgeted, cached voice commentary audio (`5/min` per user) |
| `GET /api/push/public-key` · `POST /subscribe` · `DELETE /unsubscribe` | Public / JWT | VAPID push subscription management (HTTPS host allowlist, max 5 devices) |
| `WS /ws?matchId=demo&since=<seq>` | Public | Live ball/event stream with ordered missed-ball catch-up |

---

## Security & Guardrails

- **Authentication & headers:** Helmet CSP (`connect-src 'self' ws: wss:`, `worker-src 'self'`, `manifest-src 'self'`), `x-powered-by` disabled, `16kb` JSON body limit, single-space `Bearer` check.
- **No secret leakage:** `/api/status` exposes only non-sensitive operational fields; AI/CricketData keys live server-side only and are redacted from logs/errors.
- **Abuse & SSRF protection:** Push subscriptions allow only HTTPS endpoints on official browser push hosts (rejecting `localhost`, private IPs, and spoofed suffixes). Incoming WS reactions are capped at 200 bytes, known types only, and 5/s/socket.
- **AI safety:** Independent numeric/milestone verification across English, Hinglish, Devanagari digits (`०–९`), and Hindi number words; daily per-feature budgets (`AI_BUDGET_*`); zero fabricated numbers on provider failure.
- **Service worker:** Uses `injectManifest` precaching for static shell assets only — never caches `/api`, `/ws`, or `POST` requests.

---

## Quick Start

```bash
npm install
npm install --prefix server
npm install --prefix client
cp .env.example .env   # set MONGODB_URI, JWT_SECRET, and optional AI/CricketData/VAPID keys
npm run seed:admin
npm run seed:match
npm run dev
```

- Frontend (dev): `http://localhost:5173`
- Backend API & WS: `http://localhost:3000` (also serves production `client/dist` from one origin after `npm run build`)

### Useful Scripts

| Command | Purpose |
|---|---|
| `npm test` | Run all 45 Vitest test files (2,202 tests) |
| `npm run build` | Build production frontend & service worker (`client/dist`) |
| `BASE_URL=https://... npm run test:live` | Contract + 50-client WS + reconnect replay check using temporary `qa_<timestamp>` users (optional `ADMIN_TOKEN`, `LIVE_DURATION_MS`) |
| `npm run cleanup:qa` | Dry-run preview of temporary `qa_` records (add `-- --confirm` to delete only those records) |
| `npm run check:ai` | Probe configured AI providers (Gemini / Groq) through the gateway |
| `npm run generate:vapid --prefix server` | Print a local VAPID keypair for Web Push |

### Multi-Instance Failover (Docker + Redis + Caddy)

```bash
docker compose up --build -d
# In another shell, test leader failover:
docker compose stop api-1
# api-2 acquires the Redis lease lock and resumes bowling without resetting seq
```

---

## Tech Stack

- **Frontend:** React 19, Vite 6, Tailwind CSS 4, CSS variable themes (Aurora dark & Daylight light), inline SVG charts & flags, `vite-plugin-pwa` (Workbox `injectManifest`)
- **Backend:** Node.js (ESM), Express 5, `ws`, Zod, Helmet, JWT, `bcrypt`
- **Data & Scale:** MongoDB + Mongoose 9, Redis 7 (`ioredis` pub/sub + Lua scripts), Docker Compose, Caddy 2
- **AI & Realtime Extras:** Gemini API + Groq API fallback, `web-push` (VAPID), `/api/tts`, browser SpeechRecognition
- **Testing:** Vitest 5, Supertest, `mongodb-memory-server`, `ws` live harness

---

## Known Limitations

- The live `test:live` metrics above were measured locally against `http://localhost:3000`; run `BASE_URL=https://your-deployed-link npm run test:live` against your hosted URL to capture production network latency.
- Real CricketData.org matches provide score/status snapshots (not true ball-by-ball feeds), so predictions, reactions, charts, and ball-by-ball commentary stay scoped to `demo`.
- Headless browser pixel/computed-contrast E2E checks (Playwright / `jsdom`) are not installed; UI verification in `server/test/spec/m7-ui.test.js` covers pure helpers and source contracts.
