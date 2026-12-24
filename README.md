# 🏏 Krikbuzz Live — Real-Time Cricket Match Centre with AI

A mobile-first real-time cricket match centre engineered for instant ball-by-ball fan-out (<1s), lossless WebSocket reconnect replay, live over predictions & leaderboard, moderated fan chat, and grounded AI commentary/Q&A.

## Highlights

- **M1 Auth & Roles**: Salted `scrypt` password hashing + HMAC-SHA256 JWT Bearer auth. Signup strictly assigns `fan` (ignores spoofed role fields). Admin-only `POST /api/matches/:id/simulate`.
- **M2 Live Feed & Scorecard**: SQLite (`node:sqlite` in WAL mode) persists every delivery with a strictly monotonic integer `seq`. Exact cricket engine calculates runs, wickets, legal-ball overs (`0.1`…`0.5`→`1.0`), run rate, required rate, extras, fall of wickets, batters, and bowlers.
- **M3 Realtime + Reconnect Replay**: WebSocket hub at `/ws?matchId=<id>&since=<seq>` uses **replay-then-live buffering** so reconnecting fans receive every missed ball in strict ascending order before live frames, with zero duplicates or gaps. Pre-serializes JSON once per broadcast for sub-second fan-out.
- **M4 Predictions & Leaderboard**: Pre-over bucket predictions (`0-5`, `6-10`, `11+`), locked the moment the first ball of the over is bowled, DB `UNIQUE` constraint preventing double predictions, scored atomically (`10` exact / `3` adjacent / `0` otherwise), live leaderboard updates via WebSocket.
- **M5 Fan Chat**: Realtime WebSocket chat per match, per-user sliding-window rate limit (**5 messages / 10 seconds → HTTP 429**), and moderation blocking abuse/hate/threats/profanity/spam (**HTTP 422**).
- **M6 Grounded AI**:
  - One-line ball commentary generated **asynchronously** (never blocks the live ball delivery) strictly from the ball data.
  - **Ask the Match** uses Compute-then-Verbalize + out-of-scope refusals + numeric verification guardrails so it never invents stats.
  - Optional live LLM support for **Gemini, Groq, OpenRouter, or OpenAI** via env vars; works out of the box with a fast deterministic grounded engine when no key is set.
- **M7 Product Quality**: Mobile-first dark broadcast UI with bottom nav on mobile, loading/empty/error states, accessible labels and focus rings.
- **G1 Redis Scale-Out**: Plug-in PubSub adapter (`server/src/pubsub.js`) switches seamlessly from in-memory to Redis when `REDIS_URL` is set. Ready-to-run `docker-compose.yml` + `nginx.conf` for 2 instances.
- **G2 AI Innings Summary**: Automatically generates an innings recap with **3 grounded highlights** at the end of each innings.
- **Bonus Features**:
  - **PWA Offline Scorecard**: Web app manifest + service worker caching app shell and API scorecard + `localStorage` fallback.
  - **Wicket Push Notifications**: Browser Notification API toggle with in-app toast banner fallback.
  - **Voice "Ask the Match"**: Web Speech API microphone input + optional text-to-speech playback.

## Quick Start

Requires **Node.js ≥ 22.5** (built-in `node:sqlite`).

```bash
# 1. Install server & client dependencies
npm install
npm --prefix client install

# 2. Build the React PWA client
npm run build

# 3. Start the server (serves API, WebSocket hub, built client, and auto-runs the live demo match)
npm start
```

Open **http://localhost:3001** in your browser.

For frontend hot-reload during development:
```bash
npm run dev          # API + WS on :3001
npm run dev:client   # Vite dev server on :5173 (proxies /api and /ws)
```

