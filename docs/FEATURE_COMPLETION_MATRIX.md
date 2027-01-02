# Feature Completion Matrix

Branch: `feature/autonomous-phase-15` (merged with `main` `2698de6`). Last verified: 2026-01-02.

Legend: **Done** = implemented + automated test coverage; **Partial/External** = code present,
requires external credentials/devices for live use; **Deferred** = not implemented.

| Module | Feature | Status | Notes / Tests |
| --- | --- | --- | --- |
| Auth & RBAC | Staff JWT auth, roles (`admin`, `billing`, `support`, `technician`, `super_admin`), permissions, login history, lockout, 2FA/TOTP, sessions | Done | `server/auth.js`, `server/services/security.js`, `tests/api.test.js`, `tests/enterprise.test.js` |
| Tenancy | Tenant middleware, subscription limits, branding, tenant selector for `super_admin` | Done | `server/services/tenancy.js` |
| Tenant isolation | `tenant_id` scoping and IDOR protection across all legacy/new APIs | Done | Commit `f0f532c`, `tests/tenant_isolation.test.js` (9 tests) |
| Subscribers | CRM CRUD, search/filter, CSV, PPPoE creds, status, detail view | Done | `server/routes/subscribers.js`, client Subscribers/SubscriberDetail |
| Plans | Plan CRUD, bandwidth/data cap config | Done | `server/routes/plans.js` |
| Billing | Invoices, partial payments, voiding, aging, billing cycle, exports | Done | `tests/api.test.js`, `tests/features.test.js` |
| Finance | Multi-currency, expenses, P&L, collections, reconciliation, staff performance | Done | `server/services/finance.js`, `tests/enterprise.test.js` |
| Payment gateways | JazzCash, Easypaisa, bank transfer checkout/verify/reconcile, mandates, webhooks, idempotency | Partial/External | `server/services/payments/*`; live merchant credentials required |
| RADIUS | Built-in UDP Auth/Acct/CoA, PAP/CHAP, session tracking, event feed, FreeRADIUS exports | Done | `server/services/radius.js`, `scripts/radius-test.js` (run against live server) |
| Network | NAS devices, live sessions, disconnect, status events, maintenance | Done | `server/routes/network.js`, `tests/features*.test.js` |
| Collections | Dunning rules/run/preview, notifications, templates | Done | `server/services/dunning.js`, `notifications.js` |
| Support | Tickets, workflow, comments, assignment, SLA due dates, CSV | Done | `server/routes/tickets.js`; `tenant_isolation.test.js` |
| Portal | Customer login, invoices, payments, usage, tickets, notices, **Help Center (KB)** | Done | `client/src/pages/Portal.tsx`, `tests/kb.test.js`, `tenant_isolation.test.js` |
| Mobile API | Profile, usage, invoices/PDF, payments, tickets | Done | `server/routes/mobile.js`, `tests/enterprise.test.js` |
| Inventory | CPE stock catalog, assignments/returns, low-stock, CSV | Done | `server/routes/inventory.js` |
| Multi-warehouse inventory | Warehouses, per-warehouse stock, movements ledger, serial registry, transfers, procurement, suppliers, assignments, UI | Done | Merged via PR #2 (`2698de6`); `tests/phase14_5.test.js` (10 tests); 12 `warehouse/*` pages wired in `App.tsx` |
| Vouchers | Hotspot voucher generation/revoke/export | Done | `server/routes/vouchers.js` |
| FUP / Quotas | Period usage, alerts, overrides, evaluation, throttling | Done | `server/services/quotas.js`; seeded sessions clamped to current month so test is date-robust |
| IPAM | Pools, allocations, release, export | Done | `server/services/ipam.js` |
| Announcements | Targeted broadcasts, preview | Done | `server/routes/announcements.js` |
| MikroTik | RouterOS connection test, PPPoE provisioning, queues, health, backups, logs | Partial/External | `server/services/mikrotik.js`; live RouterOS device required |
| OLT / ONU | Huawei/ZTE/VSOL adapters, discovery, optical polling, provisioning, fault tracking | Partial/External | `server/services/olt/*`; live OLT credentials required |
| Monitoring | Targets, probes, latency/loss, topology, incidents | Partial/External | `server/services/monitoring.js`; real targets required for live probes |
| SLA | Policies, reporting, credits | Done | `server/services/sla.js`, `tests/enterprise.test.js` |
| Communications | WhatsApp/SMS/SMTP dispatch with templates, messages, retry | Partial/External | `server/services/communications.js`; provider env credentials required |
| SaaS | Subscription plan limits, branding, branches, tenant management, tenant staff | Done | `server/routes/saas.js`, `tests/enterprise.test.js` |
| Anomaly detection | Statistical bandwidth anomaly scoring, events, settings, UI | Done | `server/services/anomaly.js`, `tests/enterprise.test.js` |
| Ops & Integrations | Rate plans, API keys, DNS/DHCP/shaping records, TR-069 device records, email-to-ticket, chatbot intents | Partial/External | TR-069 saves profile only (no ACS push); email ingest requires configured mailbox/webhook |
| **AI intelligence** | Provider abstraction (local + OpenAI-compatible), fallback, budgets, tool logging, audit | Done | `tests/ai.test.js` (9 tests) |
| **AI agents** | Network Ops, Billing, Support, Inventory, Security, Finance, Reporting, System Admin | Done | Role-restricted, read-only tenant-scoped tools; `tests/ai.test.js` |
| **AI analytics** | Revenue forecast, bandwidth forecast, churn risk, inventory stock-out/reorder, insights | Done | `tests/ai.test.js`, `server/services/ai/forecast.js` |
| **AI UI** | Agents console, insights, forecast charts/tables, churn table, run history | Done | `client/src/pages/AI.tsx`; typecheck + build |
| **Knowledge base** | Categories/articles, draft/publish, slug, tags, feedback, portal Help, AI `kb_search` | Done | `tests/kb.test.js` (5 tests), migrations v13/v15 |
| **Global search** | Topbar quick search across subscribers, invoices, tickets, inventory, KB (tenant-scoped) | Done | `server/routes/search.js`, `Layout.tsx`, tested in `tests/kb.test.js` |
| Security headers / health | CSP/security headers, `/api/health`, `/live`, `/ready` | Done | `server/index.js`, `tests/production.test.js` |
| Observability | Structured JSON logging, `X-Request-Id`, recursive secret redaction | Done | `server/lib/logger.js`, `tests/production.test.js` |
| DevOps | Dockerfile (non-root), docker-compose, `.dockerignore`, GitHub Actions CI, deployment/runbook docs | Done | Build/image not executed here (no Docker daemon verification claimed) |
| Backups | Secret-safe settings, credential-redacted tenant export, tamper-checked scoped restore | Done | `tests/tenant_isolation.test.js`, `tests/phase15_security.test.js` |
| External REST API | `/api/v1` tenant-scoped read API, hashed API keys, rate plans/quotas/429, usage analytics | Done | `server/services/api-platform.js`, `server/routes/public-api.js`, `tests/phase15_security.test.js` |
| Password security | Strength + history, atomic reset-token consumption, no account enumeration | Done | Migrations v16, `tests/phase15_security.test.js` |
| Secrets in JSON | NAS RADIUS secrets, PPPoE passwords, staff hashes redacted from API responses | Done | `tests/phase15_security.test.js` |
| Migrations | Idempotent versioned migrations v1–v17 | Done | `tests/phase14_5.test.js` v11, `tests/tenant_isolation.test.js` v12, `tests/kb.test.js`/`tests/ai.test.js` v13+; migration smoke in CI |
| UI/UX | Sidebar navigation (including Warehouse section), AI/KB/warehouse pages, theme toggle, toast/modal primitives, portal Help tab | Done | Client `tsc --noEmit` + `pnpm build` |
