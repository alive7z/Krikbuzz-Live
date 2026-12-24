# Krikbuzz Live

A real-time T20 cricket companion built for fans who want live scores, ball-by-ball commentary, next-over predictions, moderated chat, match Q&A, and charts — without stale numbers, missed balls on reconnect, or made-up AI stats.

**Live demo:** https://krikbuzz-live-1-k11t.onrender.com/

> **Honest data note:** The live `demo` match is a **simulated T20 game** using **fictional player names** so it runs non-stop every 2.0–2.2 seconds. When CricketData.org is configured, real matches are fetched by the backend, cached in MongoDB, labelled read-only, and kept strictly separate from `demo` (grouped by **T20 / ODI / Test** with **LIVE / Upcoming / Finished** status).

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/themes-showcase.png" alt="Krikbuzz Live mobile UI in Aurora Dark and Daylight Light themes" width="720" />
</p>
<p align="center"><sub><b>Aurora Dark</b> &nbsp;·&nbsp; <b>Daylight Light</b></sub></p>

---

## Why I Built It This Way (3 Core Rules)

Most live sports demos look fine until someone drops their Wi-Fi, clicks twice on a button, or asks an AI a tricky question. Everything in this repo follows three simple rules:

1. **Save first, then broadcast.** Every ball is written to MongoDB with a rising integer `seq` before it goes out over WebSocket. If a fan loses connection and comes back with `?since=<seq>`, they get every missed ball in exact order before live balls resume.
2. **Code does the math; AI only writes words.** Scores, overs (legal balls only), run rates, scorecards, Manhattan/Worm charts, win probability, streaks, badges, and Ask numbers are all calculated by plain JavaScript from stored data. AI only handles phrasing, commentary, moderation verdicts, and intent detection.
3. **AI never slows down the live feed.** Commentary batching, innings summaries, push alerts, and voice clips all run asynchronously with timeouts, daily budgets, and clean template fallbacks. If an AI provider is slow or down, the match keeps bowling on schedule.

---

## What It Does

| Area | What you get |
|---|---|
| **Live Match Engine (`M2`, `M3`)** | Deterministic T20 state machine running a continuous 2.0–2.2 s `demo` loop across innings and cycles. Every ball gets a monotonic `seq`, streams safely from `/balls?since=` (no 1,000-row cap), and reaches fans over `WS /ws?matchId=demo&since=<seq>`. Emoji reactions (`four`, `six`, `wicket`, `fire`) are batched every 500 ms so spamming never hammers the DB. |
| **Auth & Roles (`M1`)** | Email/password signup and login with `bcrypt` + JWT. Signup always forces `role: "fan"` on the server (role injection is ignored). Admin-only actions like `/simulate` enforce `403` for fans, and routes follow strict status order (`401 → 400 → 429 → 422 → 201`). |
| **Next-Over Predictions (`M4`)** | Fans predict the next over's runs (`0-5`, `6-10`, or `11+`). The over locks automatically on ball 1 (including wides), one pick per fan per over, scored after the over (`10` exact, `3` adjacent bucket, `0` miss). Handles cycle rollovers, voided overs, and live leaderboard ties with streaks and badges (`Century Club`, `Half-Century`, `Consistent`, `Sharpshooter`, `On Fire`). |
| **Moderated Fan Chat (`M5`)** | Real-time chat capped at 5 messages per 10 seconds (sliding window). Abuse is caught in two layers: a fast local filter (English, Hindi/Devanagari combining marks, Hinglish, leetspeak, spacing, zero-width tricks) followed by AI moderation. Blocked messages return `422`. |
| **AI Commentary & Match Q&A (`M6`)** | Dual-language (`EN` / `Hinglish`) template commentary upgraded asynchronously in 6-ball AI batches. A strict `numberCheck` rejects invented digits, words, or milestones across English, Hinglish, Hindi number words, and Devanagari digits (`०–९`). **Ask** answers 14 match intents from verified MongoDB data, ignores any hallucinated AI numbers, and refuses off-topic, past/future, or prompt-injection questions. |
| **Scorecards, Charts & UI (`M7`)** | Mobile-first layout checked down to `360px` and up to desktop, with **Aurora** dark and **Daylight** light themes (saved locally, zero flash on load). Includes a **Feed** (latest 2 overs by default + filter chips), full **Scorecard** (batting, bowling, extras, FoW, yet to bat), **Charts** (Manhattan, Worm, CRR/RRR/Projected), a deterministic **Win Probability Bar** (labelled *Model estimate*), keyboard navigation, ARIA live regions, and proper loading/empty/error states. |
| **Real Matches Isolation** | `GET /api/matches` returns only simulated matches (`source !== 'cricketdata'`) with `"demo"` first, and `GET /api/matches/:id/balls` excludes any `kind: 'snapshot'` rows. Real CricketData matches live strictly in `ExternalCache` and are served only through `GET /api/live-scores`. |
| **Multi-Instance Scaling (`G1`)** | Omit `REDIS_URL` for a simple single Node process. Set `REDIS_URL` (or run `docker compose up --build`) for two API instances behind Caddy with Redis pub/sub fan-out, atomic Lua lease leader election, leader-only background jobs, distributed rate limits, and non-leader `/simulate` forwarding. |
| **AI Innings Summary (`G2`)** | Built from 3 code-selected highlights (top scorer, best bowler, highest-scoring over). Every generated line passes number verification before saving on the match; if AI fails or hallucinates, a verified template summary is used instead. |
| **Bonus Extras** | Opt-in VAPID Web Push alerts (wickets, 50/100 milestones ignoring extras, innings end, 10 s cooldown, auto-cleanup on `410`), offline PWA scorecard shell (`injectManifest`), live **Status** telemetry drawer (`/api/status`), serialized AI voice commentary (`/api/tts`, finishes the current ball before playing the latest queued ball), and browser SpeechRecognition voice Ask. |