### Seeded Admin Account
- Email: `admin@krikbuzz.live`
- Password: `AdminPass123!`
*(Override via `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `JWT_SECRET` in `.env`.)*

### Optional LLM & Redis Config
Copy `.env.example` to `.env` and set any of:
- `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` / `OPENAI_API_KEY`
- `REDIS_URL=redis://localhost:6379`

### Running 2 Instances with Redis (G1)
```bash
docker compose up --build
```
Starts Redis, `app1` (runs demo simulator), `app2` (stateless WS subscriber), and Nginx load balancer on `http://localhost:3001`.

## Required API & WebSocket Contract

| Method / Path | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Returns `{ "status": "ok", ... }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` (always `fan`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET /api/matches` | Public | Lists matches with live scorecard |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ balls: [...] }` strictly after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls then streams `{ type: "ball", seq, ... }` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `GET /api/matches/:id/leaderboard` | Public | Ranked fan prediction points |
| `POST /api/matches/:id/chat` | Bearer | `{ text }` (rate limit 5/10s → `429`, abuse → `422`) |
| `POST /api/matches/:id/ask` | Public | `{ question }` → `{ answer, grounded, refused, sources }` |
| `POST /api/matches/:id/simulate` | Admin | Drives deliveries / next over / match reset |

## Tests

```bash
npm test              # Unit tests (scoring, overs, predictions, rate limit, moderation, AI guardrails)
npm run test:contract # End-to-end HTTP + WebSocket contract tests
npm run test:load     # 50-client WS fan-out (<1s latency) + reconnect replay test
npm run test:all      # Run all suites
```

## Walkthrough Deep-Dive Notes

### 1. How does a reconnecting fan get every missed ball without losing or duplicating one?
1. Each delivery is committed to SQLite with a strictly monotonically increasing integer `seq` (`PRIMARY KEY AUTOINCREMENT`). Even when the demo match loops to a new edition, `seq` keeps incrementing forever.
2. The client tracks `lastSeqRef` for every received `type: "ball"` frame and reconnects to `/ws?matchId=<id>&since=<lastSeq>` with exponential backoff.
3. On the server (`server/src/wsHub.js`), the socket is registered in `mode: "replaying"` **before** querying SQLite. Any live ball published during the DB query is appended to the client's `buffer`.
4. The server sends all persisted balls with `seq > since` ordered by `seq ASC`, tracking `highestBallSeq`.
5. It then drains `buffer`, dropping any ball with `seq <= highestBallSeq` (deduplication), and switches the socket to `mode: "live"`.

### 2. How do you stop the AI from inventing stats?
We use **Compute-then-Verbalize + Refusal + Numeric Verification Guardrail** (`server/src/ai.js`):
1. **Compute first**: SQLite balls are aggregated deterministically into an exact JSON facts snapshot (scores, batters, bowlers, run rates, extras, fall of wickets).
2. **Pre-LLM refusal**: Questions outside the stored data (weather, future winners, ball speeds, career history, toss, officials) are refused before calling any LLM.
3. **Strict system prompt**: When an LLM key is configured, it receives *only* the computed JSON and is instructed never to invent or estimate numbers.
4. **Post-generation verification**: `verifyNumbersGrounded()` extracts every numeric token from the LLM's output and verifies it exists in the ground-truth snapshot. If any unknown number appears, the output is discarded and replaced with the verified deterministic answer.

### 3. What breaks first at 100,000 concurrent fans?
In order of first bottleneck:
1. **Single-node OS/Node event-loop & WebSocket fan-out**: One Node process broadcasting JSON to 100k TLS sockets hits memory, file-descriptor (`ulimit`), and CPU limits when calling `ws.send()` 100k times per ball. *Fix*: Horizontal WS gateway tier (many stateless pods behind L4/L7 LB) subscribed to Redis Pub/Sub (or NATS/Kafka), using `uWebSockets.js` or Go/Elixir gateways, plus batching/binary encoding and regional edge fan-out.
2. **SQLite single-writer lock & shared disk**: On multi-instance scale, SQLite on a shared volume cannot handle high write concurrency (predictions + chat + balls). *Fix*: Move writes to **PostgreSQL** (with read replicas for leaderboard/history) and keep hot replay window of recent balls (e.g. last 500 seqs) in **Redis Streams / Sorted Sets** so reconnect storms don't hammer the DB.
3. **Reconnect storm (thundering herd)**: After a brief network blip, 100k clients reconnecting simultaneously with `?since=<seq>` saturate TLS handshakes and DB queries. *Fix*: Client jittered exponential backoff, Redis-backed replay cache, and CDN-cached HTTP snapshot fallback for fresh joins.
4. **Per-instance chat rate limiter**: `Map` in `server/src/chat.js` only tracks users per process. *Fix*: Move sliding-window counters to Redis (`INCR` + `EXPIRE` or Lua script) and add async moderation queue for bursts.
5. **LLM API rate limits / cost**: Generating 1 commentary per ball is tiny (global, cached once!), but 100k fans calling "Ask the match" would crush LLM quotas. *Fix*: Rate-limit `/ask`, cache common intents (top scorer, current score, run rate) per `seq`, and answer deterministic stat intents straight from computed JSON without hitting an LLM.
