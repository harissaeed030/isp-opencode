# CYBER SHR 1K — ISP-OPENCODE Enterprise Upgrade Roadmap

Branch: `enterprise-upgrade` (based on `main` @ `154785e`). No merge or deployment without separate approval.

## Phase 1 — Repository Analysis (complete)

### Stack
- Backend: Node.js 24 (`node:sqlite`), Express 5, UDP RADIUS server (RFC 2865 / 2864 / 3576), JWT HS256 auth, scrypt password hashes.
- Frontend: React 19 + TypeScript + Vite 6 + Recharts + lucide-react, hash routing, dark/light theme.
- Database: single SQLite WAL file (`data/isp.db`), schema currently declared inline in `server/db.js`, seeded by `server/seed.js` only when `users` table is empty.
- Tests: `node --test tests/*.test.js` (18 integration tests), plus `scripts/radius-test.js`.

### Existing feature inventory (preserve)
1. Subscriber CRM, service plans, RADIUS session accounting, live RADIUS event feed.
2. Monthly billing, invoices/items, partial payments, credit balance, tax, aging, CSV exports.
3. NAS devices, FreeRADIUS config export, session simulator, disconnect/CoA.
4. Support tickets with threaded comments; inventory & CPE assignments.
5. Maintenance/network events + public status; automated dunning & in-app notifications.
6. Hotspot vouchers; usage quotas / FUP with RADIUS `Filter-Id` throttling; IPAM with `Framed-IP-Address` sync; segmented bulk announcements.
7. Customer self-service portal with strictly isolated `scope: 'portal'` JWT.
8. RBAC (`admin`, `billing`, `support`, `technician`), audit log, JSON backup/restore, demo seed.

### Gaps, bugs and duplication found
| Area | Finding | Action |
|---|---|---|
| Schema | Inline `SCHEMA` in `db.js`; no versioned migrations; backup `TABLES` manually duplicated in `routes/settings.js` | Add `server/migrations.js` (idempotent, versioned) and derive backup table list from SQLite catalog |
| Billing | `recomputeInvoice` recalculates tax from current global `tax_rate`, mutating historical invoices; no multi-currency, expenses, profit, or gateway reconciliation | Snapshot `tax_rate` per invoice; add currencies, expenses, reconciliation and financial reports |
| Auth/Security | No 2FA, session revocation, login history, IP restrictions, per-permission RBAC, auth rate limiting or security headers | Add TOTP 2FA, sessions/rate-limit/IP policy, granular permissions, audit & security checks |
| Demo seed | `/api/system/reset-demo` can overwrite existing data by admin request alone | Guard with explicit env opt-in + confirmation phrase; add production data protection |
| Portal payment | Demo payment path does not verify external gateway callbacks | Add signed, idempotent gateway adapters and gate unverified manual flows |
| Network automation | No MikroTik RouterOS API, OLT/ONU management, active probing, topology or incidents | Add protocol adapters, provisioning workflows, monitoring and topology |
| Communications | In-app notifications only | Add WhatsApp Business, SMS and SMTP adapters with delivery logs |
| SaaS | Single organization, no tenants, branches or subscription limits | Add backward-compatible default tenant + super admin tenant management |
| Reports | CSV only; no PDF/Excel or profit/staff/router reports | Add CSV, XLSX and PDF exporters plus enterprise reports |
| UI | Already has responsive sidebar + themes; no command search or grouped enterprise modules | Extend navigation, add advanced tables/search and new module pages |

### Strict safety rules applied
- All changes on `enterprise-upgrade`; `main` untouched until explicit approval.
- Backward-compatible `CREATE TABLE IF NOT EXISTS` / `PRAGMA table_info` column additions; existing `data/isp.db` and all customer records preserved (no demo reseed on upgrade).
- Credentials/secrets come from environment variables only; router/device secrets encrypted at rest with AES-256-GCM derived from `ISP_TOKEN_SECRET`; never logged or returned by APIs.
- Vendor/protocol differences are modeled explicitly via capability flags; unsupported operations return a clear `501/400` capability error instead of pretending to succeed.

