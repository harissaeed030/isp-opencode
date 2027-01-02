# Database — ISP Suite

## Overview

ISP Suite uses **SQLite** via the built-in `node:sqlite` driver. No external database server
is required. The database file is stored at `ISP_DB_PATH` (default: `data/isp.db`).

## Runtime Settings

```js
// server/db.js
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
```

- **WAL mode** allows concurrent reads and a single writer without blocking readers.
- **Foreign keys** are enforced at the SQLite level.
- **Busy timeout** of 5 seconds handles write contention.

## Migrations

Migrations are versioned, idempotent, and transactional. They run automatically on server
start (`runMigrations()`). Current latest version: **17**.

| Version | Name | Purpose |
|---|---|---|
| v1–v11 | Core schema | Users, subscribers, plans, invoices, payments, RADIUS, NAS, tickets, IPAM, etc. |
| v12 | Tenant isolation | `tenant_id` backfill on `invoice_items`, `ticket_comments`, `quota_alerts`, `quota_overrides`, `ip_allocations`, `audit_logs` |
| v13 | AI + KB | `ai_runs`, `ai_tool_log`, `ai_usage_daily`, `kb_categories`, `kb_articles` |
| v14 | Asset assignments | `asset_assignments.tenant_id` fix |
| v15 | KB seeding | Starter knowledge base articles |
| v16 | Password history | `password_history` table, `security_password_history=5` setting |
| v17 | External API | `api_request_log` table, `api_keys` index |

Migrations use `CREATE TABLE IF NOT EXISTS` and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`
where supported, so re-running is safe (no-op on existing schema).

## Backup & Restore

### In-App Backup

- `GET /api/backup` — JSON export of all tables
  - `super_admin`: all tenant data
  - Tenant admin: current tenant's rows only (staff credential hashes redacted)
- Add `?encrypted=1` for AES-256-GCM encryption using `ISP_TOKEN_SECRET`
- Every backup includes a SHA-256 checksum of the tables payload

### Restore

- `POST /api/backup/restore` — `adminOnly`
- Scope-tenant restores upsert users by username, preserving existing credentials
- Rejects `super_admin` role rows in scoped restores (no privilege escalation)
- Validates checksum before touching any row
- Runs in a transaction with `foreign_key_check` and rollback on failure
- Blocks primary key collisions with other tenants' rows

### File-Level Backup

SQLite WAL mode means copying `*.db` alone may miss uncommitted WAL data. Use the online
backup API, or stop the server before copying:

```bash
# Stop server, then copy
cp data/isp.db data/isp.db.bak.$(date +%F)
```

## Production Data Safety

- No `DROP TABLE` in migrations
- No data deletion in migrations
- Existing records get `tenant_id = 1` default during backfill
- Migrations are additive and backward-compatible
- Never reset, drop, or overwrite production databases

## Key Tables Reference

### `tenants`
Multi-tenant organizations. Fields: `id`, `name`, `slug`, `brand_name`, `currency`,
`currency_symbol`, `subscription_plan`, `subscription_expires_at`, `status`, `created_at`.

### `users`
Staff accounts. Fields: `id`, `tenant_id`, `username`, `password_hash` (scrypt), `full_name`,
`email`, `role`, `active`, `failed_login_count`, `locked_until`, `two_factor_secret`,
`two_factor_backup_codes`, `two_factor_enabled`, `ip_allowlist`, `created_at`.

### `subscribers`
Customer accounts. Fields: `id`, `tenant_id`, `account_no`, `full_name`, `company`, `email`,
`phone`, `address`, `city`, `plan_id`, `pppoe_username`, `pppoe_password`, `status`,
`connection_type`, `static_ip`, `mac_address`, `vlan_id`, `nas_id`, `billing_day`,
`joined_at`, `expires_at`, `balance_cents`, `created_at`.

### `plans`
Service plans. Fields: `id`, `tenant_id`, `name`, `code`, `description`, `download_mbps`,
`upload_mbps`, `data_cap_gb`, `burst_ratio`, `price_cents`, `billing_cycle`, `vlan_id`,
`active`, `created_at`, `updated_at`.

### `invoices`
Billing. Fields: `id`, `tenant_id`, `subscriber_id`, `number`, `period_start`, `period_end`,
`issue_date`, `due_date`, `subtotal_cents`, `tax_cents`, `total_cents`, `paid_cents`,
`status` (`unpaid`/`partial`/`paid`/`void`), `notes`, `created_at`, `updated_at`.

### `payments`
Recorded payments. Fields: `id`, `tenant_id`, `subscriber_id`, `invoice_id`, `amount_cents`,
`method`, `reference_no`, `received_at`, `notes`, `created_at`.

### `gateway_transactions`
External gateway transactions. Fields: `id`, `tenant_id`, `provider`, `external_id`,
`idempotency_key`, `subscriber_id`, `invoice_id`, `amount_cents`, `currency`, `status`
(`pending`/`verified`/`failed`), `signature_valid`, `raw_payload`, `verified_at`,
`created_at`, `updated_at`.

### `api_keys` (v17)
External API keys. Fields: `id`, `tenant_id`, `rate_plan_id`, `name`, `key_hash` (SHA-256),
`key_prefix`, `active`, `last_used_at`, `created_at`.

### `api_request_log` (v17)
External API request analytics. Fields: `id`, `tenant_id`, `api_key_id`, `method`, `path`,
`status_code`, `latency_ms`, `ip_address`, `created_at`.

### `password_history` (v16)
Password reuse prevention. Fields: `id`, `user_id`, `tenant_id`, `password_hash`, `created_at`.

### `radius_sessions`
Active RADIUS sessions. Fields: `tenant_id`, `session_id`, `subscriber_id`, `nas_id`,
`username`, `calling_station_id`, `framed_ip_address`, `nas_port`, `start_time`, `update_time`,
`stop_time`, `input_octets`, `output_octets`, `input_packets`, `output_packets`,
`duration_sec`, `status`, `terminate_cause`.

### `nas_devices`
NAS/router devices. Fields: `id`, `tenant_id`, `name`, `short_name`, `ip_address`,
`vendor`, `radius_secret` (never returned in JSON), `status`, `last_seen_at`, `created_at`.

### `audit_logs`
Immutable audit trail. Fields: `id`, `tenant_id`, `user_id`, `action`, `entity_type`,
`entity_id`, `details`, `ip_address`, `created_at`.

## Indexes

Key indexes for query performance:
- `idx_*_tenant` on most tables (tenant-scoped lookups)
- `idx_password_history_user`, `idx_password_history_tenant`
- `idx_api_request_log_key_created`, `idx_api_request_log_tenant_created`
- `idx_api_keys_tenant`
- Unique indexes on `plans.code`, `subscribers.account_no`, `users.username` (global)
