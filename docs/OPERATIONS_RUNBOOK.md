# Operations Runbook

## Logging

The server emits one JSON object per line (`ts`, `level`, `msg`, plus fields). Every request gets
an `X-Request-Id` response header and is logged on completion with method, path, status, duration,
user id, and tenant id. Passwords, tokens, secrets, cookies, and API keys are redacted by
`server/lib/logger.js` before writing.

Useful commands:

```bash
docker compose logs -f --tail=200 isp-suite
docker compose logs isp-suite | grep '"level":"error"'
```

## Health Checks

```bash
curl -fsS http://localhost:3000/api/health/live
curl -fsS http://localhost:3000/api/health/ready
```

`/api/health/ready` returning `503` means either the database is unreachable, migrations are
pending (restart the app so `runMigrations()` applies them), or the data directory is not
writable.

## Backup

### In-app (recommended for tenant admins and super admins)

- `GET /api/backup` — JSON export (all tables for `super_admin`; current tenant's rows for tenant
  admins). Add `?encrypted=1` for AES-256-GCM using the token secret.
- Backups include a SHA-256 checksum of the tables payload and are validated on restore.

### File-level (recommended before upgrades)

SQLite runs in WAL mode. Use the online backup helper instead of copying the main file alone:

```bash
# Stop the app for a consistent cold copy:
docker compose stop isp-suite
docker run --rm -v isp_data:/data -v "$PWD":/backup alpine \
  sh -c 'cp /data/isp.db /backup/isp-$(date +%F).db'
docker compose start isp-suite
```

Keep at least one off-host copy and test restores periodically.

## Restore

1. Stop the app (`docker compose stop isp-suite` or `systemctl stop isp-suite`).
2. Copy the current database aside (`isp.db` → `isp.db.bak-$TIMESTAMP`), including `-wal`/`-shm`.
3. Copy the backup over `isp.db`.
4. Start the app and run `/api/health/ready`, then verify counts on the dashboard.

In-app restore (`POST /api/backup/restore`) accepts a version 1 backup (or encrypted version 2).
A tenant admin may restore only a backup whose `scope_tenant_id` matches their tenant; full
platform restores require `super_admin`. Restores are validated for checksum before any write.

## Migrations

Migrations are applied automatically at startup by `server/migrations.js` inside
`BEGIN IMMEDIATE` transactions and are recorded in `schema_migrations`. They are idempotent and
backward compatible. Before deploying:

1. Take a backup.
2. Run `pnpm test` (includes migration idempotency checks).
3. Restart the service and confirm `/api/health/ready` reports `migrations: "ok"`.

## Rollback

1. Stop the app.
2. Check out the previous known-good git tag/commit and rebuild the image (`pnpm build` /
   `docker compose build`).
3. If the newer release applied additive migrations that the older code tolerates (all current
   migrations are additive), start the older build against the same database.
4. If data corruption occurred, restore the pre-upgrade file backup using the Restore steps.
5. Start the app, verify `/api/health/ready` and login.

## Common Incidents

| Symptom | Check | Action |
| --- | --- | --- |
| `503` on `/api/health/ready` | `checks` object in response | Fix DB path/permissions or restart to apply migrations |
| Login fails after deploy | `ISP_TOKEN_SECRET` changed or sessions revoked | Users sign in again; keep secret stable across restarts |
| `SQLITE_BUSY` errors | Multiple app replicas writing same DB | Run a single replica; check `busy_timeout` and long transactions |
| Backups fail to decrypt | Token secret rotated | Use the secret that was active when the backup was created |
| Rate limit `429` | `apiRateLimit`/`authRateLimit` in `server/services/security.js` | Wait and retry; confirm proxy is not spoofing client IPs |

## Security Notes

- Secret settings (`token_secret`, `radius_secret`) are never returned by `GET /api/settings`;
  only `radius_secret_configured` is exposed. Only `super_admin` can change them.
- All tenant-scoped APIs filter by the authenticated user's tenant. `super_admin` selects a
  tenant with the `x-tenant-id` header.
- Default credentials exist only in seeded demo data — rotate them before production use.