---

## How It Works

```mermaid
flowchart LR
  C["Clients (React 19 PWA)"] -->|"HTTPS / WSS"| P["Caddy Reverse Proxy"]
  P --> A1["api-1 (Express 5 + ws)"]
  P --> A2["api-2 (Express 5 + ws)"]
  A1 <-->|"Pub/Sub · Lua Lock · Rate Limit"| R[("Redis 7")]
  A2 <-->|"Pub/Sub · Lua Lock · Rate Limit"| R
  A1 -->|"Source of truth"| M[("MongoDB")]
  A2 -->|"Source of truth"| M
  A1 -.->|"Async, budgeted, non-blocking"| AI["AI Gateway (Gemini / Groq)"]
  A1 -.->|"Cached separately in ExternalCache"| CD["CricketData.org API"]
```

- **Clean data boundary:** The simulated `demo` match owns `Match` (`_id: "demo"`) and `Ball`. External CricketData matches are stored separately in `ExternalCache` (`_id: "cricketdata_current_matches"`) so real-world API snapshots can never pollute `demo` scores, balls, predictions, or charts.
- **Zero-crash cold start:** On startup (when `SIMULATOR_ENABLED` is true), an idempotent `ensureDemoMatch()` seeds `"demo"` using `$setOnInsert` so a brand-new empty MongoDB database boots cleanly without ever overwriting an existing live match.
- **Self-healing reconnects:** Clients track the last `seq` they saw. On reconnect, the server replays missed balls directly from MongoDB in ascending order before attaching the socket to the live stream.

---

## Verification & Real Numbers

I tested this both against in-memory specs and against real concurrent WebSocket clients so there are no guesses here.

### 1. Automated test suite (`npm test`)

- **48 test files · 2,216 tests passing · 15.22 s** (Vitest + Supertest + `mongodb-memory-server` + fake clocks — no live network or AI quota used in CI).
- **Client production build (`npm run build --prefix client`):** `vite build` in **458 ms**, PWA `injectManifest` service worker in **42 ms** (12 precached shell assets, `454.03 KiB`).
- **Requirement traceability ([TRACE.md](TRACE.md)):**
  - `M1` Auth & roles (**239**) · `M2` Live feed (**227**, including real-match and snapshot exclusion tests) · `M3` Realtime & reconnect (**220**) · `M4` Predictions (**206**) · `M5` Chat & moderation (**251**) · `M6a` Commentary & `numberCheck` (**205**) · `M6b` Ask & refusals (**325**) · `G2` Innings summary (**114**) · `M7` UI & accessibility (**62**) · `G1` Redis cluster & failover (**62**) · `Bonus` Push, voice & SW (**62**).
