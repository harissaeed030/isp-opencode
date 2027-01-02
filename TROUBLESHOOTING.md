# Troubleshooting — ISP Suite

Common issues and their solutions.

## Server Won't Start

### `ISP_TOKEN_SECRET` not set
The server requires a signing secret. Generate one:

```bash
export ISP_TOKEN_SECRET="$(openssl rand -hex 32)"
pnpm start
```

### Database locked / busy
SQLite uses WAL mode with a 5-second busy timeout. If you see "database is locked":

```bash
# Ensure only one server process is running
pkill -f "node server/index.js"
pnpm start
```

### Migration fails
Migrations are idempotent and transactional. If a migration appears stuck:

```bash
# Check migration status
node -e "import('./server/db.js').then(m => console.log(m.migrationStatus()))"

# Restart the server to re-run runMigrations()
pnpm restart
```

## Frontend Issues

### Blank white page after build
Ensure you built the frontend before starting:

```bash
pnpm build
pnpm start
```

The production server serves `dist/`, not the Vite dev server. For development:

```bash
pnpm dev   # runs API + Vite dev server with /api proxy
```

### TypeScript errors
Run the typecheck:

```bash
pnpm exec tsc -p client/tsconfig.json --noEmit
```

## Authentication Issues

### "Invalid credentials" for demo accounts
Default credentials:

| Username | Password | Role |
|---|---|---|
| `admin` | `admin123` | admin |
| `billing` | `billing123` | billing |
| `support` | `support123` | support |
| `tech` | `tech123` | technician |
| `superadmin` | `superadmin123` | super_admin |

Change all defaults before production. If 2FA is enforced (`SECURITY_REQUIRE_2FA_ADMIN=true`),
you need a valid TOTP code after password login.

### Portal login fails
Portal login uses account number + PPPoE password (not staff credentials). Example:
`NS-1001` / `fiber1000` (from the Subscribers page).

Suspended/terminated subscribers and inactive/expired tenants are blocked.

## Payment Issues

### Webhook returns 401
Webhooks require a fresh timestamp (within 5 minutes). Ensure your gateway sends
`timestamp` or `pp_TxnDateTime` or `transactionDateTime`. Clock skew between your server and
the gateway can cause replay rejection.

### Payment stuck in "pending"
Portal submissions create pending claims. Staff must verify via:
- `POST /api/gateways/verify/:id` (staff verification)
- Signed gateway webhook (automatic settlement)
- `POST /api/gateways/bank/reconcile` (manual bank reconciliation)

### "Amount exceeds invoice balance"
Gateway transactions are capped at the outstanding invoice balance. Reduce the amount or
check for existing partial payments.

## RADIUS Issues

### RADIUS server not responding
Check that `RADIUS_ENABLED=true` and ports 1812/1813 are open. UDP 3799 is used for CoA
(disconnect). Firewall may block these ports.

### NAS authentication fails
Ensure the NAS shared secret matches `radius_secret` in `nas_devices`. The secret is never
returned in JSON; check via the NAS config endpoint (`GET /api/network/nas/:id/config`) as
admin/super_admin.

### Sessions not appearing
RADIUS accounting packets must include `Acct-Status-Type=Start/Stop/Interim-Update`.
Sessions are tenant-scoped — ensure the subscriber's `tenant_id` matches the NAS's `tenant_id`.

## OLT / MikroTik Issues

### Device connection fails
These integrations require real hardware/credentials:
- MikroTik: RouterOS API on TCP 8728 or API-SSL on 8729
- OLT: Telnet/SSH + SNMP on the device IP

Check device reachability:

```bash
# MikroTik
nc -vz <router-ip> 8728

# OLT SSH
ssh <olt-user>@<olt-ip>

# SNMP
snmpget -v2c -c <community> <olt-ip> 1.3.6.1.2.1.1.1.0
```

TR-069 provisioning stores a config profile only — it does not push to an ACS. Connect an
external ACS to push configuration.

## Email / SMS / WhatsApp Issues

### Notifications not delivered
These require configured provider credentials in `.env`:

| Service | Required Env Vars |
|---|---|
| SMTP Email | `EMAIL_SMTP_HOST`, `EMAIL_SMTP_PORT`, `EMAIL_SMTP_USER`, `EMAIL_SMTP_PASS`, `EMAIL_FROM` |
| SMS | `SMS_GATEWAY_URL`, `SMS_GATEWAY_API_KEY` |
| WhatsApp | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` |

Feature flags must also be enabled: `COMMS_EMAIL_ENABLED=true`, `COMMS_SMS_ENABLED=true`,
`COMMS_WHATSAPP_ENABLED=true`.

SMTP addresses are validated against header injection (CRLF and `<>` rejected).

## Monitoring Issues

### Probes failing
Monitoring validates host format (IP or hostname, no leading `-`) and verifies TLS by default.
Set `MONITOR_TLS_INSECURE=1` to allow self-signed certs (not recommended for production).

ICMP `ping` may be blocked in unprivileged containers; TCP/HTTP probing is used by default.

## AI Issues

### Agent falls back to local mode
If `ISP_AI_PROVIDER=openai` but the external provider is unreachable or returns an error, the
agent falls back to the deterministic local provider and marks the run `degraded`. This is
expected behavior — no data is lost.

Check `ISP_AI_API_KEY`, `ISP_AI_BASE_URL`, and `ISP_AI_TIMEOUT_MS` (default 15000ms).

AI budgets return HTTP 429 when daily request/token limits are exhausted.

## Backup / Restore Issues

### Restore returns 400 "Invalid backup file"
Ensure the backup JSON has `version: 1` and a `tables` object. Encrypted backups (version 2)
require `algorithm: aes-256-gcm`, `iv`, `tag`, and `data` fields.

### Restore returns 403 "This backup belongs to a different organization"
Tenant-scoped backups can only be restored to the tenant that exported them. Super admins can
restore full backups.

### Restore rejects super_admin rows
Scoped restores forbid `super_admin` role rows to prevent privilege escalation. Remove or
re-role those rows before restoring.

## Build Issues

### Bundle size warning
The Vite build warns if a chunk exceeds 500 kB. Route-level code splitting has been applied
to reduce the initial bundle. This warning is not blocking.

### `esbuild` postinstall fails
First-time install requires:

```bash
corepack pnpm approve-builds --all
```

## Docker Issues

### Container exits immediately
Check logs:

```bash
docker compose logs isp-suite
```

Common causes: missing `ISP_TOKEN_SECRET`, unwritable `/app/data` volume, port 3000 already
in use.

### Volume data persistence
Data is stored in the `isp_data` named volume at `/app/data`. `docker compose down`
preserves the volume. `docker compose down -v` deletes it.

## Getting Help

1. Check server logs: `docker compose logs -f --tail=200 isp-suite`
2. Check health: `curl -fsS http://localhost:3000/api/health/ready`
3. Run tests: `pnpm test`
4. Review `docs/OPERATIONS_RUNBOOK.md` and `docs/PRODUCTION_READINESS_REPORT.md`
