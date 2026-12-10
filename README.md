# kore-backend

Private-server backend (Node.js + Express + MongoDB) — StumbleBeast / kore line.

## Endpoints

- `GET /api/v1/ping` — health check, returns `OK`
- `GET /version/get` — encrypted version payload
- `GET /user/config`, `GET /shared/:version/:type` — shared client data
- `POST /user/login`, rounds, battle pass, economy, friends, events, tournaments — game API

## Environment

| Variable | Required | Description |
|---|---|---|
| `mongoUri` | yes | MongoDB connection string (direct shard hosts work when SRV DNS is blocked) |
| `dbName` | no | database name, defaults to `stumbleranked` |
| `PORT` | no | HTTP port (Render injects it) |
| `Salt` | yes | shared-data crypto salt |
| `LoginSalt` | yes | login token salt |
| `SharedSalt` | yes | shared payload salt |
| `version` | no | label printed at boot |
| `WebhookUrl` | no | Discord webhook for anti-cheat alerts |
| `AdminIds` | yes for admin | comma-separated user ids / StumbleIds allowed to use `/admin/*` |
| `StrictAuth` | no | `true` (default) requires the session token returned by login; `false` is a temporary legacy-client escape hatch |
| `AutoBanReports` | no | `true` enables report-count auto-bans (default `false`: flag + human review) |
| `AutoBanRounds` | no | `true` enables statistical auto-bans (default `false`: flag + human review) |
| `CorsOrigins` | no | comma-separated allowed origins; empty = no CORS headers |

Copy `.env.example` to `.env` for local runs. Never commit `.env`.

## Run

```bash
npm install
npm start
npm test
```

The server connects to MongoDB on first request through the `Database` class and
uses the `stumbleranked` database (override with `dbName`).

## Phase 0 anti-cheat hardening

Implemented in `SecurityUtils.js`, `AntiCheatUtils.js`, `BackendUtils.js`,
`index.js`, and covered by `tests/security.test.js`:

- **Session token verification** — each authenticated request must present the
  token issued at login (`StrictAuth=true`, default). Token comparison is
  constant-time. This closes the previous impersonation hole where only a
  StumbleId/DeviceId was required.
- **Durable flags** — flags, rounds, reports, idempotency keys, and admin audit
  entries are stored in MongoDB with TTL indexes; the in-memory store remains a
  fallback so tests and short database outages do not crash the server.
- **Report dedup** — one report per reporter/target/day, enforced by a unique
  index. Reports alone never auto-ban unless `AutoBanReports=true`; otherwise
  they raise a review alert.
- **Request validation** — `/user/cheat` enforces a required reason (3–500
  chars) and a bounded StumbleId. Add rules with `SecurityUtils.validateBody`.
- **Rate limits** — login, reports, rounds, purchases, and admin routes each
  have a dedicated window from `express-rate-limit`.
- **Idempotency** — mutating routes accept `Idempotency-Key` (header or body
  field); completed responses are replayed for 24 hours and concurrent
  duplicates receive `409 REQUEST_IN_PROGRESS`.
- **Duplicate guard** — legacy GET endpoints that mutate state reject a second
  identical call inside a short window with `429 DUPLICATE_REQUEST`.
- **Admin protection** — `/admin/anticheat/*` requires an authenticated user in
  `AdminIds` (or `isAdmin`/`role=admin`) and writes an `AdminAudit` entry for
  every call. 2FA is still a deployment-level requirement.
- **Transport hygiene** — `helmet`, `express-mongo-sanitize`, `hpp`, bounded
  JSON bodies, `x-powered-by` disabled, CORS off unless `CorsOrigins` is set.

### Least-privilege MongoDB user

Create a database user for the app instead of reusing `kore_admin`. Atlas
blocks `createUser` from a normal connection (`CMD_NOT_ALLOWED`), so create it
in Atlas → **Database Access** → **Add New Database User**:

- Username: `kore_app`
- Role: **Read and write to database** → `stumbleranked`
- Authentication: password (store it in the deployment secret manager)

Then set `mongoUri` with the `kore_app` credentials and leave `kore_admin` for
administrative work only.

### Detection scope and limits

Phase 0 is prevention and evidence, not perfect detection. It blocks the
cheapest exploits (duplicate submissions, replay, oversized payloads, admin
route abuse) and preserves evidence for human review. Phase 1 should add
server-authoritative round simulation, signed round tickets, telemetry/statistical
baselines (aim, movement, packet timing), and a review queue with appeals.

## Deployment notes

- Render: `render.yaml` describes the service (Node, free plan, Frankfurt,
  `npm install`, `npm start`, health check `/api/v1/ping`). Create a Blueprint
  from the repo or enter the same values manually, then fill the `sync: false`
  secrets. Service creation still requires a payment method on the Render
  account; that gate is external to the code.
- Keep `shared.json` in the deploy artifact; the server loads it at boot.
- Rotate the GitHub token and database passwords after any sharing incident.