- `server/test/simulator.test.js` uses an injected clock and fake timers — verified **20/20 consecutive passes** (`9/9` cases each) with zero sleep flakiness.

### 2. Local 50-client live test (`npm run test:live`)

Run against `http://localhost:3000` (50 concurrent WebSocket clients, 25 dropped mid-run for 3.5 s and reconnected with `?since=`):

| Metric | Result | What it measures |
|---|---:|---|
| Contract checks | **26 pass · 0 fail · 1 skip** | Admin `201` simulate skipped when `ADMIN_TOKEN` is unset |
| Total deliveries (`got`) | **350** | Across 50 simultaneous sockets (`openCount: 50`) |
| Sequence integrity | **gaps: 0 · duplicates: 0 · errors: 0** | Every client saw strictly rising `seq` values |
| Reconnect replay | **reconnected: 25 · replayed: 100** | All 25 dropped clients caught up cleanly via `?since=` |
| **Live delay** | **2–6 ms** (`liveWorst: 6 ms`) | Delivery latency on always-online clients |
| **Replay after reconnect** | **`replayWorst: 1734 ms`** | Age of missed balls replayed after the 3.5 s offline window |

### 3. Hosted Render verification (`https://krikbuzz-live-1-k11t.onrender.com`)

- **50-client WebSocket load test (`loadtest.mjs`):** `openCount: 50`, `got: 1199`, `gaps: 0`, `duplicates: 0`, `errors: 0`, `reconnected: 25`, `replayed: 500`.
- **Contract checks:** Auth role-forcing, `/balls?since=` ordering and `400` on junk, concurrent prediction duplicate handling (`[201, 409]`), locked-over `409`, chat `401 / 422 / 201×5 / 429 + Retry-After`, Ask exact refusal on 2019 World Cup and prompt-injection blocking, and security headers (`no x-powered-by`, malformed JSON `400`, >16 kb `413`, no secret keys in `/api/status`) all passed.
- **10-minute stability & AI check:** `240` balls received, `0` disconnects, `0` gaps, `0` duplicates, `maxGapMs: 3089 ms` (2 intervals slightly over 3 s), and AI commentary upgraded **33** lines in the first 2 minutes (**183/240** total).

### Bugs caught and fixed while building the test suite

1. Double-space `Bearer  <token>` headers previously passed auth middleware.
2. Spaced/dotted multi-word threats and Devanagari combining-mark splits slipped past the local chat filter.
3. `"half-century"` accidentally tripped the `\bcentury\b` rule, and valid `"fifty"` commentary lines were rejected.
4. Natural `score` questions missed the Ask matcher, and thrown AI errors could bypass fallback handling.
5. `simulator.test.js` occasionally flaked under parallel CPU load until rewritten with an injected clock.
6. The leaderboard table clipped the `POINTS` column on narrow screens; rebuilt as responsive rounded grid rows.
7. During rolling deploys in single-instance mode, overlapping containers hitting `E11000` halted the demo simulator; single mode now auto-resyncs from the latest DB `seq` and keeps bowling.

---

## API & WebSocket Contract