## Phase 2 — MikroTik Automation
- Binary RouterOS API client (TCP 8728 / TLS 8729): word-length encoding, plain and MD5-challenge login, print/add/set/remove, error handling, timeouts.
- Multi-router registry, encrypted credentials, connection test, health (CPU/memory/uptime/version), PPPoE secret auto-provisioning, speed profile + simple queue bandwidth management, suspend/activate/disconnect, configuration backup, sync log.
- API + UI + mock-loopback RouterOS protocol tests.

## Phase 3 — OLT / ONU Management
- Capability-based adapters for Huawei, ZTE and VSOL (CLI/Telnet/SSH command profiles + SNMP v2c BER GET/GETNEXT for optical power where supported).
- OLT registry, ONU discovery/registration, Rx/Tx optical power polling with thresholds and alerts, provisioning/deactivation, subscriber-to-ONU mapping, fiber fault tracking.
- API + UI + mocked adapter/capability tests.

## Phase 4 — Advanced Network Monitoring
- Active TCP/HTTP probes with latency, packet loss, uptime and outage detection; incident lifecycle; topology links; historical samples and analytics.
- API + interactive topology/analytics UI + local target tests.

## Phase 5 — Enterprise Billing
- Multi-currency support and exchange rates, invoice tax snapshot, discounts, expenses, profit & loss, reconciliation workflows, recurring mandate records.
- API + Finance UI + tests.

## Phase 6 — Pakistan Payment Gateways
- JazzCash (HMAC-SHA256 field signing), Easypaisa (hash/RSA signature config), bank transfer reference matching, manual verification queue; signed callbacks, transaction verification, idempotency via unique gateway transaction key; secrets from env only.
- API + checkout/webhook flows + signature/replay/forgery tests.

## Phase 7 — Communication Automation
- WhatsApp Business Cloud API, generic HTTP SMS gateway, SMTP email, template engine, event-driven dispatch for payment reminders/expiry/suspend/reconnect/complaints, delivery logs with retry state.
- API + UI + mock transport tests.

## Phase 8 — Enterprise SaaS
- Tenants, branches, subscription plans, expiry and usage limits, tenant branding, super admin role and tenant switching; default tenant `1` maps all pre-existing records without data migration.
- API + Tenants UI + isolation tests.

## Phase 9 — Advanced Security
- TOTP 2FA (RFC 6238) + recovery codes, password reset flow, session management/revocation, login history, IP allowlists, granular permission matrix, auth rate limiting, secure/encrypted backup with SHA-256 checksum, security audit report script.
- API + Security UI + tests.

## Phase 10 — Advanced Customer Portal
- Usage history, bandwidth info, invoice print/download, service renewal request, profile update, WhatsApp support link, payment gateway checkout, mobile responsive polish (token isolation preserved).

## Phase 11 — Advanced Reports
- Daily/monthly revenue, profit & expenses, subscriber growth, bandwidth, router performance, collections, staff performance; CSV, real XLSX (SpreadsheetML/OOXML) and PDF export.

## Phase 12 — UI / UX
- Grouped enterprise sidebar, quick command search, advanced table controls, accessible labels, mobile navigation, dashboard analytics widgets.

## Phase 13 — Testing & Quality
- Backend integration tests for all modules, migration preservation test, payment security tests, mocked vendor/network tests, frontend helper + build checks, performance smoke script and security audit report.

## Phase 14 — Advanced Feature Additions (Implemented)

