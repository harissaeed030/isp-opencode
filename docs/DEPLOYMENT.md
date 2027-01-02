# Deployment Guide

ISP Suite runs as a single Node.js process serving the built React SPA and the Express API.
It uses the built-in `node:sqlite` driver, so there is no external database to install.

## Prerequisites

- Node.js **24.x** (minimum 22.5; CI and Docker images use 24)
- `corepack` / `pnpm`
- A persistent writable volume for `data/` (or the path in `ISP_DATA_DIR`)

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `ISP_DATA_DIR` | `./data` | Directory for the SQLite file |
| `ISP_DB_PATH` | `$ISP_DATA_DIR/isp.db` | Full path to the SQLite database |
| `ISP_TOKEN_SECRET` | generated and persisted in `settings` | JWT / backup encryption secret. **Set a strong unique value in production.** |
| `ISP_LOG_LEVEL` | `info` | Set `debug` for verbose logs |
| `ISP_LOG_SILENT` | unset | Set `1` to suppress structured logs (tests) |
| `ISP_AI_PROVIDER` | `local` | AI provider: `local` (deterministic, no network) or `openai` (OpenAI-compatible chat completions) |
| `ISP_AI_MODEL` | `gpt-4o-mini` | Model name for external provider |
| `ISP_AI_BASE_URL` | `https://api.openai.com/v1` | OpenAI-compatible base URL |
| `ISP_AI_API_KEY` | — | External provider API key (env only; never logged/persisted). If missing or request fails, agents fall back to local mode |
| `ISP_AI_DAILY_REQUEST_LIMIT` / `ISP_AI_DAILY_TOKEN_LIMIT` | `200` / `500000` | Per-tenant daily AI budgets (requests return HTTP 429 when exhausted) |

Never commit `.env` files, `data/`, or secrets. Rotate `ISP_TOKEN_SECRET` deliberately: rotating it
invalidates existing staff sessions (users must sign in again) and previously encrypted backups
can no longer be decrypted with the new secret.

## Local / Bare-metal

```bash
corepack enable
pnpm install --frozen-lockfile
pnpm build
ISP_TOKEN_SECRET="$(openssl rand -hex 32)" PORT=3000 pnpm start
```

On first start with an empty database the app seeds demo data (tenant 1 `northstar-fiber`, users
`admin`, `billing`, `tech`, etc.). **Change the default admin password immediately** and disable or
remove demo accounts before exposing the service.

## Docker

```bash
export ISP_TOKEN_SECRET="$(openssl rand -hex 32)"
docker compose up -d --build
docker compose ps
curl -fsS http://localhost:3000/api/health/ready
```

The image is multi-stage (`node:24-bookworm-slim`), runs as the non-root `node` user, exposes port
3000, and stores SQLite data in the named volume `isp_data` mounted at `/app/data`.

Stop with `docker compose down` (keeps the volume). To back up, copy `/app/data/isp.db` while the
container is stopped, or use the in-app backup endpoint as a `super_admin`.

## Health Endpoints

- `GET /api/health/live` — process liveness, returns `{ ok: true }`. Use for Docker/Kubernetes
  liveness probes.
- `GET /api/health/ready` — checks SQLite connectivity, migration state, and data-directory
  writability. Returns `200` when ready and `503` otherwise.
- `GET /api/health` — lightweight summary (version, time, in-memory RADIUS event count).

## Reverse Proxy / TLS

Terminate TLS at a reverse proxy (Caddy, Nginx, Traefik) and forward to `127.0.0.1:3000`.
Preserve `X-Forwarded-For` only from trusted proxies. The app already sends
`X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and a strict
`Content-Security-Policy`. Example Nginx location:

```nginx
location / {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

## Scaling Notes

- SQLite WAL mode is enabled. Run **one** application replica writing to a given database file.
- RADIUS listeners (`1812/1813` UDP and CoA `3799` UDP) are started in-process and are not
  exposed by the Dockerfile by default; publish those ports explicitly if you run RADIUS in the
  container.
- The network monitor loop runs in-process; with multiple replicas it would duplicate checks.

See `docs/OPERATIONS_RUNBOOK.md` for backup, restore, rollback, and incident procedures.