| Method & Path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | Public | Liveness probe (`{"status":"ok"}`) |
| `GET /api/status` | Public | Non-sensitive operational telemetry (2 s cached; zero keys/URIs/PII) |
| `POST /api/auth/signup` · `/login` | Public | Returns `{ token, user }` (signup always forces `role: "fan"`) |
| `GET /api/auth/me` · `PATCH` | JWT | Current authenticated user / update display name (1–40 chars) |
| `GET /api/matches` | Public | Simulated match list with `"demo"` first, live score & win probability |
| `GET /api/live-scores` | Public | Cached read-only CricketData matches (`ExternalCache`) |
| `GET /api/matches/:id/balls?since=` | Public | Streamed balls after `seq` (no cap, excludes `kind: "snapshot"`) |
| `GET /api/matches/:id/scorecard?full=true` | Public | Live or full batting, bowling, extras, and FoW scorecard |
| `GET /api/matches/:id/analytics` | Public | Manhattan, Worm, CRR/RRR/Projected (2 s cached) |
| `POST /api/matches/:id/predictions` | JWT | Submit `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `GET /api/matches/:id/predictions/me` | JWT | User picks (`?scope=current\|all`) + streaks & badges |
| `GET /api/matches/:id/leaderboard` | Public | Top 50 rankings with streaks & badges (no `email`/`passwordHash`) |
| `GET /api/matches/:id/chat` · `POST` | Public / JWT | Chat history; moderated send (`5/10 s`, `422` on abuse) |
| `POST /api/matches/:id/ask` | JWT | Verified match Q&A (`10/60 s`) returning `{ answer }` |
| `POST /api/matches/:id/reactions` | JWT | Batched emoji reaction (`12/5 s`, `demo` only, no DB write per tap) |
| `POST /api/matches/:id/simulate` | Admin | Advance `demo` by one ball (leader-forwarded in cluster mode) |
| `POST /api/tts` | JWT | Budgeted, cached voice commentary audio (`5/min` per user) |
| `GET /api/push/public-key` · `POST /subscribe` · `DELETE /unsubscribe` | Public / JWT | VAPID Web Push subscriptions (HTTPS host allowlist, max 5 devices) |
| `WS /ws?matchId=demo&since=<seq>` | Public | Live ball/event stream with ordered missed-ball catch-up |

---

## Security & AI Guardrails

- **HTTP hardening:** Helmet CSP (`connect-src 'self' ws: wss:`, `worker-src 'self'`, `manifest-src 'self'`), `x-powered-by` disabled, `16kb` JSON body limit, exact-origin CORS when `CLIENT_ORIGIN` is set, single-space `Bearer` parsing.
- **No secret leakage:** API keys stay server-side only (never in client bundles or query strings), are stripped/redacted from logs and errors, and `/api/status` returns only safe operational counters.
- **Abuse & SSRF protection:** Web Push endpoints must be HTTPS on official browser push hosts (blocking `localhost`, private IPs, and spoofed suffixes). Incoming WebSocket reaction messages are capped at 200 bytes, restricted to known types, and rate-limited to 5/s per socket.
- **AI safety:** Per-feature UTC daily budgets (`AI_BUDGET_*`), shared timeouts, automatic provider fallback, and strict numeric verification across English, Hinglish, Hindi number words, and Devanagari digits.
- **Service worker safety:** Uses Workbox `injectManifest` to precache only static shell files — never caches `/api`, `/ws`, or `POST` requests.

---

## Run Locally in 2 Minutes

```bash
npm install
npm install --prefix server
npm install --prefix client
cp .env.example .env   # add MONGODB_URI, JWT_SECRET, and optional AI/CricketData/VAPID keys
npm run seed:admin
npm run seed:match     # optional: server startup also auto-seeds "demo" safely if empty
npm run dev
```

- **Frontend (dev):** `http://localhost:5173`
- **Backend API & WS:** `http://localhost:3000` (also serves the production `client/dist` build from one origin)

### Multi-instance failover (Docker + Redis + Caddy)

```bash
docker compose up --build -d
# Test leader failover in another terminal:
docker compose stop api-1
# api-2 takes over the Redis lease lock and keeps bowling without resetting seq
```

### Key environment variables

See [.env.example](.env.example) for the full template (never commit `.env`):

- **Core:** `PORT`, `MONGODB_URI`, `JWT_SECRET`, `CLIENT_ORIGIN`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`
- **Simulator:** `SIMULATOR_ENABLED`, `BALL_INTERVAL_MIN_MS` (`2500`), `BALL_INTERVAL_MAX_MS` (`2500`)
- **Scaling (optional):** `REDIS_URL` (enables cluster mode)
- **AI (optional):** `AI_ENABLED`, `AI_PRIMARY_PROVIDER`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `GROQ_API_KEY`, `GROQ_MODEL`, `AI_BUDGET_MODERATION`, `AI_BUDGET_COMMENTARY`, `AI_BUDGET_ASK`, `AI_BUDGET_SUMMARY`, `AI_BUDGET_TTS`, `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE`
- **Real matches (optional):** `CRICKET_DATA_ENABLED`, `CRICKETDATA_API_KEY`, `CRICKET_POLL_INTERVAL_MS`, `CRICKET_MAX_DAILY_HITS`, `LIVE_CACHE_SECONDS`
- **Web Push (optional):** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`

