# Architecture — ISP Suite

## Overview

ISP Suite is a full-stack Internet Service Provider management platform. It is a monolithic
Node.js application serving both a REST/GraphQL-adjacent JSON API and a React single-page
application. All data is stored in a single SQLite database with `node:sqlite` (no external
database server).

## Tech Stack

| Layer | Technology | Version |
|---|---|---|
| Runtime | Node.js | 24 (min 22.5) |
| API Framework | Express | 5.x |
| Frontend | React | 19.x |
| Build Tool | Vite | 6.x |
| TypeScript | — | 5.x |
| Database | SQLite (`node:sqlite`) | built-in |
| Charts | Recharts | 2.x |
| Icons | lucide-react | 0.x |
| Package Manager | pnpm (corepack) | — |

## Directory Layout

```
isp-suite/
├── server/                 # Backend (Node.js + Express)
│   ├── index.js            # App entry: middleware, routes, health checks
│   ├── auth.js             # JWT auth, role middleware, portal token
│   ├── db.js               # SQLite connection, migrations runner, helpers
│   ├── migrations.js       # Versioned idempotent schema migrations (v1–v17)
│   ├── seed.js             # Demo data seeding
│   ├── lib/
│   │   ├── http.js         # Request validation helpers (strVal, intVal, etc.)
│   │   ├── logger.js       # Structured JSON logger with secret redaction
│   │   └── pdf.js          # PDF invoice generation
│   ├── routes/             # Express routers (35+ modules)
│   │   ├── auth.js, subscribers.js, plans.js, billing.js, tickets.js
│   │   ├── network.js, events.js, settings.js, security.js, portal.js
│   │   ├── saas.js, warehouse.js, ai.js, kb.js, search.js, sla.js
│   │   ├── anomaly.js, dunning.js, quotas.js, ipam.js, inventory.js
│   │   ├── finance.js, reports.js, vouchers.js, communications.js
│   │   ├── mikrotik.js, olt.js, monitoring.js, ops.js
│   │   ├── payments-gateway.js, public-api.js, mobile.js
│   │   └── warehouse-stock.js, warehouse-transfers.js, warehouse-procurement.js
│   ├── services/           # Business logic
│   │   ├── security.js     # Rate limiting, password history, sessions, reset tokens
│   │   ├── tenancy.js      # Tenant scoping, org info, public branding helper
│   │   ├── ai/             # AI agents, tools, forecasts, budgets, usage
│   │   ├── payments/gateways.js  # JazzCash/Easypaisa/bank webhooks, checkout, reconcile
│   │   ├── api-platform.js       # External /api/v1 API-key auth + rate plans
│   │   ├── radius.js       # Built-in RADIUS UDP server (Auth/Acct/CoA)
│   │   ├── billing.js      # Invoices, payments, reconciliation, aging
│   │   ├── communications.js     # SMTP/WhatsApp/SMS dispatch
│   │   ├── monitoring.js   # Host probing, uptime, TLS verification
│   │   ├── mikrotik.js     # RouterOS API integration
│   │   ├── olt.js          # OLT adapters (Huawei, ZTE, VSOL)
│   │   ├── snmp.js         # SNMP v2c/v3
│   │   ├── routeros.js     # RouterOS low-level client
│   │   └── warehouse.js    # Multi-warehouse stock ledger
│   └── scripts/            # dev.mjs, radius-test.js, seed.js
├── client/                 # Frontend (React + Vite)
│   ├── src/
│   │   ├── App.tsx         # Route registry + lazy-loaded pages
│   │   ├── api.ts          # Fetch client with auth token injection
│   │   ├── types.ts        # TypeScript type definitions
│   │   ├── components/ui/  # Shared UI primitives (Badge, Field, Modal, Toast, etc.)
│   │   ├── pages/          # Route pages (30+)
│   │   └── pages/warehouse/# Warehouse pages (12)
│   ├── index.html
│   ├── tsconfig.json
│   └── vite.config.ts
├── tests/                  # Integration tests (node:test)
│   ├── *.test.js           # 12 test files, 92 tests
├── docs/                   # Documentation
├── dist/                   # Built frontend (gitignored)
├── data/                   # SQLite DB at runtime (gitignored)
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── package.json
└── README.md
```

## Data Model (SQLite)

Core tables (migrations v1–v17):