- **AI/ML Anomaly Detection**: Bandwidth usage spike detection, subscriber fraud pattern detection, auto-throttling recommendations, anomaly scoring per subscriber.
- **Auto-Provisioning (TR-069)**: Zero-touch ONU/ONT provisioning via TR-069 CWMP protocol, device inform handling, parameter provisioning, firmware management.
- **Mobile App API**: REST API endpoints for iOS/Android customer mobile app — auth, profile, usage, invoices, payments, tickets.
- **SLA Management**: Uptime guarantees per subscriber/plan, penalty calculation, SLA breach reporting, service credit auto-application.
- **Multi-warehouse Inventory**: Multiple stock locations, inter-branch transfers, stock reordering per warehouse.
- **Advanced DNS/DHCP**: Integrated DNS zone management, DHCP pool management, lease tracking, DNS record provisioning per subscriber.
- **Bandwidth Shaping**: Time-based quotas, burst scheduling profiles, fair queuing, off-peak/unlimited time windows.
- **Email Ticketing**: IMAP/POP3 email-to-ticket conversion, email parsing, automatic ticket creation from customer emails.
- **WhatsApp Chatbot**: Automated conversation flows, balance inquiry, bill payment, ticket status via WhatsApp.
- **API Rate Plans**: Developer API keys, usage-based API billing, rate limiting per API key, API analytics dashboard.

### Phase 14 Acceptance Criteria
- Each feature has backend API + frontend UI or API-only surface
- Backward compatible — all existing APIs unchanged
- Database migrations are additive and idempotent
- Tests added for each feature (mocked where external deps required)
- TypeScript clean, build clean, all 42+ tests pass

## Phase 14.5 — Enterprise Multi-Warehouse Inventory Management (Implemented)

Feature branch: `feature/phase-14.5-multi-warehouse-inventory` (based on `main` @ `4ec2cfd`).

- **Warehouses**: multiple per tenant, types, CRUD/deactivation, managers/staff (`warehouse_users`), default-warehouse invariant, per-warehouse valuation and access scoping.
- **Stock ledger**: per-warehouse `inventory_stock` buckets (on-hand, reserved, damaged, defective, in-transit) with weighted average cost; append-only `inventory_movements` written inside `BEGIN IMMEDIATE` transactions; negative stock and overselling prevented.
- **Serial registry**: tenant-wide unique serials, batches, warranty expiry, statuses and assignment history.
- **Transfers**: source/destination warehouses, approval, partial dispatch, partial receive with transit damage, cancellation and serial movement.
- **Procurement**: suppliers, purchase orders (draft → approved → partially_received/received/cancelled), GRNs with atomic stock/serial posting and rollback, supplier payments with PO balance enforcement, purchase returns.
- **Equipment assignments**: assign serialized CPE to subscribers, return with condition (`good`/`damaged`/`defective`/`lost`), replacement with linked history.
- **Alerts & reporting**: low/out-of-stock, overdue purchase-order and warranty alerts; notification via existing communications templates (`inventory_alert`); dashboard, valuation, movement summary, low-stock reports and CSV exports.
- **Compatibility**: `/api/inventory/*` preserved with existing response shapes and mirrored into the new ledger; migration v11 backfills default warehouses, stock rows and serials without touching production data.
- **Frontend**: 12 pages under the Warehouse navigation group (dashboard, warehouses, stock, catalog, transfers, suppliers, purchase orders, goods received, supplier payments, purchase returns, assignments, alerts/reports/serials).
- **Docs**: `docs/INVENTORY_MANAGEMENT.md` covers architecture, roles, API, migration and limitations.

### Phase 14.5 acceptance criteria
- Backend APIs, migration, RBAC/tenant/warehouse scoping and audit logging implemented.
- `tests/phase14_5.test.js` covers migration, CRUD/RBAC, tenant isolation/IDOR, stock/concurrency/negative stock/duplicates, transfers, procurement/GRN, assignments, alerts/reports/exports and legacy compatibility.
- `tsc --noEmit` and `pnpm build` clean.
- Existing tests remain green except the pre-existing date-sensitive FUP quota seed flake in `tests/features3.test.js` (reproduced on unmodified `main`).

## Known limitations (external dependencies)
- Live RouterOS/OLT hardware, JazzCash/Easypaisa merchant accounts, WhatsApp Business/SMTP credentials are not available in this environment; adapters are verified against real protocol encoders and mocked/network-loopback endpoints, and must be validated against vendor devices/merchant sandbox before production use.
- Outbound ICMP may be restricted in unprivileged containers; monitor probes use TCP/HTTP by default with optional ICMP where permitted.
