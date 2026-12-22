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
- `npm run build --prefix client` — Build the production frontend & service worker
- `npm run check:ai` — Probe configured AI providers (Gemini / Groq) through the gateway

## Security notes

- `/api/tts` requires login (`Authorization: Bearer <token>`), enforces 5 requests/minute per user, a daily budget (`AI_BUDGET_TTS`), and caches clips server-side.
- `/api/status` exposes only non-sensitive operational fields (no secrets, keys, emails, or URIs).
- Incoming WebSocket reaction messages are limited to 200 bytes, known reaction types (`four`, `six`, `wicket`, `fire`), and 5 messages/second per socket; anything else is ignored.
- AI commentary validates numbers and milestones (including English, Hinglish, Hindi Devanagari words, and Devanagari digits) against verified ball data before publishing.
- The service worker precaches static app shell files only and never caches `/api`, `/ws`, or `POST` requests.