### Useful commands

| Command | Purpose |
|---|---|
| `npm test` | Run all 48 Vitest suites (2,216 tests) |
| `npm run build` | Build production frontend & PWA service worker (`client/dist`) |
| `BASE_URL=https://... npm run test:live` | Contract + 50-client WS + reconnect replay check using temporary `qa_<timestamp>` users |
| `node loadtest.mjs wss://... 60000` | 60 s standalone 50-client WebSocket load & reconnect test |
| `npm run cleanup:qa` | Dry-run preview of temporary `qa_` records (`-- --confirm` deletes only those records) |
| `npm run check:ai` | Smoke-test configured Gemini/Groq providers through the AI gateway |
| `npm run generate:vapid --prefix server` | Generate a local VAPID keypair for Web Push |

---

## Project Layout

```text
Krikbuzz-Live/
├── client/src/
│   ├── components/    # Scoreboard, BallFeed, FullScorecard, Charts, WinProbBar,
│   │                  # Predict, Leaderboard, Chat, Ask, OtherMatchesRow, ReactionBar,
│   │                  # TelemetryDrawer, ThemeToggle, PushAlertToggle, InningsSummaryCard
│   ├── hooks/         # useAuth, useMatchSocket (reconnect + seq catch-up)
│   ├── pages/         # Match, Login
│   ├── utils/         # matchState, offlineSnapshot, soundEffects, theme, voiceAsk, voiceCommentary
│   ├── config.js      # apiUrl / wsUrl (same-origin default or VITE_* override)
│   ├── sw.js          # Workbox injectManifest service worker
│   └── theme.css      # Aurora (dark) & Daylight (light) CSS variables
├── server/src/
│   ├── ai/            # gateway, commentary, ask, summary, moderate, localFilter, numberCheck
│   ├── domain/        # applyBall, stats, scorePrediction, winProbability
│   ├── live/          # cricketDataSync (writes ExternalCache only)
│   ├── middleware/    # auth, errors, rateLimit (memory / Redis Lua)
│   ├── models/        # Match, Ball, User, Prediction, Message, PushSubscription, ExternalCache
│   ├── push/          # VAPID pushService
│   ├── realtime/      # WebSocket hub, Redis pub/sub, batched reactions
│   ├── routes/        # auth, matches, liveScores, predictions, chat, ask, reactions, simulate, push, tts, status
│   ├── sim/           # simulator (injectable clock), Redis leader election
│   └── scripts/       # seedAdmin, seedMatch (ensureDemoMatch), checkAi, generateVapid, cleanupQa
├── server/test/spec/  # 1,973 requirement-mapped spec tests (see TRACE.md)
├── Dockerfile         # Single-origin production image (server + built client/dist)
├── docker-compose.yml # Two API instances + Redis 7 + Caddy 2
├── Caddyfile          # Reverse proxy config
├── vercel.json        # Static hosting + /api/* rewrite helper
├── test-live.mjs      # Live contract + 50-client test runner
└── loadtest.mjs       # Standalone WS load & reconnect harness
```

---

## Tech Stack

- **Frontend:** React 19, Vite 6, Tailwind CSS 4, CSS custom property themes (Aurora dark & Daylight light), inline SVG charts & flags, `vite-plugin-pwa` (Workbox `injectManifest`)
- **Backend:** Node.js (ESM), Express 5, `ws`, Zod, Helmet, JWT, `bcrypt`
- **Database & Scaling:** MongoDB + Mongoose 9, Redis 7 (`ioredis` pub/sub + Lua scripts), Docker Compose, Caddy 2
- **AI & Extras:** Gemini API + Groq API fallback, `web-push` (VAPID), `/api/tts`, browser SpeechRecognition
- **Testing:** Vitest 5, Supertest, `mongodb-memory-server`, `ws` live harnesses

---

## Known Limitations & Honest Notes

