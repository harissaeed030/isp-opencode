# Master Implementation Roadmap

Last updated: 2026-01-02 (branch `feature/autonomous-phase-15`, merged with `main` `2698de6`).

This roadmap records the platform's feature phases, what is implemented and verified on this branch,
and what remains intentionally out of scope or blocked on external systems/approvals.

## Status Legend

- **Done** — implemented, covered by automated tests/build verification on this branch.
- **External** — code and safe fallbacks exist, but live integration requires customer credentials,
  vendor accounts, or external infrastructure. Never claimed as live-tested.
- **Deferred** — documented gap; not implemented.

## Phase Summary

| Phase | Scope | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Core schema, auth, RBAC, migrations runner (`node:sqlite`) | Done | `server/migrations.js`, `server/auth.js`, `tests/api.test.js` |
| 2 | Subscribers CRM, plans, billing, payments, invoices | Done | `server/services/billing.js`, routes, `tests/api.test.js`, `tests/features.test.js` |
| 3 | Built-in RADIUS UDP server (Auth/Acct/CoA), NAS management, exports | Done | `server/services/radius.js`, `scripts/radius-test.js` (`radius:test` needs a running server) |
| 4 | Support tickets, notifications, dunning, reports | Done | `server/routes/*`, `tests/features*.test.js` |
| 5 | Customer portal + mobile API, vouchers, FUP quotas, IPAM, announcements | Done | `server/routes/portal.js`, `mobile.js`, `quotas.js`, `ipam.js`; tests |
| 6 | MikroTik, OLT/ONU, monitoring, SNMP, webhooks | Done (external adapters) | `server/services/mikrotik.js`, `olt/*`, `monitoring.js`; tests |
| 7 | Enterprise billing/finance, gateways, communications, SaaS multi-tenancy | Done (external adapters) | `server/services/finance.js`, `payments/*`, `communications.js`, `saas.js`; `tests/enterprise.test.js` |
| 8 | Security hardening, 2FA, sessions, audit, anomaly detection, SLA | Done | `server/services/security.js`, `anomaly.js`, `sla.js`; `tests/enterprise.test.js` |
| 14.5 | Multi-warehouse inventory, stock ledger, serial registry, warehouse UI | Done (merged via PR #2 into `main` `2698de6`) | `server/services/warehouse.js`, `/api/warehouse/*`, 12 warehouse UI pages, `tests/phase14_5.test.js` (10 tests) |
| 15a | Tenant isolation hardening across legacy APIs/services; migration v12 | Done | Commit `f0f532c`, `tests/tenant_isolation.test.js` (9 tests) |
| 15b | Production readiness: structured logging, health probes, Docker, CI, runbooks | Done | `server/lib/logger.js`, `/api/health/live`, `/api/health/ready`, `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml`, `tests/production.test.js` |
| 15c | AI intelligence: provider abstraction, budgets, safe tools, 8 agents, forecasts | Done | `server/services/ai/*`, `server/routes/ai.js`, `tests/ai.test.js` (9 tests), AI UI page |
| 15d | Knowledge base (staff + portal + AI tool), migration v15 seeded content | Done | `server/routes/kb.js`, `client/src/pages/KnowledgeBase.tsx`, portal Help tab, `tests/kb.test.js` (5 tests) |
| 15e | Global quick search across modules (tenant-scoped) | Done | `server/routes/search.js`, topbar search in `Layout.tsx`, test in `tests/kb.test.js` |
| 15f | Tracking docs, README accuracy pass | Done | This document plus audit, matrix and production report |
| 15g | Security hardening, external REST API, password history, UI wiring fixes | Done | Migrations v16/v17, `server/services/api-platform.js`, `server/routes/public-api.js`, `tests/phase15_security.test.js` (10 tests), 92/92 full suite |

## Phase 15 Details

### Tenant isolation (15a)
- Migration v12 adds `tenant_id` to `invoice_items`, `ticket_comments`, `quota_alerts`,
  `quota_overrides`, `ip_allocations`, `audit_logs` and backfills from owning records.
- Every tenant-scoped API filters by `req.tenantId`; `super_admin` selects a tenant with `x-tenant-id`.
- Secret settings (`token_secret`, `radius_secret`) are never returned by `/api/settings`; only
  `super_admin` can write them; audit details redact secrets.
- Backups are tenant-scoped for tenant admins; full restore/reset requires `super_admin`.

### Production readiness (15b)
- JSON structured logs with `X-Request-Id` propagation and recursive redaction of secret-like keys.
- `/api/health/live` and `/api/health/ready` with dependency checks (database, migrations, storage).
- Multi-stage non-root Docker image, hardened compose file, GitHub Actions CI
  (typecheck, build, tests, migration smoke test), deployment guide and operations runbook.

### AI subsystem (15c)
- Provider abstraction: `local` deterministic provider (default, zero network) and optional
  OpenAI-compatible provider via env. Any provider error/timeout falls back to local and marks the
  run `degraded`.
- Safe tools: allow-listed, read-only, tenant-scoped SQL helpers only; no write/DDL/shell tools.
- Budgets: per-tenant daily request/token limits (env-configurable), HTTP 429 when exhausted.
- Audit: every run stored in `ai_runs`, every tool call in `ai_tool_log`, usage in `ai_usage_daily`,
  and an `ai.agent.run` audit-log entry.
- Eight agents: `network_ops`, `billing`, `support`, `inventory`, `security`, `finance`,
  `reporting`, `system_admin`, with role-based access and default tool sets.
- Deterministic analytics: revenue/bandwidth linear-regression forecasts, churn-risk scoring,
  inventory stock-out projections and reorder suggestions, persisted insights.

### Knowledge base & global search (15d/15e)
- Tenant-scoped categories/articles with slugs, tags, draft/published status, view counts and
  helpfulness feedback. Published content is exposed to staff, the customer portal, the Support AI
  agent (`kb_search` tool) and global search.
- Global search queries subscribers, invoices, tickets, inventory and published KB articles in
  parallel, always filtered by tenant, with multi-term matching.

### Security, external API and UI hardening (15g)
- Migrations v16 (`password_history`, `security_password_history=5`) and v17 (`api_request_log`,
  `api_keys` index); idempotent and backward-compatible.
- Password strength + history enforcement across staff creation/update, SaaS staff and password
  reset; super-admin accounts cannot be created/escalated by tenant admins; reset-token response
  no longer enumerates users or exposes tokens; single-use token consumption is atomic.
- External `/api/v1` read API authenticated by hashed `X-API-Key` / `Bearer isk_...` keys with
  tenant-owned rate plans (burst, per-minute, monthly quota, HTTP 429) and request analytics
  (`/api/ops/api-analytics`, `/api/ops/api-keys/:id/usage`). All requests including 429s are logged.
- Portal payment submissions are pending claims only; settlement requires staff/gateway verification.
  Gateway webhooks require a fresh timestamp, validate tenant-owned invoice/subscriber references,
  cap settlement to invoice balance and reject duplicates/replays.
- Backup exports redact staff credential hashes; scoped restore rejects super-admin rows, validates
  checksum and PK ownership before a transactional upsert that preserves existing credentials.
- NAS `radius_secret` and subscriber `pppoe_password` are redacted from staff JSON; FreeRADIUS
  config generation and NAS mutation are admin/technician-gated; public status events omit
  `creator_name` and expose allowlisted org branding only.
- RADIUS authentication/accounting/disconnect are tenant-attributed and tenant-scoped; voucher
  use increments atomically; SMTP addresses are validated against header injection; monitoring
  probes validate hosts and verify TLS by default.
- Frontend fixes: EnterpriseBilling gateway transactions/reconciliations/mandates consume the real
  `/api/gateways` payload, Security policy keys/RBAC gating, Settings password rules, Notifications
  admin-only rule saving, AI cost and budget display, KnowledgeBase `canWrite` gating, Warehouse
  manager selector, Ops editing and API analytics/usage views.

## Deferred / External Items (Honest Status)

- **Live external integrations** (MikroTik RouterOS, OLT SSH/SNMP, TR-069 ACS push, JazzCash,
  Easypaisa, bank reconciliation, WhatsApp, SMS, SMTP, SNMP probes) are implemented against
  documented protocols but require real credentials/equipment and have not been exercised against
  production devices in this environment. TR-069 provisioning currently stores a config profile and
  marks the device provisioned; it does **not** push configuration to an ACS.
- **Browser visual QA**: no headless browser/Chromium is available in this environment, so UI
  changes were verified by TypeScript typecheck and production build, not screenshots.
- **Multi-warehouse inventory**: merged into `main` via PR #2 (`2698de6`) and integrated into this
  branch; 10/10 Phase 14.5 tests and full suite 92/92 pass.
- **Known architectural limitations**: the `settings` table and global unique indexes
  (`plans.code`, `account_no`, usernames) are shared across tenants; rate limiters and the RADIUS
  event feed are in-memory per process. A future migration is needed for fully per-tenant isolation.
- **Cross-tenant global unique keys**: `plans.code`, subscriber `account_no` and usernames remain
  globally unique by schema design; conflicts return clear 409 responses rather than being silently
  allowed. Per-tenant uniqueness would require a future table rebuild migration.
- **Date-sensitive FUP test (resolved)**: seeded RADIUS sessions are now clamped to the current
  billing month in `server/seed.js`, so quota evaluation has current-period usage and the FUP test
  passes on any calendar date (full suite 92/92 after merge and Phase 15g hardening).
- **Demo credentials** must be changed/removed before real production exposure; no secret rotation
  or deployment was performed.
