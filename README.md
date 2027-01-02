# ISP Suite — Complete Internet Service Provider Platform

A full-stack, self-contained ISP operations platform covering subscriber management, billing and collections, a built-in RADIUS/PPPoE server, support tickets, reporting, and staff administration.

Built with **Node.js 24** (`node:sqlite` — no native modules to compile; minimum 22.5), **Express 5**, **React 19**, **Vite 6**, **TypeScript**, **Recharts**, and **lucide-react**.

---

## Quick Start

Requirements: Node.js >= 22.5 (24 recommended) with Corepack enabled.

```bash
cd isp-suite
corepack pnpm install
corepack pnpm approve-builds --all   # first install only (allows esbuild postinstall)
corepack pnpm build                  # compile React frontend into dist/
corepack pnpm start                  # http://localhost:3000
```

On first start the SQLite database (`data/isp.db`) is created and seeded automatically with a realistic demo ISP ("Northstar Fiber").

**Default login:** `admin` / `admin123`

Additional demo accounts:

| Username | Password | Role | Access |
|---|---|---|---|
| `admin` | `admin123` | admin | Full access, settings, backups, staff |
| `billing` | `billing123` | billing | Subscribers, plans, invoices, payments, billing runs |
| `support` | `support123` | support | Subscribers, tickets, reports (read-only) |
| `tech` | `tech123` | technician | Network, NAS, sessions, disconnect, tickets |
| `superadmin` | `superadmin123` | super_admin | Super admin — multi-tenant management, all permissions |

