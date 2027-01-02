# Changelog — ISP Suite

All notable changes to the ISP Suite platform.

## Unreleased (feature/autonomous-phase-15)

### Added
- Migrations v16 (`password_history` table, `security_password_history=5` setting) and v17
  (`api_request_log` table, `api_keys` index)
- External `/api/v1` read API with hashed API-key auth, tenant-owned rate plans
  (burst/per-minute/monthly quota, HTTP 429), and usage logging/analytics
- API key management: `POST/DELETE /api/ops/api-keys`, `GET /api/ops/api-analytics`,
  `GET /api/ops/api-keys/:id/usage`
- Password strength validation (8+ chars, upper/lower/digit/special) across staff
  create/update, SaaS staff, and password reset
- Password history enforcement (`enforcePasswordNotReused`, `rememberPassword`) wired into
  change-password, settings user create/update, SaaS staff create, and password reset confirm
- Atomic, single-use password reset token consumption
- Removed password reset account enumeration and `ISP_ALLOW_RESET_TOKEN_RESPONSE` backdoor
- Security policy validation (booleans/ints) with unprefixed keys returned
- Settings value type validation in `PUT /api/settings`
- Backup export redacts staff `password_hash`/`two_factor_*` for tenant admins
- Scoped backup restore: rejects `super_admin` rows, validates checksum, preserves existing
  credentials, blocks PK collisions, transactional with rollback
- Portal payments: pending claims only (no synchronous settlement), invoice balance checks,
  method restriction, idempotency key support
- Gateway webhooks: fresh timestamp required (5-minute freshness), tenant-owned invoice/
  subscriber validation, amount/currency caps, idempotent reconcile/settle
- `reconcileBankPayment` made idempotent and tenant-scoped
- NAS `radius_secret` and subscriber `pppoe_password` redacted from staff JSON
- NAS mutation and config generation gated to admin/technician roles
- RADIUS auth/accounting/disconnect tenant-attributed and tenant-scoped
- Atomic voucher `used_count` increment (prevents double-use)
- SMTP header-injection hardening (CRLF/`<>` validation on MAIL FROM/RCPT TO/headers)
- Monitoring host validation (IP/hostname, no leading `-`), TLS verification on by default
- SaaS: duplicate branch code → 409, branch update audit, `brand_logo_url` validation
- Mobile: `period` validation (YYYY-MM), unified ticket category enum, `nextNumber` for ticket
  numbering, payment claim amount/currency validation
- Subscribers: `pppoe_password` redacted from list/detail by default
- Public status: public event projection (no `creator_name`), allowlisted org branding
- Frontend: EnterpriseBilling gateway tables/mandates UI, Security policy keys/RBAC, Settings
  password rules, Notifications admin-only rules, AI cost/budget display, KB `canWrite`
  gating, Warehouse manager selector, Ops edit + analytics/usage, route-level code splitting
- `nextNumber` robust max-suffix computation
- 10 new security tests (`tests/phase15_security.test.js`)
- Root-level documentation: INSTALLATION.md, ARCHITECTURE.md, DATABASE.md, API_DOCUMENTATION.md,
  SECURITY.md, TROUBLESHOOTING.md, CHANGELOG.md

### Changed
- Full test suite: 82 → 92 tests (all pass)
- Migrations latest: v15 → v17
- Client bundle: single 1.16 MB chunk → route-level lazy chunks (no bundle warning)
- `server/db.js` `nextNumber` uses max suffix across all matching rows

### Fixed
- Accidental duplicate `period_days` key in `/api-analytics` response
- `users.phone` nonexistent insert column removed from `saas.js`
- Portal `/me` and `/invoices/:id` no longer leak raw `getSettings()`
- Security IP allowlist/session revocation super-admin protection
- Ops cross-tenant refs: `ip_pools.pool_id`, shaping `target_id`, `tr069.subscriber_id`
- Ticket numbering: `TKT-${Date.now()}` → `nextNumber('tickets', 'number', 'TKT')`
- Mobile: removed `bank_transfer` self-settlement, now pending claim only

## Version 1.0 (main @ 2698de6) — Phase 14.5 Multi-Warehouse

### Added
- Multi-warehouse inventory, stock ledger, serial registry
- Warehouse transfers, procurement, suppliers, equipment assignments
- 12 warehouse UI pages wired in `client/src/App.tsx`
- `tests/phase14_5.test.js` (10 tests)

## Version 0.x — Earlier Phases

- Core schema, auth, RBAC, migrations runner
- Subscriber CRM, plans, billing, invoices, payments
- Built-in RADIUS UDP server (Auth/Acct/CoA), NAS management
- Support tickets, notifications, dunning, reports
- Customer portal + mobile API, vouchers, FUP quotas, IPAM, announcements
- MikroTik, OLT/ONU, monitoring, SNMP, webhooks (code-complete)
- Enterprise billing/finance, gateways, communications, SaaS multi-tenancy
- Security hardening: 2FA, sessions, audit, anomaly detection, SLA
- AI intelligence: 8 agents, budgets, safe tools, forecasts
- Knowledge base + global search
- Production readiness: logging, health probes, Docker, CI
