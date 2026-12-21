# Krikbuzz Live

**Krikbuzz Live** is a mobile-first live cricket match web application built with React, Node.js, Express, MongoDB, and plain WebSockets (`ws`) in pure JavaScript (ES modules).

Fans can watch live ball-by-ball updates, check the live scoreboard and leaderboard without signing in, and create an account to predict the runs in each upcoming over before ball 1 is bowled.

---

## Core Design Principles

1. **Save first, then broadcast** — MongoDB and each delivery's monotonically increasing `seq` number are the source of truth. WebSockets are only the fast delivery pipe.
2. **Code produces numbers** — Every run, wicket, extra, over transition, run rate, prediction score, and leaderboard rank is calculated deterministically by pure JavaScript functions.
3. **Single-writer simulation** — A promise queue serializes scheduled deliveries and manual admin bowls so sequence numbers never collide or skip.
4. **Trap-proof live replay** — Reconnecting clients join the match room and buffer live deliveries *before* reading missed balls from MongoDB, guaranteeing zero gaps and zero duplicates.
5. **Non-blocking scoring** — Ball broadcasts fire immediately after database writes succeed; prediction scoring and leaderboard aggregation run afterward inside isolated error handling.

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
- **Plain WebSocket Live Feed & Replay**
  - Mounted at `/ws?matchId=&since=` using the `ws` library (not Socket.IO).
  - Replays historical balls in `200`-ball batches while buffering live deliveries in `ws.pending`, then drains synchronously with deduplication.
  - 30-second ping/pong heartbeat and slow live-client protection (`bufferedAmount > 1MB`).
  - Reconnecting React hook with exponential backoff + jitter, `online`/`offline` handling, gap-triggered resync, and a delayed `"Reconnecting…"` banner.
- **Next-Over Predictions & Live Leaderboard**
  - Overs are **1-indexed** (`1..20`) and lock atomically *before* ball 1 is bowled.
  - Fixed run buckets: `["0-5", "6-10", "11-15", "16+"]`.
  - Scoring: **10 pts** exact match, **3 pts** neighbouring bucket (`|diff| === 1`), **0 pts** otherwise.
  - Unique compound index prevents duplicate predictions even under concurrent requests.
  - Late predictions (`createdAt >= lockedAt`) are voided at scoring time; partial overs (mid-over innings end) score runs made so far; unstarted future overs are voided.
  - Top-50 leaderboard aggregates points across all match cycles, breaks ties deterministically, drops deleted users, and never exposes `email` or `passwordHash`.
- **Mobile-First UI**
  - Dark navy sports-streaming theme with CSS custom properties (`theme.css`), blue-to-pink accent gradient for primary actions and active tabs, and red reserved strictly for the `LIVE` badge and wickets.
  - Responsive `360px` phone-first layout with sticky score stage, horizontally scrollable over-balls strip, fixed bottom navigation bar, keyboard-accessible tabs (`ArrowLeft`, `ArrowRight`, `Home`, `End`), loading skeletons, empty states, error retry banner, `prefers-reduced-motion` support, and `aria-live="polite"` announcements for wickets and over totals.
  - **Chat** and **Ask** tabs are currently present as placeholder views.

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
├── .github/workflows/ci.yml         # CI: runs server tests and client build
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
│       │   └── matchState.js        # Pure ball merging, over filter, backoff helpers
│       ├── hooks/
│       │   ├── useAuth.js           # Token persistence, /api/auth/me check, 401 logout
│       │   └── useMatchSocket.js    # Auto-reconnecting plain WebSocket hook
│       ├── components/
│       │   ├── Scoreboard.jsx       # Sticky score stage, target chase math, over circles
│       │   ├── BallFeed.jsx         # Ball-by-ball commentary cards keyed by seq
│       │   ├── Predict.jsx          # Next-over bucket picker and personal prediction history
│       │   └── Leaderboard.jsx      # Public top-50 ranked standings table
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
    │   ├── index.js                 # HTTP server, MongoDB, simulator, WS hub, graceful shutdown
    │   ├── domain/
    │   │   ├── stats.js             # formatOvers, calcRunRate, getScoreSummary
    │   │   ├── applyBall.js         # Pure T20 scoring engine, event replay, template commentary
    │   │   └── scorePrediction.js   # Bucket mapping and 10/3/0 scoring rules
    │   ├── models/
    │   │   ├── User.js              # Users schema + toPublicUser() allowlist
    │   │   ├── Match.js             # String _id match schema, state snapshot, overLocks
    │   │   ├── Ball.js              # Unique seq + 24h TTL indexes + toPublicBallMessage()
    │   │   └── Prediction.js        # Unique pick index, idempotent scoring, voiding, leaderboard
    │   ├── middleware/
    │   │   ├── auth.js              # Bearer JWT verification and role guard
    │   │   ├── errors.js            # Single JSON error handler (400/413/4xx/500, no stack traces)
    │   │   └── rateLimit.js         # Sliding-window failed-login limiter
    │   ├── realtime/
    │   │   └── hub.js               # Plain ws room hub, batched replay, heartbeat
    │   ├── routes/
    │   │   ├── auth.js              # Signup, login, and /me routes
    │   │   ├── matches.js           # Match summary and ordered balls replay routes
    │   │   ├── predictions.js       # Submit prediction, personal history, and leaderboard
    │   │   └── simulate.js          # Admin-only single-writer manual delivery endpoint
    │   ├── sim/
    │   │   └── simulator.js         # Single-writer queue, over locking, save-first loop, recovery
    │   └── scripts/
    │       ├── seedAdmin.js         # Idempotent admin seeding CLI
    │       ├── seedMatch.js         # Idempotent demo match seeding CLI
    │       └── checkAi.js           # Standalone optional Gemini key test script
    └── test/
        ├── helpers/mongo.js         # Shared mongodb-memory-server lifecycle helper
        ├── auth.test.js             # Signup, login, validation, bcrypt, JWT, rate limiting
        ├── domain.test.js           # T20 scoring, extras, rotation, innings/cycle transitions
        ├── health.test.js           # Health, JSON errors, 413 cap, headers, config, check:ai
        ├── matches.test.js          # Matches, balls?since=, and admin simulate contract tests
        ├── matchState.test.js       # Client ball merging, over strip, reconnect backoff
        ├── predictions.api.test.js  # Prediction REST API, concurrency, RBAC, CSP tests
        ├── predictions.db.test.js   # Unique index, idempotent scoring, voiding, leaderboard
        ├── predictions.domain.test.js # Bucket boundaries, 10/3/0 scoring, RangeError checks
        ├── roles.test.js            # /me, tampered/expired tokens, simulate RBAC, seedAdmin
        ├── simulator.test.js        # Serialization, save-first, partial-failure healing, restart
        ├── simulator.predictions.test.js # Over locks, ball-6 scoring order, mid-over endings
        └── ws.test.js               # Validation 1008, batched replay, race test, E2E pipe