**Customer portal demo login** (from `#/portal` or the "Customer Portal" button): `NS-1001` / `fiber1000` (any subscriber's account number + PPPoE password works; find them on the Subscribers page).

### Development mode

```bash
corepack pnpm dev       # runs API + Vite dev server (http://localhost:5173, proxies /api)
corepack pnpm test      # integration tests (API, RBAC, billing, portal, inventory, multi-warehouse, vouchers, FUP, IPAM, broadcasts, RADIUS, migrations, multi-tenant, gateways, 2FA, security, finance, monitoring, MikroTik, OLT, tenant isolation, AI agents/forecasts, knowledge base, search, health/logging)
corepack pnpm exec tsc -p client/tsconfig.json --noEmit  # client typecheck
corepack pnpm radius:test  # live UDP RADIUS Access/Accounting protocol test (server must be running)
corepack pnpm seed      # seed demo data (use --force to overwrite existing data)
```

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `ISP_DB_PATH` | `data/isp.db` | SQLite database file |
| `ISP_TOKEN_SECRET` | generated & persisted in DB | JWT HMAC secret (set explicitly in production) |
| `ISP_ALLOW_DEMO_RESET` | `0` | Set `1` only on non-production to allow destructive demo reset |
| `ISP_ALLOW_RESET_TOKEN_RESPONSE` | `0` | Set `1` to return password reset token in API response (dev only) |
| `JAZZCASH_INTEGRITY_SALT` | — | JazzCash merchant integrity salt (env only, never in code) |
| `EASYPAISA_INTEGRITY_SALT` | — | Easypaisa integrity salt / private key (env only) |
| `WHATSAPP_ACCESS_TOKEN` | — | WhatsApp Business Cloud API access token |
| `WHATSAPP_PHONE_NUMBER_ID` | — | WhatsApp Business phone number ID |
| `SMS_GATEWAY_URL` | — | Generic SMS gateway HTTP endpoint |
| `EMAIL_SMTP_HOST` | — | SMTP host for email notifications |
| `EMAIL_SMTP_USER` / `EMAIL_SMTP_PASS` | — | SMTP credentials |
| `ISP_AI_PROVIDER` | `local` | `local` deterministic AI (no network) or `openai` (OpenAI-compatible endpoint) |
| `ISP_AI_MODEL` / `ISP_AI_BASE_URL` / `ISP_AI_API_KEY` | `gpt-4o-mini` / OpenAI URL / — | Optional external AI provider; any failure falls back to local mode |
| `ISP_AI_DAILY_REQUEST_LIMIT` / `ISP_AI_DAILY_TOKEN_LIMIT` | `200` / `500000` | Per-tenant daily AI budgets (HTTP 429 when exhausted) |
| `ISP_LOG_LEVEL` / `ISP_LOG_SILENT` | `info` / unset | Structured logging verbosity / silence (tests) |

See `.env.example` for the full list of enterprise environment variables.

---

## Features

### 1. Subscriber CRM
- Account numbers, service plans, connection type, NAS assignment, static IP, MAC address, VLAN, billing day, expiry, notes.
- PPPoE credentials with one-click password regeneration, linked invoices/payments/sessions/tickets on the subscriber detail page.
- Search across name, account number, PPPoE username, phone and email; filter by status and plan; paginated; CSV export.

### 2. Service Plans
- Download/upload Mbps, burst ratio, data cap, VLAN ID, billing cycle, monthly price, active flag.
- RADIUS `Filter-Id` and VLAN reply attributes derived directly from plans.

### 3. Billing & Collections
- Monthly billing run (`POST /api/billing/run`) generates prorated/monthly invoices for active and suspended subscribers, with configurable tax rate, due days and invoice/payment prefixes.
- All money stored as **integer cents**; payments auto-apply to oldest unpaid invoice or become account credit; balances are recomputed transactionally.
- Printable invoice view, partial payments, voiding, payment deletion, receivables aging buckets (current, 1–30, 31–60, 60+ days), CSV exports.

### 4. Built-in RADIUS Server
Real UDP RFC 2865 / 2864 / 3576 server implemented in `server/services/radius.js`:

| Port | Protocol | Behavior |
|---|---|---|
| `1812` | Access-Request | PAP (MD5 password hiding) and CHAP authentication against subscriber PPPoE credentials; rejects suspended/pending/expired/unknown accounts; returns `Filter-Id`, `Session-Timeout`, `Acct-Interim-Interval`, static IP and VLAN attributes. |
| `1813` | Accounting-Request | Start (1), Interim-Update (3), Stop (2); tracks octets, packets, duration, terminate cause and live session state. |
| `3799` | Disconnect / CoA | RFC 3576 Disconnect-Request terminates an active session by username or Acct-Session-Id (ACK/NAK). |

- Client validation by NAS IP + shared secret, request authenticator verification, per-IP rate limiting, event log.
- Export ready-to-use FreeRADIUS `clients.conf` and `users` files from **RADIUS Config**.
- NAS device management (BRAS/OLT/router/switch), live session table, manual session disconnect and session simulator.

> Local protocol verification: start the server, then run `corepack pnpm radius:test`. Loopback requests are mapped to the first active NAS so you can test without external equipment.

### 5. Support Tickets
- Categories, priorities, status workflow (open → in_progress → waiting → resolved → closed), assignments, due dates, threaded comments, CSV export.

### 6. Dashboard & Reports
- KPI cards (active subscribers, MRR/ARR, outstanding, active sessions, open tickets, collections), revenue & traffic charts, plan mix, NAS status and support queue.
- Revenue, subscriber growth/geography, utilization and top consumers reports with CSV exports.

### 7. Customer Self-Service Portal (`#/portal`)
- Separate 24-hour portal JWT signed for a single subscriber; staff and portal tokens are strictly isolated (a portal token cannot call staff APIs and vice versa).
- Customers sign in with their **account number** (or PPPoE username) and **PPPoE password** — visible on each subscriber's detail page in the staff console.
- Overview, invoices with printable statements, online payment submission, payment history, connection/session usage, support ticket creation + threaded replies, network notices, and in-app notifications.
- Toggle portal availability and online payments under **Settings → Portal & Automation**.

### 8. CPE Inventory & Asset Assignment (legacy API preserved)
- Stock catalog for ONTs, routers, switches, cables, adapters and SIMs with SKU, manufacturer/model, unit price, reorder thresholds, warehouse location and CSV export.
- Assign equipment with a unique serial number to a subscriber (decrements stock), return assets (restores stock), and view assigned CPE on the subscriber detail page.
- Low-stock summary KPIs and alerts.
- Legacy endpoints now delegate to the Phase 14.5 multi-warehouse stock ledger, so existing data and integrations stay consistent.

### 8a. Enterprise Multi-Warehouse Inventory Management (Phase 14.5)
- Multiple warehouses per tenant with types, managers, staff access and per-warehouse valuation.
- Per-warehouse stock with on-hand/reserved/damaged/defective/in-transit buckets, weighted average cost and an immutable movement ledger.
- Serialized item registry with tenant-wide uniqueness, warranty tracking, subscriber assignment, condition-aware returns and replacements.
- Stock transfers with approval, partial dispatch, partial receiving, transit damage and cancellation.
- Suppliers, purchase orders, goods received notes (GRN), supplier payments and purchase returns.
- Low-stock, out-of-stock, overdue-PO and warranty alerts integrated with the existing notification pipeline; inventory dashboard and CSV reports.
- Twelve pages under the **Warehouse** sidebar group. See [docs/INVENTORY_MANAGEMENT.md](docs/INVENTORY_MANAGEMENT.md).

### 9. Network Status & Maintenance
- Publish scheduled maintenance, outages, incidents and upgrades with severity, affected NAS/city, start/end times and status.
- Public status endpoint (`GET /api/public/status`) drives both the customer portal notices and a public overall `operational` / `degraded` indicator.

### 10. Automated Dunning & Notifications
- Configurable overdue reminder and auto-suspension thresholds (`dunning_enabled`, `dunning_reminder_days`, `dunning_suspend_days`).
- `POST /api/dunning/run` (with `dry_run` preview) creates `overdue_reminder` / `suspension_notice` in-app notifications, suspends severely overdue subscribers and writes audit entries.
- Payment receipts are generated automatically whenever a payment is recorded; full notification log filterable by template.

### 11. Hotspot Vouchers & RADIUS Event Feed
- Generate 1–100 time-limited voucher codes with a speed plan, session limit and expiry; export as CSV or revoke instantly.
- Vouchers authenticate directly against the built-in RADIUS server (username = password = voucher code), returning `Filter-Id` and `Session-Timeout` and consuming one use per authentication.
- Live RADIUS event feed (`GET /api/network/radius/events`) auto-refreshes on the RADIUS Config page with Accept/Reject/Accounting/CoA events.

### 12. Usage Quotas / Fair Usage Policy (FUP)
- Monthly data caps on service plans (e.g. 100 / 250 / 500 / 1000 GB, or unlimited for business tiers) aggregated from RADIUS accounting octets.
- Configurable warning threshold (`fup_warning_pct`), throttle speed (`fup_throttle_mbps`) and master toggle (`fup_enabled`) under **Settings → Portal & Automation**.
- `POST /api/quotas/evaluate` (with `apply: false` preview) generates `quota_warning` / `quota_exceeded` notifications and in-app alerts without duplicating actions.
- Per-subscriber quota overrides (custom cap, forced throttle, reason); capped accounts receive a downgraded `Filter-Id` and `Reply-Message` on RADIUS Access-Accept.
- Usage meter also shown in the customer portal and subscriber detail; CSV export available.

### 13. IP Address Management (IPAM)
- Create IPv4 CIDR pools (`/8`–`/30`, up to 1024 host addresses) with gateway, VLAN, area and NAS mapping; overlapping subnets are rejected.
- All usable host addresses are generated automatically; allocate the next free IP or a specific address to a subscriber (or reserve it), reassign with `reassign: true`, and release back to the pool.
- Allocations synchronize `subscribers.static_ip` and the RADIUS `Framed-IP-Address` reply attribute; CSV export included.

### 14. Bulk Announcements
- Compose broadcasts with subject, body and notification template, targeting subscribers by account status, plan, city and/or NAS.
- `POST /api/announcements/preview` counts and samples the audience before delivery; sending creates one in-app notification per matched subscriber (visible in the customer portal) and writes an audit entry.

### 15. Administration
- Organization branding, currency, tax, invoicing, portal, dunning, FUP and RADIUS settings.
- Role-based access control (`admin`, `billing`, `support`, `technician`, `super_admin`), scrypt password hashing, JWT bearer tokens, audit log of state-changing actions.
- Full JSON database backup/restore (including inventory, events, notifications, vouchers, quotas, IPAM and announcements) and one-click demo reset.
- Light/dark theme and responsive layout.

### 16. MikroTik RouterOS Automation
- Binary RouterOS API client (TCP 8728 / TLS 8729) with word-length encoding, MD5-challenge login, print/add/set/remove commands.
- Multi-router registry with encrypted secrets (AES-256-GCM at rest), connection test, health monitoring (CPU/memory/uptime/version).
- PPPoE secret auto-provisioning with speed profile and simple-queue bandwidth management.
- Suspend/activate/disconnect subscribers directly from the ISP console.
- Router configuration backup with encrypted storage and sync audit log.

### 17. OLT / ONU Management (Huawei, ZTE, VSOL)
- Capability-based adapters per vendor with CLI (Telnet) and SNMP v2c transport.
- OLT device registry, ONU discovery and registration, subscriber-to-ONU mapping.
- Optical power (Rx/Tx) polling with threshold-based alerts and fiber fault tracking.
- ONU provisioning and deactivation; unsupported operations return explicit capability errors.

### 18. Advanced Network Monitoring
- Active TCP/HTTP/ICMP probes with latency, packet loss and uptime tracking.
- Outage detection with automatic incident lifecycle (open → resolved) and audit events.
- Network topology map with nodes (targets, NAS, MikroTik, OLT) and editable links.
- Background monitor loop with configurable interval; per-target samples and trends.

### 19. Enterprise Billing & Finance
- Multi-currency support (USD, PKR, EUR, GBP, AED) with exchange rates and conversion.
- Invoice tax snapshots, discounts, per-invoice currency, expenses and profit & loss reporting.
- Collection statistics, staff performance metrics, gateway reconciliation.
- PDF and XLSX report export (dependency-free, built-in generators).

### 20. Pakistan Payment Gateways (JazzCash / Easypaisa / Bank Transfer)
- JazzCash HMAC-SHA256 sorted-field signature verification; Easypaisa HMAC or RSA-SHA256.
- Signed, idempotent webhook callbacks with duplicate detection and auto-settlement.
- Bank transfer manual verification queue with staff reconciliation.
- No payment secrets stored in source code — all credentials from environment variables.
- Gateway transactions table with unique idempotency keys and reconciliation entries.

### 21. Communication Automation (WhatsApp / SMS / Email)
- WhatsApp Business Cloud API integration with template-based messaging.
- Generic HTTP SMS gateway adapter (GET/POST, configurable auth header).
- Native SMTP email sender (implicit TLS on 465, STARTTLS on 587/25).
- Template engine with `{{placeholder}}` rendering and per-channel enable/disable.
- Event-driven dispatch (payment reminder, service expiry, disconnect/reconnect, complaint, quota warnings) with delivery logs and retry.

### 22. Enterprise SaaS & Multi-Tenancy
- Tenants, branches, subscription plans (starter/growth/enterprise) with expiry and subscriber limits.
- Default tenant `1` maps all pre-existing records — zero data migration required.
- Tenant isolation enforced on all queries; super admin can switch tenant context via `x-tenant-id` header.
- Tenant-specific branding (name, color, logo, currency, symbol).
- Tenant staff management with per-plan staff limits.

### 23. Advanced Security
- TOTP 2FA (RFC 6238) with backup codes, setup/enable/disable flow.
- Session management with `user_sessions` table, revocation, and JWT `jti` binding.
- Login history with IP, user-agent, status and reason; account lockout after failed attempts.
- Per-user and per-tenant IP allowlists with CIDR support.
- Granular permission matrix (`permissions` table) with wildcard support.
- Security events log, rate limiting on API and auth endpoints, secure backup with AES-256-GCM encryption.

### 24. AI Anomaly Detection
- Statistical (z-score based) anomaly detection on subscriber bandwidth usage from RADIUS accounting octets.
- Flags subscribers whose monthly usage deviates significantly from the mean (configurable z-score threshold, default 2.5σ).
- Detects plan-cap exceeders (>120% of data cap) and multi-of-mean users (configurable multiplier, default 3x).
- Severity levels: normal / warning / critical; anomaly events stored with audit trail and acknowledge workflow.
- Settings: `anomaly_enabled`, `anomaly_z_threshold`, `anomaly_cap_multiplier`, `anomaly_auto_throttle`.

### 25. SLA Management
- SLA policies per plan or all plans with uptime guarantee %, penalty % and service credit cents.
- SLA reports computed from monitor outage incidents (downtime minutes, uptime %).
- Credit calculation for SLA breaches; one-click apply of service credits to subscriber balances.
- Credit log with audit entries.

### 26. Mobile App API
- REST endpoints under `/api/mobile` for iOS/Android customer apps (authenticated via portal JWT).
- Subscriber profile, daily usage history, invoices with PDF links, payment submission, support ticket creation.
- Scoped to a single subscriber via `scope: 'portal'` token — same strict isolation as the customer portal.

### 27. Advanced Feature Roadmap (Phase 14+)
- AI/ML anomaly detection (shipped), mobile app API (shipped), SLA management (shipped), DNS/DHCP/shaping/rate-plan records, email-to-ticket ingest, WhatsApp chatbot intents, API keys, TR-069 device profiles.
- TR-069 status: devices/profiles are stored and marked provisioned after saving a config profile; the app does **not** push configuration to an ACS. A live ACS/GenieACS integration is still required for real remote provisioning.
- Multi-warehouse inventory (shipped in Phase 14.5): warehouses, per-warehouse stock, stock ledger, serial registry, transfers, procurement, suppliers, payments, equipment assignments, alerts and 12 UI pages; see `docs/INVENTORY_MANAGEMENT.md`.

### 28. AI Intelligence & Agents
- Provider abstraction: deterministic `local` provider (default, no network calls) plus optional OpenAI-compatible provider via environment variables; slow/failed/unconfigured providers fall back to local and mark the run `degraded`.
- Eight role-aware agents: Network Ops, Billing, Support, Inventory, Security, Finance, Reporting, System Admin.
- Safe tools: 15 allow-listed, read-only, tenant-scoped data tools (network, billing, support, KB search, inventory, security, finance, KPI, churn, forecasts, system status). No arbitrary SQL, shell, or write tools.
- Governance: per-tenant daily request/token budgets (HTTP 429), `ai_runs` history, `ai_tool_log`, `ai_usage_daily`, and `ai.agent.run` audit entries.
- Deterministic analytics: revenue and bandwidth linear-regression forecasts, subscriber churn-risk scoring, inventory stock-out/reorder projections, and persisted insights.
- UI: **AI Agents & Forecasts** page (agent console, insights, forecast charts, churn/inventory tables, run history).

### 29. Knowledge Base
- Tenant-scoped categories and articles with slugs, tags, draft/published status, view counts and helpfulness feedback.
- Staff management page (**Knowledge Base**) plus search; published articles appear in the customer portal **Help & Guides** tab.
- The Support AI agent searches published articles through the `kb_search` tool. Starter articles are seeded for tenant 1 by migration v15.

### 30. Global Search, Tenant Isolation & Production Readiness
- Topbar quick search (`GET /api/search?q=`) across subscribers, invoices, tickets, inventory and published KB articles; always tenant-scoped and multi-term.
- Tenant isolation hardening: migration v12 adds/backfills `tenant_id` on child tables; all legacy APIs filter by tenant; settings never expose `token_secret`/`radius_secret`; tenant-scoped backups; super-admin-only restore/reset.
- Structured JSON logging with `X-Request-Id` and recursive secret redaction; `/api/health/live` and `/api/health/ready`.
- Multi-stage non-root `Dockerfile`, `docker-compose.yml`, GitHub Actions CI (typecheck/build/test/migration smoke), deployment guide and operations runbook.

---

## API Overview

All endpoints are under `/api`. `/api/health`, `/api/health/live`, `/api/health/ready`, `/api/auth/login`, `/api/portal/login`, and `/api/public/status` are public; staff endpoints require `Authorization: Bearer <staff token>`, and `/api/portal/*` (other than login) requires `Authorization: Bearer <portal token>`.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login`, `GET /auth/me`, `POST /auth/logout`, `POST /auth/change-password` |
| Dashboard | `GET /dashboard` |
| Subscribers | `GET/POST /subscribers`, `GET/PUT/DELETE /subscribers/:id`, `POST /subscribers/:id/credentials`, `GET /subscribers/export.csv` |
| Plans | `GET/POST /plans`, `GET/PUT/DELETE /plans/:id` |
| Billing | `GET /invoices`, `GET /invoices/:id`, `POST /invoices`, `POST /invoices/:id/payments`, `POST /invoices/:id/void`, `GET /invoices/export.csv`, `GET /payments`, `POST /payments`, `DELETE /payments/:id`, `GET /payments/export.csv`, `POST /billing/run`, `GET /billing/aging` |
| Network | `GET/POST /network/nas`, `GET/PUT/DELETE /network/nas/:id`, `GET /network/nas/:id/config`, `GET /network/sessions`, `GET /network/sessions/export.csv`, `POST /network/sessions/:id/disconnect`, `POST /network/sessions/simulate`, `GET /network/radius/status`, `GET /network/radius/config/:file`, `GET /network/radius/events`, `GET/POST/PUT/DELETE /network/events` |
| Tickets | `GET/POST /tickets`, `GET/PUT/DELETE /tickets/:id`, `POST /tickets/:id/comments`, `GET /tickets/export.csv` |
| Reports | `GET /reports/revenue`, `GET /reports/subscribers`, `GET /reports/bandwidth?days=14`, `GET /reports/export/:type` |
| Customer Portal | `POST /portal/login`, `GET /portal/me`, `GET /portal/invoices`, `GET /portal/invoices/:id`, `GET/POST /portal/payments`, `GET /portal/sessions`, `GET /portal/quota`, `GET/POST /portal/tickets`, `GET /portal/tickets/:id`, `POST /portal/tickets/:id/comments`, `GET /portal/notifications`, `GET /portal/status`, `GET /portal/kb`, `GET /portal/kb/:id`, `POST /portal/kb/:id/feedback` |
| Public Status | `GET /public/status` |
| Inventory (legacy) | `GET /inventory/summary`, `GET/POST /inventory/items`, `PUT/DELETE /inventory/items/:id`, `GET/POST /inventory/assignments`, `POST /inventory/assignments/:id/return`, `GET /inventory/export.csv` |
| Warehouses | `GET/POST /warehouse/warehouses`, `GET/PUT/DELETE /warehouse/warehouses/:id`, `GET/POST/DELETE /warehouse/warehouses/:id/users(/:userId)`, `GET /warehouse/warehouses/:id/valuation`, `GET/POST /warehouse/categories`, `PUT/DELETE /warehouse/categories/:id` |
| Warehouse Catalog | `GET/POST /warehouse/items`, `GET/PUT/DELETE /warehouse/items/:id` |
| Warehouse Stock | `GET /warehouse/stock`, `/stock/low-stock`, `/stock/export.csv`, `POST /warehouse/stock/{receive,issue,adjust,damage}`, `GET /warehouse/movements`, `/movements/export.csv`, `GET /warehouse/serials`, `/serials/:id` |
| Transfers & Equipment | `GET/POST /warehouse/transfers`, `GET /warehouse/transfers/:id`, `POST /warehouse/transfers/:id/{approve,dispatch,receive,cancel}`, `GET/POST /warehouse/assignments`, `GET /warehouse/assignments/:id`, `POST /warehouse/assignments/:id/{return,replace}` |
| Procurement | `GET/POST /warehouse/suppliers`, `GET/PUT/DELETE /warehouse/suppliers/:id`, `GET/POST /warehouse/purchase-orders`, `GET/PUT /warehouse/purchase-orders/:id`, `POST /warehouse/purchase-orders/:id/{approve,cancel,grn}`, `GET /warehouse/goods-received`, `GET /warehouse/goods-received/:id`, `GET/POST /warehouse/supplier-payments`, `GET/POST /warehouse/purchase-returns`, `GET /warehouse/purchase-returns/:id`, `POST /warehouse/purchase-returns/:id/{complete,cancel}` |
| Inventory Alerts & Reports | `GET/POST /warehouse/alerts`, `POST /warehouse/alerts/{evaluate,:id/acknowledge,:id/resolve}`, `GET /warehouse/dashboard`, `GET /warehouse/reports/{valuation,movement-summary,low-stock}` |
| Collections | `GET /notifications`, `POST /dunning/run` (`{ dry_run: true }` for preview) |
| Vouchers | `GET /vouchers`, `POST /vouchers/generate`, `POST /vouchers/:id/revoke`, `DELETE /vouchers/:id`, `GET /vouchers/export.csv` |
| Quotas / FUP | `GET /quotas`, `GET /quotas/export.csv`, `POST /quotas/evaluate`, `PUT/DELETE /quotas/override/:subscriber_id` |
| IPAM | `GET /ipam/summary`, `GET/POST /ipam/pools`, `DELETE /ipam/pools/:id`, `GET/POST /ipam/allocations`, `POST /ipam/allocations/:id/release`, `GET /ipam/export.csv` |
| Announcements | `GET/POST /announcements`, `POST /announcements/preview`, `DELETE /announcements/:id` |
| Settings | `GET/PUT /settings`, `GET/POST /users`, `PUT/DELETE /users/:id`, `GET /audit`, `GET /backup`, `POST /backup/restore`, `POST /system/reset-demo` |
| MikroTik | `GET/POST/DELETE /mikrotik/routers`, `POST /mikrotik/routers/:id/{test,sync,health,backup}`, `GET /mikrotik/backups`, `GET /mikrotik/backups/:id`, `GET /mikrotik/logs`, `POST /mikrotik/subscribers/:id/{provision,suspend,activate,disconnect}` |
| OLT | `GET /olt/capabilities`, `GET/POST/DELETE /olt/devices`, `POST /olt/devices/:id/{discover,poll-optical}`, `GET/POST /olt/onu`, `GET /olt/onu/:id`, `POST /olt/onu/:id/{provision,register,deactivate}`, `PUT /olt/onu/:id/map`, `GET /olt/optical-alerts`, `POST /olt/optical-alerts/:id/ack`, `GET /olt/faults`, `POST /olt/faults`, `POST /olt/faults/:id/resolve` |
| Monitoring | `GET /monitor/summary`, `GET /monitor/topology`, `POST /monitor/topology/links`, `GET/POST/DELETE /monitor/targets`, `POST /monitor/targets/:id/check`, `GET /monitor/targets/:id/samples`, `GET/POST /monitor/incidents`, `POST /monitor/incidents/:id/resolve`, `POST /monitor/run` |
| Finance | `GET /finance/overview`, `GET/POST /finance/expenses`, `DELETE /finance/expenses/:id`, `GET /finance/convert`, `PUT /invoices/:id/finance` |
| Gateways | `GET /gateways`, `POST /gateways/checkout`, `POST /gateways/verify/:id`, `POST /gateways/bank/reconcile`, `POST /gateways/mandates`, `DELETE /gateways/mandates/:id`, `POST /api/gateways/webhook/:provider` (public) |
| Communications | `GET /communications/overview`, `GET /communications/templates`, `PUT /communications/templates/:key`, `GET /communications/messages`, `POST /communications/send`, `POST /communications/dispatch`, `POST /communications/retry` |
| SaaS | `GET /saas/subscription`, `PUT /saas/branding`, `GET/POST /saas/branches`, `PUT/DELETE /saas/branches/:id`, `GET /saas/tenants`, `POST /saas/tenants`, `PUT /saas/tenants/:id`, `POST /saas/tenants/:id/staff` |
| Security | `GET /security/overview`, `POST /security/2fa/setup`, `POST /security/2fa/enable`, `POST /security/2fa/disable`, `GET /security/sessions`, `DELETE /security/sessions/:jti`, `POST /security/sessions/revoke-all`, `GET /security/login-history`, `GET /security/events`, `PUT /security/policy`, `PUT /security/users/:id/ip-allowlist`, `GET /security/permissions`, `POST /security/password-reset/request`, `POST /security/password-reset/confirm` |
| Anomaly | `GET /anomaly/scores`, `GET /anomaly/events`, `POST /anomaly/events/:id/acknowledge`, `GET/PUT /anomaly/settings` |
| Mobile | `GET /mobile/me`, `GET /mobile/usage`, `GET /mobile/invoices`, `GET /mobile/invoices/:id/pdf`, `POST /mobile/payments`, `GET/POST /mobile/tickets`, `GET /mobile/profile` |
| SLA | `GET/POST /sla/policies`, `GET /sla/report`, `GET /sla/credits`, `POST /sla/credits/apply`, `GET /sla/credit-log` |
| AI | `GET /ai/health`, `GET /ai/agents`, `POST /ai/agents/:id/run`, `GET /ai/runs`, `GET /ai/runs/:id`, `GET /ai/tool-logs`, `GET /ai/insights`, `POST /ai/insights/refresh`, `GET /ai/forecast/{revenue,bandwidth,inventory}`, `GET /ai/churn`, `GET /ai/budget` |
| Knowledge Base | `GET/POST /kb/categories`, `PUT/DELETE /kb/categories/:id`, `GET/POST /kb/articles`, `GET/PUT/DELETE /kb/articles/:id`, `GET /kb/search?q=`, `POST /kb/articles/:id/feedback` |
| Global Search | `GET /search?q=` |
| Health | `GET /health`, `GET /health/live`, `GET /health/ready` |
| Ops | `GET/POST/PUT/DELETE /ops/rate-plans`, `GET/POST/DELETE /ops/api-keys`, `GET/POST/PUT/DELETE /ops/dns`, `GET/POST/DELETE /ops/dhcp`, `GET/POST/PUT/DELETE /ops/shaping`, `GET/POST /ops/tr069`, `POST /ops/tr069/:id/provision`, `GET/POST/DELETE /ops/email-ticket-rules`, `POST /ops/email-ticket-rules/ingest`, `GET/POST/DELETE /ops/chatbot/intents`, `POST /ops/chatbot/reply` |

Collection endpoints support `page`, `limit`, `search`, and resource-specific filters (`status`, `plan_id`, `priority`, `method`, etc.).

---

## Project Layout

```
isp-suite/
├── client/                 React + TypeScript + Vite frontend
│   └── src/
│       ├── api.ts          fetch wrapper, token handling, formatting helpers
│       ├── types.ts        shared API types
│       ├── components/     Layout, modal/drawer/table UI primitives
│       └── pages/          Login, Dashboard, Subscribers, SubscriberDetail, Plans,
│                           Billing (invoices/payments/aging), Network (NAS/sessions/RADIUS),
│                           Tickets, Reports, Settings, Portal, Inventory, Events,
│                           Notifications, Vouchers, Quotas, IPAM, Announcements,
│                           MikroTik, OLT, NetworkMonitor, EnterpriseBilling, Security,
│                           Anomaly, SLA, Ops, AI, KnowledgeBase, warehouse/* (12 inventory pages)
├── server/
│   ├── index.js            app factory, static dist serving, startup/shutdown
│   ├── db.js               SQLite schema, settings, audit, scrypt hashing
│   ├── auth.js             staff + portal JWT signing/verification, RBAC middleware
│   ├── seed.js             demo dataset generator
│   ├── lib/http.js         validation, pagination, CSV, async error wrapper
│   ├── lib/pdf.js          dependency-free PDF report generator
│   ├── lib/xlsx.js         dependency-free XLSX (OOXML) report generator
│   ├── migrations.js       idempotent versioned schema migrations (v1–v15)
│   ├── services/           billing.js, radius.js, notifications.js, dunning.js,
│   │                       quotas.js, ipam.js, routeros.js, mikrotik.js, olt.js,
│   │                       olt/adapters.js, snmp.js, monitoring.js, finance.js,
│   │                       crypto.js, security.js, tenancy.js, communications.js,
│   │                       payments/gateways.js, anomaly.js, sla.js, warehouse.js,
│   │                       ai/{providers,tools,agents,forecast,index}.js
│   └── routes/             auth, dashboard, subscribers, plans, billing, network,
│                           tickets, reports, settings, portal, inventory, events,
│                           dunning, vouchers, quotas, ipam, announcements,
│                           mikrotik, olt, monitoring, finance, payments-gateway,
│                           communications, saas, security, anomaly, mobile, sla,
│                           ai, kb, search, warehouse, warehouse-stock,
│                           warehouse-transfers, warehouse-procurement
├── scripts/                dev.mjs, seed.js, radius-test.js
├── tests/                  api, features, features3, enterprise, phase14, phase14_5,
│                           tenant_isolation, production, ai, kb
├── docs/                   DEPLOYMENT, OPERATIONS_RUNBOOK, MASTER_IMPLEMENTATION_ROADMAP,
│                           AUTONOMOUS_COMPLETION_AUDIT, FEATURE_COMPLETION_MATRIX,
│                           PRODUCTION_READINESS_REPORT, ENTERPRISE_ROADMAP,
│                           SECURITY_AUDIT_REPORT, INVENTORY_MANAGEMENT
├── Dockerfile              multi-stage non-root image
├── docker-compose.yml      hardened compose with persistent volume
├── .github/workflows/      CI (typecheck, build, tests, migration smoke)
├── .env.example            enterprise + AI environment variable reference
└── dist/                   compiled frontend (served by Express)
```

---

## Notes

- SQLite uses WAL mode and foreign keys; a single Node process owns the database file.
- For production deployments set `ISP_TOKEN_SECRET` to a strong random value, place the server behind TLS, and restrict UDP ports 1812/1813/3799 and the NAS shared secrets to trusted networks.
- RADIUS configuration files exported from this app are compatible with FreeRADIUS 3.x clients/authorization sections; NAS equipment should be configured with the shared secret stored in **NAS Devices**.
- Enterprise adapters (MikroTik RouterOS, OLT Telnet/SNMP, TR-069 ACS, JazzCash/Easypaisa, WhatsApp/SMS/SMTP, AI provider) require external credentials/accounts. Validate against vendor sandboxes before production use. No secrets are stored in source code — all are read from environment variables. TR-069 provisioning stores a profile and status only; it does not push configuration to an ACS.
- Seed data note: demo RADIUS sessions are clamped into the current billing month so FUP/quota views and the FUP integration test remain deterministic on the first days of a month (this fixed the previously date-sensitive `tests/features3.test.js` test).
- See `docs/AUTONOMOUS_COMPLETION_AUDIT.md` for latest verification results, `docs/PRODUCTION_READINESS_REPORT.md` for readiness status, `docs/MASTER_IMPLEMENTATION_ROADMAP.md` for phase status, and `docs/DEPLOYMENT.md` / `docs/OPERATIONS_RUNBOOK.md` for production operations.
- Database migrations are idempotent and backward-compatible (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`). Existing production data is preserved on upgrade — no demo reseed occurs automatically.
