# Krikbuzz Live

**Krikbuzz Live** is a mobile-first live cricket match web application built with React, Node.js, Express, MongoDB, and plain WebSockets (`ws`) in pure JavaScript (ES modules).

Fans can watch live ball-by-ball updates, check the live scoreboard, read fan chat, and view the leaderboard without signing in. Signed-in fans can predict upcoming overs, join moderated fan chat, and ask live match questions powered by deterministic stats.

---

## Core Design Principles

1. **Save first, then broadcast** — MongoDB and each delivery's monotonically increasing `seq` number are the source of truth. WebSockets are only the fast delivery pipe.
2. **Code produces numbers** — Every run, wicket, extra, over transition, run rate, prediction score, leaderboard rank, and Ask-the-match stat is calculated deterministically by pure JavaScript functions.
3. **AI never blocks the live feed** — Every ball ships immediately with crisp template commentary even if AI keys are missing, budgets are spent, or providers are down.
4. **Single-writer simulation** — A promise queue serializes scheduled deliveries and manual admin bowls so sequence numbers never collide or skip.
5. **Trap-proof live replay** — Reconnecting clients join the match room and buffer live deliveries *before* reading missed balls from MongoDB, guaranteeing zero gaps and zero duplicates.
6. **Non-blocking scoring** — Ball broadcasts fire immediately after database writes succeed; prediction scoring, leaderboard aggregation, and batched commentary run afterward inside isolated error handling.

---

## Features Implemented

- **Authentication & Role-Based Access**
  - Signup and login with `bcrypt` password hashing and 7-day signed JWTs (`{ id, role }`).
  - Public signup ignores any client-sent `role` and always creates a `"fan"`.
  - Admin accounts are provisioned through an idempotent seed script.
  - Failed-login rate limiting (10 failed attempts per 15 minutes per IP + email; successful logins and bad-input requests are not counted).
- **T20 Scoring Engine & Continuous Simulator**
  - Pure, mutation-free scoring logic covering dot balls, runs (`1/2/3/4/6`), wides (with optional running extras), no-balls, byes, leg-byes, wickets (`bowled`, `caught`, `lbw`, `run_out` including non-striker, `stumped`), strike rotation, end-of-over bowler changes, 20-over innings limits, 10-wicket endings, and target chases.
  - Continuous demo match simulator (**Mumbai Meteors `MM`** vs **Jaipur Thunder `JT`**) bowling every 2.5 seconds by default.
  - Demo loops across match `cycle` values without ever resetting `seq`.
  - Rebuilds exact match state, score, strike, `lastSeq`, and over locks from MongoDB on restart.
  - Partial-write self-healing (`needsResync`) prevents `E11000` loops if a match update fails after a ball insert.
  - Zero AI imports in the simulator.
- **Plain WebSocket Live Feed & Replay**
  - Mounted at `/ws?matchId=&since=` using the `ws` library (not Socket.IO).
  - Replays historical balls in `200`-ball batches while buffering live deliveries in `ws.pending`, then drains synchronously with deduplication.
  - 30-second ping/pong heartbeat and slow live-client protection (`bufferedAmount > 1MB`).
  - Reconnecting React hook with exponential backoff + jitter, `online`/`offline` handling, gap-triggered resync, and a delayed `"Reconnecting…"` banner.
- **Next-Over Predictions & Live Leaderboard**
  - Overs are **1-indexed** (`1..20`) and lock atomically *before* ball 1 is bowled.
  - Fixed run buckets: `["0-5", "6-10", "11+"]`.
  - Scoring: **10 pts** exact match, **3 pts** neighbouring bucket (`|diff| === 1`), **0 pts** otherwise.
  - Unique compound index prevents duplicate predictions even under concurrent requests.
  - Late predictions (`createdAt >= lockedAt`) are voided at scoring time; partial overs (mid-over innings end) score runs made so far; unstarted future overs are voided.
  - Top-50 leaderboard aggregates points across all match cycles, breaks ties deterministically, drops deleted users, and never exposes `email` or `passwordHash`.
