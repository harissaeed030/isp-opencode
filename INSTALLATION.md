# Installation Guide — ISP Suite

Install ISP Suite on bare metal, Docker, or any Node.js 24 host. The application is a single
Node.js process (Express 5 API + React 19 SPA) backed by `node:sqlite` — no external database
server required.

## Prerequisites

- **Node.js 24** (minimum 22.5)
- **corepack** (shipped with Node.js 16.10+; enables `pnpm`)
- A persistent writable directory for `data/` (SQLite file and WAL files)
- ~150 MB disk space for `node_modules` and the built client bundle

## 1. Clone the Repository

```bash
git clone https://github.com/harissaeed030/isp-opencode.git
cd isp-opencode
```

## 2. Install Dependencies

```bash
corepack enable
pnpm install --frozen-lockfile
```

First-time install only:

```bash
corepack pnpm approve-builds --all
```

## 3. Configure Environment

Copy the example environment file:

```bash
cp .env.example .env
```

Edit `.env` and set at minimum:

| Variable | Required | Description |
|---|---|---|
| `ISP_TOKEN_SECRET` | **Yes** | Strong random string, min 64 hex chars. Generate with `openssl rand -hex 32` |
| `PORT` | No | HTTP listen port (default: 3000) |
| `HOST` | No | Bind address (default: 0.0.0.0) |
| `ISP_DB_PATH` | No | SQLite file path (default: `data/isp.db`) |
| `ISP_DATA_DIR` | No | Data directory (default: `./data`) |
| `ISP_LOG_LEVEL` | No | `info` (default), `debug`, `error` |
| `ISP_ALLOW_DEMO_RESET` | No | Set `1` only on non-production (default: `0`) |

Never commit `.env` with real secrets. Add it to `.gitignore`.

Optional integrations (leave blank if unused):

| Variable | Service |
|---|---|
| `JAZZCASH_*` / `EASYPAISA_*` | Payment gateways (sandbox by default) |
| `WHATSAPP_ACCESS_TOKEN` | WhatsApp Business Cloud API |
| `SMS_GATEWAY_URL` / `SMS_GATEWAY_API_KEY` | SMS gateway |
| `EMAIL_SMTP_HOST` / `EMAIL_SMTP_USER` / `EMAIL_SMTP_PASS` | SMTP email |
| `ISP_AI_API_KEY` / `ISP_AI_BASE_URL` | Optional OpenAI-compatible AI provider (local mode works without this) |

## 4. Build the Frontend

```bash
pnpm build
```

This compiles the React SPA into `dist/` and is required before `pnpm start`.

## 5. Start the Server

```bash
ISP_TOKEN_SECRET="$(openssl rand -hex 32)" pnpm start
```

The API serves on `http://localhost:3000` (or your `PORT`). The React SPA is served from `dist/`.

On first start with an empty database, demo data is seeded automatically:

| Username | Password | Role |
|---|---|---|
| `admin` | `admin123` | admin |
| `billing` | `billing123` | billing |
| `support` | `support123` | support |
| `tech` | `tech123` | technician |
| `superadmin` | `superadmin123` | super_admin |

**Change all default passwords immediately** before exposing the service.

## 6. Verify the Installation

```bash
# Health checks
curl -fsS http://localhost:3000/api/health/live
curl -fsS http://localhost:3000/api/health/ready

# Run the test suite
pnpm test

# Typecheck the client
pnpm exec tsc -p client/tsconfig.json --noEmit
```

## 7. Docker Deployment

```bash
export ISP_TOKEN_SECRET="$(openssl rand -hex 32)"
docker compose up -d --build
docker compose ps
```

The container runs as non-root `node`, exposes port 3000, and stores data in the `isp_data`
volume at `/app/data`.

```bash
# View logs
docker compose logs -f --tail=100 isp-suite

# Stop (volume preserved)
docker compose down
```

## 8. Production Checklist

- [ ] Set a strong, unique `ISP_TOKEN_SECRET`
- [ ] Change/remove all demo accounts and passwords
- [ ] Set `ISP_ALLOW_DEMO_RESET=0`
- [ ] Terminate TLS at a reverse proxy (nginx, Traefik, Cloudflare Tunnel)
- [ ] Restrict UDP 1812/1813/3799 (RADIUS) to trusted networks
- [ ] Configure external integrations (payments, SMS, WhatsApp, SMTP) in vendor sandboxes first
- [ ] Schedule off-host SQLite backups (`data/isp.db`)
- [ ] Test restore on a copy before production cutover
- [ ] Monitor `/api/health/ready`

## Uninstall / Data Reset

To wipe all data:

```bash
pnpm stop
rm -rf data/
```

**This deletes the SQLite database and all tenant data.** Only do this on a fresh install or
with explicit authorization.

---

See also: `docs/DEPLOYMENT.md`, `docs/OPERATIONS_RUNBOOK.md`, `.env.example`