| Table | Purpose |
|---|---|
| `tenants` | Multi-tenant organizations (branches, branding, subscription) |
| `users` | Staff accounts (RBAC, tenant-scoped) |
| `subscribers` | Customer accounts (PPPoE, plan, balance, status) |
| `plans` | Service plans (bandwidth, data cap, price, VLAN) |
| `invoices` / `invoice_items` | Billing line items and totals |
| `payments` | Recorded payments (linked to invoices) |
| `gateway_transactions` | External gateway transactions (pending → verified) |
| `reconciliation_entries` | Links gateway transactions to payments |
| `recurring_mandates` | Recurring payment mandates |
| `tickets` / `ticket_comments` | Support tickets |
| `radius_sessions` | Active RADIUS accounting sessions |
| `nas_devices` | NAS/router devices (RADIUS secrets never returned in JSON) |
| `ip_pools` / `ip_allocations` | IPAM |
| `vlans` | VLAN management |
| `vouchers` | Hotspot vouchers |
| `network_events` | Maintenance/outage announcements |
| `audit_logs` | Immutable audit trail |
| `security_events` | Security-relevant events (lockouts, 2FA, rate limits) |
| `login_history` | Login attempts and outcomes |
| `user_sessions` | JWT session tracking |
| `password_reset_tokens` | Single-use password reset tokens |
| `password_history` | Password reuse prevention (v16) |
| `api_keys` / `api_rate_plans` | External API key management (v17) |
| `api_request_log` | External API request analytics (v17) |
| `ai_usage_daily` / `ai_runs` / `ai_tool_log` | AI usage and audit |
| `kb_categories` / `kb_articles` | Knowledge base |
| `warehouses` / `inventory_stock` / `warehouse_users` | Multi-warehouse inventory |
| `stock_movements` / `serial_numbers` | Stock ledger and serial registry |
| `purchase_orders` / `suppliers` | Procurement |
| `equipment_assignments` | CPE assignment to subscribers |
| `dns_records` / `dhcp_leases` / `shaping_rules` | Network ops |
| `tr069_devices` | TR-069 device records (profile-only, no ACS push) |
| `email_ticket_rules` / `chatbot_intents` | Ops integrations |

## Authentication & Authorization

- **Staff**: JWT (HMAC-SHA256) with `scope: 'staff'`, 7-day TTL (configurable via
  `security_session_hours`). Roles: `admin`, `billing`, `support`, `technician`, `super_admin`.
- **Portal**: Scoped JWT (`scope: 'portal'`) for subscribers; cannot call staff APIs.
- **2FA**: TOTP (RFC 6238) for admin/super_admin; enforced via `security_require_2fa_admin`.
- **Tenant isolation**: Every tenant-scoped query filters by `tenant_id`. Super admins select a
  tenant via `x-tenant-id` header.
- **IP allowlist**: Per-user and per-tenant CIDR allowlists enforced in middleware.

## Security Controls

- Parameterized queries everywhere (no SQL injection)
- Secrets encrypted at rest (AES-256-GCM), derived from `ISP_TOKEN_SECRET`
- HMAC-verified payment webhooks (JazzCash, Easypaisa)
- Idempotent payment transactions (unique `idempotency_key`)
- Password history enforcement (v16 migration, `security_password_history=5`)
- Atomic, single-use password reset tokens
- Backup exports redact staff credential hashes for tenant admins
- Structured logger redacts secrets recursively
- NAS `radius_secret` and subscriber `pppoe_password` redacted from JSON responses
- Content-Security-Policy header
- Rate limiting: 1200 req/min general, 20 auth attempts/5min per IP

## External Integrations (Code-Complete, Needs Live Credentials)

| Integration | Protocol | Status |
|---|---|---|
| MikroTik RouterOS | API (TCP 8728) / API-SSL (8729) | Code-complete, needs device |
| Huawei OLT | Telnet/SSH + SNMP | Code-complete, needs device |
| ZTE OLT | Telnet/SSH + SNMP | Code-complete, needs device |
| VSOL OLT | Telnet/SSH + SNMP | Code-complete, needs device |
| JazzCash | HTTPS webhook + HMAC | Code-complete, needs merchant |
| Easypaisa | HTTPS webhook + HMAC/RSA | Code-complete, needs merchant |
| WhatsApp | Graph API | Code-complete, needs token |
| SMS | Generic HTTP gateway | Code-complete, needs gateway |
| SMTP | SMTP (STARTTLS/465) | Code-complete, needs server |
| SNMP | v2c/v3 | Code-complete, needs targets |
| TR-069 ACS | Profile storage only (no push) | Code-complete |

## AI Subsystem

- Provider abstraction: `local` (deterministic, zero network) or `openai` (any
  OpenAI-compatible `/chat/completions` endpoint)
- Safe tools: read-only, tenant-scoped SQL helpers only (no write/DDL/shell)
- Budgets: per-tenant daily request/token limits (HTTP 429 when exhausted)
- Eight agents: network_ops, billing, support, inventory, security, finance,
  reporting, system_admin
- Audit: every run in `ai_runs`, every tool call in `ai_tool_log`

## Limitations

- Single-process in-memory rate limiters and RADIUS event feed (not shared across instances)
- Global `settings` table shared across tenants (tenant-scoped settings not yet supported)
- Global unique indexes on `plans.code`, `subscribers.account_no`, `users.username`
- No headless browser / visual QA available in this environment
- External integrations require real credentials/hardware for live verification