- **Moderated Fan Chat**
  - Public chronological reads (`GET /api/matches/:id/chat?limit=50`, capped at `100`).
  - Strict `POST` pipeline order: `requireAuth` (`401`) → match exists (`404`) → zod `text` validation (`1..280`, `400`) → sliding-window rate limit (`5` messages / `10s` per `matchId:userId`, `429` + `Retry-After`) → two-stage moderation (`422`) → load real `user.name` from MongoDB & save → broadcast `{ type: "chat", message }` → `201 { message }`.
  - Rate limiting runs *before* moderation so spam floods cannot burn AI quota.
  - Pluggable async sliding-window store (`createSlidingWindowStore`) ready to swap for Redis later without touching routes.
  - Two-stage moderation:
    1. Fast local abuse filter covering English, Hindi (Devanagari), and Hinglish (NFKC, zero-width stripping, leet normalization, repeated-letter collapsing, spaced-single-letter detection, Unicode word boundaries) — instant block with zero AI calls.
    2. AI moderation via the centralized gateway (`2s` timeout, `temperature: 0`, strict zod JSON check), falling back open if AI fails or times out because stage 1 already blocked severe terms.
- **Centralized AI Gateway**
  - Single entry point (`server/src/ai/gateway.js`) using built-in Node `fetch` + `AbortController` with zero extra SDK bloat.
  - Sends `GEMINI_API_KEY` exclusively in the `x-goog-api-key` HTTP header (never in URL query strings) and `GROQ_API_KEY` in `Authorization: Bearer ...`.
  - Shared deadline across providers: tries Gemini first and falls back to Groq *only* if at least `600ms` remain before timeout.
  - Separate UTC-day budgets per feature (`moderation`, `commentary`, `ask`, `summary`), incremented before the network call and reset automatically at midnight UTC so one feature cannot starve another.
  - Never throws, strips secrets and URLs from logs, and returns `reason: "disabled"` cleanly when `AI_ENABLED=false` or keys are absent.
- **Batched 6-Ball AI Commentary & Number Validation**
  - Buffers deliveries per match only while at least 1 WebSocket viewer is connected (`getClientCount(matchId) > 0`), clearing stale buffers when viewers drop to zero.
  - Every 6 balls, queues a single-flight background drain (dropping oldest pending batches when `maxPendingBatches` is hit so stale commentary never piles up).
  - Re-checks viewer count right before calling the AI gateway, sends only verified ball facts, parses strict JSON with zod, ignores unknown or duplicate `seq` values, and validates every line through `numberCheck.js`.
  - **Trade-off:** Template commentary ships immediately with zero delay, and AI upgrades arrive ~15 seconds later in batches of 6. Any line containing unverified numbers, `ball.seq`, `ball.ts`, comma-bypassed digits, unsupported milestones (`dozen`, `fifty`, `half-century`, `century`, `hundred`, `thousand`, `hat-trick`), HTML tags, or length > 220 chars is silently discarded in favor of the template line.
  - Valid lines are **saved to MongoDB first** (`Ball.updateOne`), then broadcast via `{ type: "commentary", seq, commentary }` and faded in smoothly in place on the client.
- **Ask the Match (14 Exact Stats)**
  - 4-step pipeline:
    1. Deterministic regex/pattern fast-path (`matchQuestionPattern`) answering common phrasings with zero AI calls (including optional `1st`/`2nd innings` qualifiers).
    2. AI intent-only JSON classifier (`temperature: 0`, `3.5s` timeout, untrusted data delimiters) returning strictly `{ intent, player, innings }` — any extra fields or numbers from AI are discarded.
    3. Exact MongoDB current-cycle computation + deterministic sentence templates (`server/src/domain/stats.js`), using real cricket rules (wides excluded from batter balls faced, no-balls included, byes/leg-byes excluded from bowler economy, run-outs excluded from bowler wickets, innings-1 player stats preserved during innings 2).
    4. Strict refusal fallback (`"I can't answer that from this match's data."`) for off-topic, invalid, ambiguous-prompt, or failed queries.
  - All 14 supported metrics:
    1. `score` — team score, wickets, overs, and run rate
    2. `target` — target, runs needed, and balls remaining (2nd innings)
    3. `run_rate` — current run rate
    4. `top_scorer` — leading batter by runs (tie-break: fewer balls faced)
    5. `top_wicket_taker` — leading bowler excluding run-outs (tie-break: fewer runs conceded)
    6. `player_runs` — individual batter runs and balls faced
    7. `player_wickets` — individual bowler wickets, runs conceded, and overs
    8. `fours` — innings or per-batter fours count
    9. `sixes` — innings or per-batter sixes count
    10. `extras` — total extras with `wide`, `noball`, `bye`, and `legbye` breakdown
    11. `last_over` — latest completed over (or current in-progress over) runs and wickets
    12. `partnership` — runs (including extras) and legal balls since the last wicket
    13. `strike_rate` — individual batter strike rate
    14. `economy` — individual bowler economy rate
  - Rate limited at `10` requests / `60s` per `matchId:userId` (`429` + `Retry-After`).
