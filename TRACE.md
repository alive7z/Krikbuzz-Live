# Specification Test Traceability

Maps each competition requirement to its spec test suite in `server/test/spec/` and existing test suites.

| Requirement | Spec test file | Real test cases | Status |
|---|---|---|---|
| **M1** Auth, roles & access matrix (signup/login validation, role injection, bad tokens, every endpoint × no token / fan / admin) | `server/test/spec/m1-auth.test.js` | **239** | Passing |
| **M2** Live feed (200 seeded innings through `applyBall`, replay rebuild, `/balls?since=` edge cases, real-match & snapshot exclusion) | `server/test/spec/m2-live-feed.test.js` | **227** | Passing |
| **M3** Realtime (`since` matrix, 200 seeded disconnect/reconnect runs, slow client, early close, 50-client latency) | `server/test/spec/m3-realtime.test.js` | **220** | Passing |
| **M4** Predictions (3 buckets × 0–40 runs, validation, lock timing, wide ball 1, concurrent duplicates, cycle rollover, voided overs, ties) | `server/test/spec/m4-predictions.test.js` | **206** | Passing |
| **M5** Chat (fake-clock sliding window, EN/HI/Hinglish abuse × evasions, 105 clean phrases, AI timeout/fail, status order) | `server/test/spec/m5-chat.test.js` | **251** | Passing |
| **M6a** Commentary (EN/Hinglish/Devanagari `numberCheck`, templates, batching, budget, fallback, non-blocking) | `server/test/spec/m6a-commentary.test.js` | **205** | Passing |
| **M6b** Ask (14 intents × 8 phrasings, 105 refusals/injections, independent calc over 100 seeded innings, fake AI numbers ignored) | `server/test/spec/m6b-ask.test.js` | **325** | Passing |
| **G2** Summary (highlights over 100 seeded innings, number check, template fallback) | `server/test/spec/g2-summary.test.js` | **114** | Passing |
| **M7** UI states, keyboard & accessibility (`360px` & `1190px`) | `server/test/spec/m7-ui.test.js` | **62** | Passing |
| **G1** Two instances, failover & cross-instance delivery | `server/test/spec/g1-cluster.test.js` | **62** | Passing |
| **Bonus** Voice, service worker never caching `/api`, push validation & limits | `server/test/spec/bonus.test.js` | **62** | Passing |
| **Total** (spec suites) | `server/test/spec/*.test.js` | **1,973** | Passing (48 files, 2,216 tests total in 15.22s) |
