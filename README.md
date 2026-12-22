# Krikbuzz Live

Real-time T20 cricket scoreboard, ball-by-ball feed, predictions, moderated chat, AI commentary, and match Q&A built with React 19, Vite, Express 5, MongoDB, WebSockets, and optional Redis clustering.

> **Important note on data:** The default live match (`demo`) is a **simulated demo**. All player names in the simulated demo squads are **fictional** and generated for demonstration only. Real match listings from CricketData.org (when configured) are read-only, backend-cached, and kept completely separate from the simulated demo.

## Quick start

```bash
npm install
npm install --prefix server
npm install --prefix client
cp .env.example .env   # fill in MongoDB, JWT secret, and optional AI/CricketData keys
npm run seed:admin
npm run seed:match
npm run dev
```

- App (dev): `http://localhost:5173`
- API & WebSocket: `http://localhost:3000` (`/api/health`, `/ws?matchId=demo`)

## Scripts

- `npm test` — Run the full mocked Vitest test suite (`server/`)
- `BASE_URL=https://... npm run test:live` — Run contract tests, 50-client WS load test, and reconnect replay check using temporary `qa_<timestamp>` users
- `npm run cleanup:qa` — Preview temporary `qa_` test records (add `-- --confirm` to delete only those records)
- `npm run build --prefix client` — Build the production frontend & service worker
- `npm run check:ai` — Probe configured AI providers (Gemini / Groq) through the gateway

## 50-client live test results

Measured locally with `BASE_URL=http://localhost:3000 npm run test:live` (18 s window, 50 concurrent WebSocket clients, 25 disconnected mid-run for 3.5 s and reconnected with `?since=`):

- **Deliveries:** `350` received · `gaps: 0` · `duplicates: 0` · `errors: 0` · `openCount: 50` · `reconnected: 25` · `replayed: 100`
- **Live delay:** `2–6 ms` (`liveMin: 2ms`, `liveWorst: 6ms`) — delivery time from ball creation to receipt measured strictly on always-online WebSocket clients.
- **Replay after reconnect:** `replayWorst: 1734ms` — age of missed balls fetched via `?since=` after a client disconnected for 3.5 s and reconnected (includes offline time, not live broadcast lag).

Run `BASE_URL=https://your-deployed-link npm run test:live` to capture the same figures against a deployed environment.

## Security notes

- `/api/tts` requires login (`Authorization: Bearer <token>`), enforces 5 requests/minute per user, a daily budget (`AI_BUDGET_TTS`), and caches clips server-side.
- `/api/status` exposes only non-sensitive operational fields (no secrets, keys, emails, or URIs).
- Incoming WebSocket reaction messages are limited to 200 bytes, known reaction types (`four`, `six`, `wicket`, `fire`), and 5 messages/second per socket; anything else is ignored.
- AI commentary validates numbers and milestones (including English, Hinglish, Hindi Devanagari words, and Devanagari digits) against verified ball data before publishing.
- The service worker precaches static app shell files only and never caches `/api`, `/ws`, or `POST` requests.
