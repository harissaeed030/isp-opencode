# Deployment Guide — ISP Suite

See also `docs/DEPLOYMENT.md` for the full operations-focused deployment document.

## Overview

ISP Suite is a single Node.js process (Express 5 + React 19) backed by SQLite. No external
database server is required. It can be deployed on bare metal, Docker, or any container
platform.

## Prerequisites

- Node.js 24 (minimum 22.5)
- corepack / pnpm
- A persistent writable volume for `data/` (SQLite file and WAL files)

## 1. Bare Metal

```bash
# Clone
git clone https://github.com/harissaeed030/isp-opencode.git
cd isp-opencode

# Install
corepack enable
pnpm install --frozen-lockfile
corepack pnpm approve-builds --all

# Build frontend
pnpm build

# Configure
cp .env.example .env
# Edit .env: set ISP_TOKEN_SECRET, optionally ISP_DB_PATH, PORT, HOST

# Start
ISP_TOKEN_SECRET="$(openssl rand -hex 32)" pnpm start
```

## 2. Docker

```bash
export ISP_TOKEN_SECRET="$(openssl rand -hex 32)"
docker compose up -d --build
docker compose ps
curl -fsS http://localhost:3000/api/health/ready
```

- Multi-stage Dockerfile (`node:24-bookworm-slim`)
- Runs as non-root `node` user
- Exposes port 3000
- SQLite data in `isp_data` volume at `/app/data`

```bash
# Stop (volume preserved)
docker compose down

# View logs
docker compose logs -f --tail=100 isp-suite
```

## 3. Environment Variables

| Variable | Default | Required | Description |
|---|---|---|---|
| `PORT` | 3000 | No | HTTP listen port |
| `HOST` | 0.0.0.0 | No | Bind address |
| `ISP_DB_PATH` | `data/isp.db` | No | SQLite file path |
| `ISP_DATA_DIR` | `./data` | No | Data directory |
| `ISP_TOKEN_SECRET` | — | **Yes** | JWT/backup secret (min 64 hex chars) |
| `ISP_LOG_LEVEL` | info | No | Log verbosity |
| `ISP_ALLOW_DEMO_RESET` | 0 | No | Set `1` only on non-production |
| `ISP_AI_PROVIDER` | local | No | `local` or `openai` |
| `ISP_AI_API_KEY` | — | No | External AI provider key |
| `JAZZCASH_*` / `EASYPAISA_*` | — | No | Payment gateway credentials |
| `WHATSAPP_ACCESS_TOKEN` | — | No | WhatsApp Business token |
| `SMS_GATEWAY_URL` | — | No | SMS gateway URL |
| `EMAIL_SMTP_HOST` | — | No | SMTP host |

Never commit `.env`. Add it to `.gitignore`.

## 4. First Login

Default demo accounts (change immediately):

| Username | Password | Role |
|---|---|---|
| `admin` | `admin123` | admin |
| `billing` | `billing123` | billing |
| `support` | `support123` | support |
| `tech` | `tech123` | technician |
| `superadmin` | `superadmin123` | super_admin |

Customer portal demo: `NS-1001` / `fiber1000` (any subscriber's account_no + PPPoE password).

## 5. Health Checks

```bash
curl -fsS http://localhost:3000/api/health/live
curl -fsS http://localhost:3000/api/health/ready
```

`/api/health/ready` returning 503 means the database is unreachable, migrations are pending,
or the data directory is not writable.

## 6. Backups

```bash
# In-app (super_admin)
curl -H "Authorization: Bearer <token>" \
  http://localhost:3000/api/backup?encrypted=1 > backup.json

# File-level (stop server first)
cp data/isp.db data/isp.db.bak.$(date +%F)
```

## 7. Production Checklist

- [ ] Set a strong, unique `ISP_TOKEN_SECRET`
- [ ] Change/remove all demo accounts and passwords
- [ ] Set `ISP_ALLOW_DEMO_RESET=0`
- [ ] Terminate TLS at a reverse proxy
- [ ] Restrict UDP 1812/1813/3799 to trusted networks
- [ ] Configure external integrations in vendor sandboxes first
- [ ] Schedule off-host SQLite backups
- [ ] Test restore on a copy before production cutover
- [ ] Monitor `/api/health/ready`
