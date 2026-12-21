# Krikbuzz Live

**Krikbuzz Live** is a mobile-first live cricket match web app built with plain JavaScript (ES modules). Fans can view the match scoreboard and leaderboard without logging in, or sign up/log in to unlock interactive features as they roll out (predictions, fan chat, and match Q&A).

> Current status: **Day 1** — project skeleton, authentication, role-based access, security hardening, mobile/desktop UI shell, automated tests, and CI.

---

## Tech Stack

- **Frontend:** React 19, Vite 6, Tailwind CSS v4, CSS variables (`theme.css`)
- **Backend:** Node.js LTS, Express 5, Mongoose 9, Zod 4, bcrypt, jsonwebtoken, Helmet
- **Database:** MongoDB (Atlas or local for development/production; `mongodb-memory-server` for tests)
- **Testing & CI:** Vitest, Supertest, `mongodb-memory-server`, GitHub Actions

---

## Folder Map (Day 1)

```text
Krikbuzz-Live/
├── .env.example                 # Safe template of environment variables
├── .gitignore                   # Ignores node_modules, .env, dist, logs
├── .github/workflows/ci.yml     # CI: runs server tests and client build
├── package.json                 # Root scripts (dev, build, start, test, seed:admin, check:ai)
├── package-lock.json
├── README.md
├── vercel.json                  # Static frontend build config (client/dist)
├── client/
│   ├── index.html               # HTML shell and dark navy theme-color
│   ├── package.json
│   ├── package-lock.json
│   ├── vite.config.js           # Vite dev proxy for /api and /ws (ws: true)
│   └── src/
│       ├── main.jsx             # React entry point
│       ├── App.jsx              # Switches between Match and Login/Signup views
│       ├── index.css            # Tailwind CSS + theme.css import
│       ├── theme.css            # CSS variables (colors, spacing, radii, motion)
│       ├── hooks/
│       │   └── useAuth.js       # Token in localStorage, /api/auth/me check, auto logout on 401
│       └── pages/
│           ├── Login.jsx        # Login / Sign up screen with labels, focus states, errors
│           └── Match.jsx        # Mobile-first score stage, 5 tabs, empty states
└── server/
    ├── package.json
    ├── package-lock.json
    ├── vitest.config.js         # Vitest configuration
    ├── src/
    │   ├── config.js            # Loads .env and validates required env vars
    │   ├── app.js               # Builds Express app (Helmet, 16kb JSON cap, routes, errors)
    │   ├── index.js             # Connects to MongoDB and starts HTTP server
    │   ├── models/
    │   │   └── User.js          # Mongoose User schema + toPublicUser() helper
    │   ├── middleware/
    │   │   ├── auth.js          # requireAuth (Bearer JWT) and requireRole()
    │   │   ├── errors.js        # Single error handler (400 JSON, 413 JSON, no stack traces)
    │   │   └── rateLimit.js     # Failed-login limiter (10 / 15 min per IP + email)
    │   ├── routes/
    │   │   ├── auth.js          # /api/auth/signup, /api/auth/login, /api/auth/me
    │   │   └── simulate.js      # Admin-only POST /api/matches/:id/simulate (501 placeholder)
    │   └── scripts/
    │       ├── seedAdmin.js     # Idempotent CLI script to seed the admin account
    │       └── checkAi.js       # Standalone Gemini key check (not imported by the server)
    └── test/
        ├── helpers/
        │   └── mongo.js         # In-memory MongoDB helper for Vitest
        ├── health.test.js       # Health, error handler, 413 cap, headers, config, check:ai
        ├── auth.test.js         # Signup, login, validation, bcrypt, JWT, failed-login limit
        └── roles.test.js        # /api/auth/me, tampered/expired tokens, simulate RBAC, seedAdmin
```

---

## Local Setup