```

---

## Local Setup

1. **Create `.env` from the template** (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
   Fill in `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`.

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

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | HTTP/WebSocket server port |
| `MONGODB_URI` | **Yes** | — | MongoDB connection string (Atlas or local) |
| `JWT_SECRET` | **Yes** | — | Secret key used to sign and verify JWTs |
| `ADMIN_EMAIL` | For `seed:admin` | — | Email for the seeded admin account |
| `ADMIN_PASSWORD` | For `seed:admin` | — | Password for the seeded admin account |
| `SIMULATOR_ENABLED` | No | `true` | Set to `false` to disable automatic ball generation |
| `BALL_INTERVAL_MS` | No | `2500` | Delay in milliseconds between simulated deliveries |
| `GEMINI_API_KEY` | No | — | Used only by the standalone `npm run check:ai` script |
| `GROQ_API_KEY` | No | — | Optional placeholder reserved for future use |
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

---

## Testing, Load Testing & Scripts

| Command | Description |
| --- | --- |
| `npm test` | Runs all 12 Vitest suites (99 tests) using Supertest and `mongodb-memory-server` — never touches your real database |
| `npm run build` | Installs client dependencies (including dev tools) and builds `client/dist` with Vite |
| `npm run start` | Runs the Express + WebSocket server |
| `npm run seed:admin` | Creates the admin account from `ADMIN_EMAIL` / `ADMIN_PASSWORD` (idempotent) |
| `npm run seed:match` | Seeds the `demo` match without overwriting existing progress (idempotent) |
| `node loadtest.mjs wss://YOUR_DOMAIN 60000` | Opens 50 concurrent WebSocket clients and reports `{ got, min, worst, gaps, duplicates, errors, openCount }` |
| `npm run check:ai` | Optional standalone script to verify `GEMINI_API_KEY` (never imported by the server) |

---

## Security Notes

- Passwords are stored exclusively as `bcrypt` hashes; public user responses expose only `{ id, email, name, role }`.
- `Ball` and `Prediction` responses use explicit field allowlists (`toPublicBallMessage`, `toPublicPrediction`) so internal fields never leak.
- Helmet sets secure HTTP headers with `x-powered-by` disabled and a Content Security Policy allowing same-origin requests plus `ws:`/`wss:`.
- `express.json({ limit: '16kb' })` protects against oversized payloads (`413` JSON) and malformed JSON (`400` JSON).
- Express sets `trust proxy` to `1` so client IP rate limiting works behind a reverse proxy.
- MongoDB's `balls` collection uses a 24-hour TTL index on `createdAt` to bound storage; trade-off is that WebSocket replay covers the last 24 hours.