- **Mobile-First UI**
  - Dark navy sports-streaming theme with CSS custom properties (`theme.css`), blue-to-pink accent gradient for primary actions and active tabs, and red reserved strictly for the `LIVE` badge and wickets.
  - Responsive `360px` phone-first layout with sticky score stage, horizontally scrollable over-balls strip, fixed bottom navigation bar, keyboard-accessible tabs (`ArrowLeft`, `ArrowRight`, `Home`, `End`), loading skeletons, empty states, error retry banners, `prefers-reduced-motion` support, and `aria-live="polite"` announcements for wickets and over totals.
  - Live **Chat** (public read, login-gated composer, deduped by `msg.id`) and **Ask** (login-gated composer, quick-tap sample chips, optional `micSlot` for future voice input).

---

## Tech Stack

- **Frontend:** React 19, Vite 6, Tailwind CSS v4, CSS variables
- **Backend:** Node.js LTS, Express 5, Mongoose 9, `ws`, Zod 4, `bcrypt`, `jsonwebtoken`, Helmet, `dotenv`
- **Database:** MongoDB (Atlas or local for runtime; `mongodb-memory-server` for automated tests)
- **Testing & CI:** Vitest, Supertest, `mongodb-memory-server`, GitHub Actions

---

## Project Structure

```text
Krikbuzz-Live/
├── .env.example                     # Safe template of environment variables
├── .gitignore                       # Ignores node_modules, .env, dist, logs
├── .github/workflows/ci.yml         # CI: runs server tests (AI_ENABLED=false) and client build
├── loadtest.mjs                     # 50-client WebSocket load test script
├── package.json                     # Root scripts (dev, build, start, test, seed:*, check:ai)
├── package-lock.json
├── README.md
├── vercel.json                      # Static frontend build config (client/dist)
├── client/
│   ├── index.html                   # HTML shell and dark navy theme-color
│   ├── package.json
│   ├── package-lock.json
│   ├── vite.config.js               # Dev proxy for /api and /ws (ws: true)
│   └── src/
│       ├── main.jsx                 # React entry point
│       ├── App.jsx                  # Connects auth, match, and login views
│       ├── index.css                # Tailwind CSS + theme.css import
│       ├── theme.css                # Design tokens (colors, spacing, radii, motion)
│       ├── utils/
│       │   └── matchState.js        # Pure ball/chat merging, commentary patch, over filter, backoff
│       ├── hooks/
│       │   ├── useAuth.js           # Token persistence, /api/auth/me check, 401 logout
│       │   └── useMatchSocket.js    # Auto-reconnecting plain WebSocket hook
│       ├── components/
│       │   ├── Scoreboard.jsx       # Sticky score stage, target chase math, over circles
│       │   ├── BallFeed.jsx         # Ball-by-ball commentary cards with in-place AI upgrades
│       │   ├── Predict.jsx          # Next-over bucket picker and personal prediction history
│       │   ├── Leaderboard.jsx      # Public top-50 ranked standings table
│       │   ├── Chat.jsx             # Moderated fan chat stream and rate-limited composer
│       │   └── Ask.jsx              # Match Q&A with quick-tap chips and micSlot prop
│       └── pages/
│           ├── Login.jsx            # Login and signup forms with labels, focus, and errors
│           └── Match.jsx            # Live match shell, tabs, socket wiring, aria-live announcer
└── server/
    ├── package.json
    ├── package-lock.json
    ├── vitest.config.js             # Vitest configuration
    ├── src/
    │   ├── config.js                # Loads .env and validates required variables
    │   ├── app.js                   # Express app (Helmet, CSP, 16kb JSON cap, routes, errors)
    │   ├── index.js                 # HTTP server, MongoDB, simulator, WS hub, commentary batcher
    │   ├── ai/
    │   │   ├── gateway.js           # Centralized Gemini/Groq gateway, timeouts, daily budgets
    │   │   ├── localFilter.js       # Fast EN/HI/Hinglish abuse filter with evasion normalization
    │   │   ├── moderate.js          # Two-stage moderation (local filter + AI fallback)
    │   │   ├── numberCheck.js       # Strict numeric and milestone validator for commentary
    │   │   ├── commentary.js        # 6-ball batcher with viewer check and save-first updates
    │   │   └── ask.js               # 4-step Ask-the-match pipeline (pattern → AI intent → DB → refusal)
    │   ├── domain/
    │   │   ├── stats.js             # Pure stats helpers and all 14 Ask-the-match metrics
    │   │   ├── applyBall.js         # Pure T20 scoring engine, event replay, template commentary
    │   │   └── scorePrediction.js   # Bucket mapping and 10/3/0 scoring rules
    │   ├── models/
    │   │   ├── User.js              # Users schema + toPublicUser() allowlist
    │   │   ├── Match.js             # String _id match schema, state snapshot, overLocks
    │   │   ├── Ball.js              # Unique seq + 24h TTL indexes + toPublicBallMessage()
    │   │   ├── Prediction.js        # Unique pick index, idempotent scoring, voiding, leaderboard
    │   │   └── Message.js           # Fan chat schema + toPublicMessage() allowlist
    │   ├── middleware/
    │   │   ├── auth.js              # Bearer JWT verification and role guard
    │   │   ├── errors.js            # Single JSON error handler (400/413/4xx/500, no stack traces)
    │   │   └── rateLimit.js         # Login limiter + pluggable async sliding-window store
    │   ├── realtime/
    │   │   └── hub.js               # Plain ws room hub, batched replay, heartbeat
    │   ├── routes/
    │   │   ├── auth.js              # Signup, login, and /me routes
    │   │   ├── matches.js           # Match summary and ordered balls replay routes
    │   │   ├── predictions.js       # Submit prediction, personal history, and leaderboard
    │   │   ├── chat.js              # Ordered chat history and moderated post route
    │   │   ├── ask.js               # Rate-limited Ask-the-match route
    │   │   └── simulate.js          # Admin-only single-writer manual delivery endpoint
    │   ├── sim/
    │   │   └── simulator.js         # Single-writer queue, over locking, save-first loop, recovery
    │   └── scripts/
    │       ├── seedAdmin.js         # Idempotent admin seeding CLI
    │       ├── seedMatch.js         # Idempotent demo match seeding CLI
    │       └── checkAi.js           # Standalone optional Gemini key test script
    └── test/
        ├── helpers/mongo.js         # Shared mongodb-memory-server lifecycle helper
        ├── ai.gateway.test.js       # Budgets, midnight reset, fallback, header key, numberCheck
        ├── ask.api.test.js          # 14 patterns, prompt injection, fake-number guard, rate limit
        ├── auth.test.js             # Signup, login, validation, bcrypt, JWT, rate limiting
        ├── chat.api.test.js         # Chat order, rate limit, local/AI moderation, broadcast
        ├── chat.guard.test.js       # Sliding-window store and EN/HI/Hinglish local filter
        ├── commentary.test.js       # 6-ball batching, viewer skip, save-first, backpressure
        ├── domain.test.js           # T20 scoring, extras, rotation, innings/cycle transitions
        ├── health.test.js           # Health, JSON errors, 413 cap, headers, config, check:ai
        ├── matches.test.js          # Matches, balls?since=, and admin simulate contract tests
        ├── matchState.test.js       # Ball/chat merging, commentary patch, over strip, backoff
        ├── predictions.api.test.js  # Prediction REST API, concurrency, RBAC, CSP tests
        ├── predictions.db.test.js   # Unique index, idempotent scoring, voiding, leaderboard
        ├── predictions.domain.test.js # Bucket boundaries, 10/3/0 scoring, RangeError checks
        ├── roles.test.js            # /me, tampered/expired tokens, simulate RBAC, seedAdmin
        ├── simulator.test.js        # Serialization, save-first, partial-failure healing, restart
        ├── simulator.predictions.test.js # Over locks, ball-6 scoring order, mid-over endings
        ├── stats.ask.test.js        # All 14 cricket metrics, extras, run-outs, innings-1 fallback
        └── ws.test.js               # Validation 1008, batched replay, race test, E2E pipe
```