- **Single-origin deployment works best:** Hosting everything on Render serves HTML, `/api/*`, and `wss://.../ws` from one origin. Vercel's static proxy rewrites `/api/*` fine, but cannot proxy raw WebSocket upgrades (`wss://.../ws`).
- **Live Render timing & WS close edge cases:** During a 10-minute check on Render, 2 of 240 ball intervals reached ~3.09 s (just over 3 s), and invalid WS query handshakes (`since=abc`, missing `matchId`) stayed open or delayed closing behind Render's proxy (closes cleanly with code `1008` locally in ~11 ms).
- **Snapshot-only real matches:** CricketData.org returns score/status snapshots rather than ball-by-ball streams, so predictions, reactions, charts, and ball-by-ball commentary stay on `demo`.
- **Browser E2E tooling:** UI tests in `server/test/spec/m7-ui.test.js` verify pure helpers and source contracts; headless browser pixel/contrast checks (Playwright / `jsdom`) are not currently installed.

---

## Feature Status

| Requirement | Status | Live on Render? | Notes |
|---|---|---|---|
| **M1** Auth & roles (`fan`, `admin`) | Done | Yes | Signup always sets `role: "fan"`; admin routes return `403` for fans. |
| **M2** Live feed & scorecard | Done | Yes | Sequential balls, legal-ball overs, real matches kept separate. |
| **M3** Realtime WS & replay | Done | Yes | `since=<seq>` catch-up; handles overlapping deploys (`E11000` auto-resync). |
| **M4** Predictions & leaderboard | Done | Yes | Locks at ball 1, one pick per over, `10/3/0` scoring, streaks & badges. |
| **M5** Fan chat, rate limit & moderation | Done | Yes | `5/10 s` limit, local abuse filter, AI moderation (`422`). |
| **M6a** Grounded AI commentary | Done | Yes | EN/Hinglish templates plus async 6-ball AI batches checked for numbers. |
| **M6b** Grounded Ask the match | Done | Yes | 14 code-based intents; refuses questions the data can't answer. |
| **M7** Mobile/desktop UI, a11y & tests | Done | Yes | Aurora dark & Daylight light themes, keyboard nav, ARIA, 2,200+ tests. |
| **G1** Multi-instance Redis pub/sub | Done | Repo / Docker | Covered by spec tests + `docker-compose.yml`; Render runs single mode. |
| **G2** AI innings summary (3 highlights) | Done | Yes | Number-checked highlights with a template fallback. |
| **Bonus** Push, PWA, Voice, Status | Done | Yes | VAPID push, offline scorecard SW, `/api/tts`, Voice Ask, `/api/status`. |

See [ARCHITECTURE.md](ARCHITECTURE.md) for the diagrams, MongoDB collections, and trade-offs.

---

## Test Logins

No real passwords or admin credentials are kept in this repo.

- **Fan account (live or local):** Just sign up inside the app with any email and password. New signups always get the `fan` role, even if `"role": "admin"` is sent in the request.
- **Admin account (local only):** Put `ADMIN_EMAIL` and `ADMIN_PASSWORD` in your local `.env` and run `npm run seed:admin`. Only `POST /api/matches/:id/simulate` needs admin access.
- **Cleaning up test data:** Run `npm run cleanup:qa` (dry run) or `npm run cleanup:qa -- --confirm` to clear `qa_` test records.

---

## AI Usage Log

Built solo with AI help. Every change was reviewed and tested before pushing.

| Area | How I used AI | How I checked it |
|---|---|---|
| **Backend & structure** | Helped scaffold routes, Redis Lua scripts, and module splits (`domain/`, `sim/`, `realtime/`, `ai/`). | Ran 48 Vitest test suites (in-memory MongoDB + Supertest), `test-live.mjs`, and `loadtest.mjs`. |
| **Guardrails (`numberCheck`, `localFilter`)** | Helped list English, Hinglish, and Devanagari digit/abuse edge cases. | Tested against 105+ phrases and 100 seeded innings; caught false positives like `"half-century"` and `"fifty"`. |
| **UI & mobile layout** | Helped refine responsive spacing, Aurora/Daylight CSS variables, SVG charts, and ARIA labels. | Checked production builds, `m7-ui.test.js`, and manual testing on mobile and desktop. |
| **Live bug fixes & docs** | Helped track down CSP script blocking, push notification tag issues, and the deploy-time `E11000` simulator freeze. | Reproduced locally, added regression tests, and checked live on Render after deploying. |