1. **Copy the environment template** and fill in your own values (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
   Required variables: `MONGODB_URI`, `JWT_SECRET`.
   Required for `seed:admin`: `ADMIN_EMAIL`, `ADMIN_PASSWORD`.
   Optional (Day 4, not required to run today): `GEMINI_API_KEY`, `GROQ_API_KEY`, `CLIENT_ORIGIN`.

2. **Install dependencies:**
   ```bash
   npm install
   npm install --prefix server
   npm install --prefix client
   ```

3. **Seed the admin account and demo match (both are safe to run more than once):**
   ```bash
   npm run seed:admin
   npm run seed:match
   ```

4. **Start both server and client in dev mode:**
   ```bash
   npm run dev
   ```
   - Client: `http://localhost:5173` (proxies `/api` and `/ws` to port `3000`)
   - Server: `http://localhost:3000` (or `PORT` from `.env`)

---

## Key Decisions Locked In

- **1-indexed overs (1..20):** Overs are numbered starting from **1** through **20** (not 0). The first delivery is over `1`, ball `1` (`score.overs: "0.1"`); after 6 legal balls, the next delivery is over `2`, ball `1`.
- **Prediction rules:** Fixed run buckets `["0-5", "6-10", "11-15", "16+"]`. Exact bucket = **10 pts**, neighbouring bucket (one step away in either direction, `|diff| === 1`) = **3 pts**, anything else = **0 pts**.
- **Lock-before-ball-1:** Each over locks atomically *before* its first ball is bowled (timestamp stored in `Match.overLocks`), so late predictions (`createdAt >= lockedAt`) are rejected with `409` or voided at scoring time. If an innings ends mid-over, runs made so far are scored; unstarted future overs are voided. Scoring is idempotent and runs *after* ball broadcast so delivery never waits.
- **SHA-1 Git repository:** Standard SHA-1 object format for compatibility across tools and hosts.
- **Mongoose:** MongoDB ODM used for schemas, unique indexes, and data modeling.
- **Express serving `client/dist` in single-service deploy:** The production target serves the built React app (`client/dist`), `/api`, and `/ws` from one domain under Express so there are no CORS issues.

---

## Current API Endpoints (Day 3)

| Method | Path | Access | Behaviour |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Anyone | Returns exact `{"status":"ok"}` (`200`) |
| `POST` | `/api/auth/signup` | Anyone | `{ email, password, name }` → `201 { token, user }` (forces `role: "fan"`, `400` bad input, `409` duplicate email) |
| `POST` | `/api/auth/login` | Anyone | `{ email, password }` → `200 { token, user }` (`401` same message for wrong email/password, `429` after 10 failed attempts / 15 min per IP + email) |
| `GET` | `/api/auth/me` | Authenticated | Returns `{ id, email, name, role }` (`401` missing/invalid/expired token) |
| `GET` | `/api/matches` | Anyone | Returns `{ matches }` with `cycle`, `lastSeq`, `innings`, `target`, `lockedOver`, `nextPredictOver`, and `score` |
| `GET` | `/api/matches/:id/balls?since=` | Anyone | Returns `{ balls }` with `seq > since` (strict non-negative integer; `400` invalid, `404` unknown match) |
| `POST` | `/api/matches/:id/simulate` | Admin only | Bowls one ball via single writer (`401` no/bad token, `403` fan, `201` ball object) |
| `POST` | `/api/matches/:id/predictions` | Authenticated | `{ over, bucket, innings? }` → `201` prediction (`400` bad input, `404` unknown match, `409` locked / wrong over / duplicate) |
| `GET` | `/api/matches/:id/predictions/me` | Authenticated | Returns caller's latest 40 predictions (`401` no token, `404` unknown match) |
| `GET` | `/api/matches/:id/leaderboard` | Anyone | Returns top 50 ranked fans across all cycles (no `email` or `passwordHash`) |

## WebSocket Endpoint (`/ws?matchId=&since=`)

Plain WebSocket (`ws`, not Socket.IO) with batched replay + `ws.pending` gap protection. Message `type` values:

- `ball` — Live and replayed deliveries with point-in-time `score` snapshot.
- `over_lock` — Sent before ball 1 of an over (`cycle`, `innings`, `lockedOver`, `nextPredictOver`, `lockedAt`).
- `over_complete` — Sent after an over ends or innings finishes mid-over (`cycle`, `innings`, `over`, `actualRuns`, `actualBucket`).
- `leaderboard` — Updated top-50 leaderboard broadcast after each scored over.

*(All `user` responses contain only `{ id, email, name, role }` — never `passwordHash`. Error responses always use `{ "error": "..." }` with no stack traces. JSON request bodies are capped at `16kb`.)*

---

## Testing & Useful Commands

- **Run full test suite (Vitest + Supertest + `mongodb-memory-server` — never touches your real DB):**
  ```bash
  npm test
  ```
- **Run 50-client WebSocket load test:**
  ```bash
  node loadtest.mjs wss://YOUR_DOMAIN 60000
  ```
- **Build the client for production:**
  ```bash
  npm run build --prefix client
  ```
- **Standalone AI key check (optional; never imported by the server):**
  ```bash
  npm run check:ai
  ```