---

## Local Setup

1. **Create `.env` from the template** (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
   Fill in `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. AI keys are optional — the app runs fully without them.

2. **Install dependencies:**
   ```bash
   npm install
   npm install --prefix server
   npm install --prefix client
   ```

3. **Seed the admin account and demo match** (both scripts are idempotent and safe to run multiple times):
   ```bash
   npm run seed:admin
   npm run seed:match
   ```

4. **Start both server and client together:**
   ```bash
   npm run dev
   ```
   - Frontend: `http://localhost:5173` (proxies `/api` and `/ws` to port `3000`)
   - Backend API & WebSocket: `http://localhost:3000` (or `PORT` from `.env`)

---

## Environment Variables

Matches `.env.example`:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP/WebSocket server port |
| `MONGODB_URI` | **Yes** | — | MongoDB connection string (Atlas or local) |
| `JWT_SECRET` | **Yes** | — | Secret key used to sign and verify JWTs |
| `ADMIN_EMAIL` | For `seed:admin` | — | Email for the seeded admin account |
| `ADMIN_PASSWORD` | For `seed:admin` | — | Password for the seeded admin account |
| `SIMULATOR_ENABLED` | No | `true` | Set to `false` to disable automatic ball generation |
| `SIMULATOR_ENABLED` | No | `true` | Runs the isolated simulated `demo` match feed |
| `BALL_INTERVAL_MIN_MS` | No | `8000` | Min delay (ms) between simulated deliveries (6-ball AI commentary fires ~every 60–90s while viewers are connected) |
| `BALL_INTERVAL_MAX_MS` | No | `15000` | Max delay (ms) between simulated deliveries |
| `BALL_INTERVAL_MS` | No | — | Optional fixed delay (ms) used when min/max are unset (e.g. `2500` for faster judge checks) |
| `AI_ENABLED` | No | `true` | Set to `false` to disable all gateway AI calls |
| `GEMINI_API_KEY` | No | — | Primary AI provider key (sent in `x-goog-api-key` header) |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Gemini model ID (confirm current ID in Gemini console) |
| `GROQ_API_KEY` | No | — | Fallback AI provider key (`Authorization: Bearer`) |
| `GROQ_MODEL` | No | `openai/gpt-oss-20b` | Groq model ID (confirm current ID in Groq console) |
| `AI_BUDGET_MODERATION` | No | `500` | UTC-day AI call cap for chat moderation |
| `AI_BUDGET_COMMENTARY` | No | `2000` | UTC-day AI call cap for batched commentary |
| `AI_BUDGET_ASK` | No | `500` | UTC-day AI call cap for Ask-the-match intent classification |
| `CLIENT_ORIGIN` | No | `http://localhost:5173` | Optional client origin placeholder |

---

## API Reference

### REST Endpoints

| Method | Path | Access | Behaviour |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Anyone | Returns exact `{"status":"ok"}` (`200`) |
| `POST` | `/api/auth/signup` | Anyone | `{ email, password, name }` → `201 { token, user }` (always creates `role: "fan"`; `400` bad input, `409` duplicate email) |
| `POST` | `/api/auth/login` | Anyone | `{ email, password }` → `200 { token, user }` (`401` same message for wrong email/password, `429` after 10 failed attempts / 15 min per IP + email) |
| `GET` | `/api/auth/me` | Authenticated | Returns `{ id, email, name, role }` (`401` missing/invalid/expired token) |
| `GET` | `/api/matches` | Anyone | Returns `{ matches }` with `id`, `teams`, `squads`, `cycle`, `lastSeq`, `innings`, `target`, `status`, `lockedOver`, `nextPredictOver`, and `score` |
| `GET` | `/api/matches/:id/balls?since=` | Anyone | Returns up to `1000` ordered `{ balls }` with `seq > since` (`400` invalid `since`, `404` unknown match) |
| `POST` | `/api/matches/:id/simulate` | Admin only | Bowls one delivery via the shared single writer (`401` no/bad token, `403` fan, `404` unknown match, `503` simulator unavailable, `201` ball object) |
| `POST` | `/api/matches/:id/predictions` | Authenticated | `{ over, bucket, innings? }` → `201` prediction (`400` bad input, `404` unknown match, `409` locked, wrong over/innings, or duplicate) |
| `GET` | `/api/matches/:id/predictions/me` | Authenticated | Returns the caller's latest `40` predictions (`401` unauthenticated, `404` unknown match) |
| `GET` | `/api/matches/:id/leaderboard` | Anyone | Returns top `50` ranked users across all cycles (`404` unknown match; omits `email` and `passwordHash`) |
| `GET` | `/api/matches/:id/chat?limit=50` | Anyone | Returns up to `100` recent `{ messages }` in chronological order (`400` invalid `limit`, `404` unknown match) |
| `POST` | `/api/matches/:id/chat` | Authenticated | `{ text }` → `201 { message }` (`400` bad input, `401` unauthenticated/deleted user, `404` unknown match, `422` blocked by moderation, `429` over 5/10s with `Retry-After`) |
| `POST` | `/api/matches/:id/ask` | Authenticated | `{ question }` → strictly `200 { answer }` (`400` bad input, `401` unauthenticated, `404` unknown match, `429` over 10/60s with `Retry-After`) |

*(Error responses always follow `{"error":"message"}` and never expose stack traces. JSON bodies are capped at `16kb`.)*

### WebSocket Endpoint

Connect with a plain WebSocket client (`ws`) to:

```text
ws://<host>/ws?matchId=demo&since=<optional-non-negative-integer>
```

- Missing/unknown `matchId` or invalid `since` closes with code `1008`.
- Omitted or empty `since` subscribes to live updates only.
- Valid `since` replays missed balls (`seq > since`) in `200`-ball batches, then flushes buffered live balls with zero gaps and zero duplicates.

**Broadcast message types:**

- `ball` — Live and replayed deliveries:
  ```json
  {
    "type": "ball",
    "seq": 1042,
    "innings": 1,
    "over": 4,
    "ball": 3,
    "batter": "A. Rao",
    "bowler": "K. Singh",
    "runs": 4,
    "batRuns": 4,
    "extraRuns": 0,
    "extraType": null,
    "legal": true,
    "wicket": null,
    "score": { "runs": 38, "wickets": 1, "overs": "3.3", "runRate": 10.86 },
    "commentary": "A. Rao drives K. Singh to the rope for four.",
    "ts": 1797830000000
  }
  ```
- `over_lock` — Sent before ball 1 of an over (`cycle`, `innings`, `lockedOver`, `nextPredictOver`, `lockedAt`).
- `over_complete` — Sent after an over ends or an innings ends mid-over (`cycle`, `innings`, `over`, `actualRuns`, `actualBucket`).
- `leaderboard` — Updated top-50 leaderboard emitted after each scored over.
- `chat` — Newly saved and moderated fan chat message (`{ type: "chat", message }`).
- `commentary` — Validated AI commentary upgrade saved to MongoDB before broadcast (`{ type: "commentary", seq, commentary }`).

---

## Testing, Load Testing & Scripts

| Command | Description |
| --- | --- |
| `npm test` | Runs all 18 Vitest suites (148 tests) using Supertest and `mongodb-memory-server` — never touches your real database or live AI APIs |
| `npm run build` | Installs client dependencies (including dev tools) and builds `client/dist` with Vite |
| `npm run start` | Runs the Express + WebSocket server |
| `npm run seed:admin` | Creates the admin account from `ADMIN_EMAIL` / `ADMIN_PASSWORD` (idempotent) |
| `npm run seed:match` | Seeds the `demo` match without overwriting existing progress (idempotent) |
| `node loadtest.mjs wss://YOUR_DOMAIN 60000` | Opens 50 concurrent WebSocket clients and reports `{ got, min, worst, gaps, duplicates, errors, openCount }` (~4–7 balls/client or ~200–350 total deliveries at 8–15s pacing; expects `gaps: 0`, `duplicates: 0`, `worst < 1000 ms`) |
| `npm run check:ai` | Optional standalone script to verify `GEMINI_API_KEY` (never imported by the server) |

---

## Security Notes

- Passwords are stored exclusively as `bcrypt` hashes; public user responses expose only `{ id, email, name, role }`.
- `Ball`, `Prediction`, and `Message` responses use explicit field allowlists (`toPublicBallMessage`, `toPublicPrediction`, `toPublicMessage`) so internal fields never leak.
- AI keys never touch `client/`, `VITE_*` variables, Git, URL query strings, or error logs.
- User chat and Ask questions are rendered purely as React text (never `dangerouslySetInnerHTML`) and passed to AI inside untrusted-data delimiters.
- Helmet sets secure HTTP headers with `x-powered-by` disabled and a Content Security Policy allowing same-origin requests plus `ws:`/`wss:`.
- `express.json({ limit: '16kb' })` protects against oversized payloads (`413` JSON) and malformed JSON (`400` JSON).
- Express sets `trust proxy` to `1` so client IP rate limiting works behind a reverse proxy.
- MongoDB's `balls` collection uses a 24-hour TTL index on `createdAt` to bound storage; trade-off is that WebSocket replay covers the last 24 hours.
