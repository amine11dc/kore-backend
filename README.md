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
| `mongoUri` | yes | MongoDB connection string (Atlas SRV) |
| `PORT` | no | HTTP port (Render injects it) |
| `Salt` | yes | shared-data crypto salt |
| `LoginSalt` | yes | login token salt |
| `SharedSalt` | yes | shared payload salt |
| `version` | no | label printed at boot |
| `WebhookUrl` | no | Discord webhook for logs |

Copy `.env.example` to `.env` for local runs. Never commit `.env`.

## Run

```bash
npm install
npm start
```

The server connects to MongoDB on first request through the `Database` class and
uses the `StumbleRanked` database.
