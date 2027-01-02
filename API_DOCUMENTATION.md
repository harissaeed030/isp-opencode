# API Documentation — ISP Suite

Base URL: `http://localhost:3000/api` (or your configured `PORT`/`HOST`).

All staff API endpoints require a Bearer JWT (`Authorization: Bearer <token>`). The external
`/api/v1` API uses API-key authentication (`X-API-Key: isk_...` or `Authorization: Bearer isk_...`).

Errors return JSON: `{ "error": "<message>" }` with appropriate HTTP status codes.

---

## Authentication — `POST /api/auth/login`

Body: `{ username, password }`
Response: `{ token, user: { id, username, full_name, email, role, tenant_id } }`

## Change Password — `POST /api/auth/change-password` (authRequired)

Body: `{ current_password, new_password }`
Enforces password strength and history. Revokes all sessions on success.

## Password Reset (Public)

- `POST /api/security/password-reset/request` (rate-limited) — Body: `{ username }`
  Returns `{ ok: true, message: 'If the account exists, a reset link has been issued.' }`
  (No account enumeration; no token in response.)
- `POST /api/security/password-reset/confirm` (rate-limited) — Body: `{ reset_token, new_password }`
  Atomic single-use token consumption.

---

## Subscribers — `/api/subscribers` (authRequired, tenant-scoped)

| Method | Path | Description |
|---|---|---|
| GET | `/api/subscribers` | List subscribers (query: `status`, `plan_id`, `search`, `page`, `limit`) |
| POST | `/api/subscribers` | Create subscriber |
| GET | `/api/subscribers/:id` | Subscriber detail (PPPoE password redacted; `pppoe_password_set` boolean) |
| PUT | `/api/subscribers/:id` | Update subscriber |
| DELETE | `/api/subscribers/:id` | Delete subscriber |
| POST | `/api/subscribers/:id/credentials` | Regenerate PPPoE password (admin/technician/billing only) |

---

## Plans — `/api/plans` (authRequired, tenant-scoped)

| Method | Path | Description |
|---|---|---|
| GET | `/api/plans` | List plans |
| POST | `/api/plans` | Create plan |
| GET | `/api/plans/:id` | Plan detail |
| PUT | `/api/plans/:id` | Update plan |
| DELETE | `/api/plans/:id` | Delete plan |

---

## Billing — `/api/invoices` (authRequired, tenant-scoped)

| Method | Path | Description |
|---|---|---|
| GET | `/api/invoices` | List invoices |
| POST | `/api/invoices` | Create invoice |
| GET | `/api/invoices/:id` | Invoice detail + items |
| PUT | `/api/invoices/:id` | Update invoice |
| DELETE | `/api/invoices/:id` | Void invoice |
| GET | `/api/invoices/export.csv` | CSV export |

Payment recording is handled via gateway transactions and reconciliation, not direct payment
creation through the portal.

---

## Tickets — `/api/tickets` (authRequired, tenant-scoped)

| Method | Path | Description |
|---|---|---|
| GET | `/api/tickets` | List tickets |
| POST | `/api/tickets` | Create ticket |
| GET | `/api/tickets/:id` | Ticket detail + comments |
| PUT | `/api/tickets/:id` | Update ticket |
| DELETE | `/api/tickets/:id` | Delete ticket |
| POST | `/api/tickets/:id/comments` | Add comment |

---

## Network — `/api/network` (authRequired, tenant-scoped)

### NAS Devices

| Method | Path | Roles | Description |
|---|---|---|---|
| GET | `/api/network/nas` | all | List NAS (radius_secret redacted; `radius_secret_configured` boolean) |
| POST | `/api/network/nas` | admin, super_admin | Create NAS |
| GET | `/api/network/nas/:id/config` | admin, super_admin | FreeRADIUS clients.conf snippet (includes secret) |
| PUT | `/api/network/nas/:id` | admin, super_admin | Update NAS |
| DELETE | `/api/network/nas/:id` | admin, super_admin | Delete NAS |

### Sessions & Events

| Method | Path | Description |
|---|---|---|
| GET | `/api/network/sessions` | List RADIUS sessions |
| GET | `/api/network/radius/events` | RADIUS event feed (tenant-scoped; super_admin global) |
| POST | `/api/network/events` | Create network event |
| PUT | `/api/network/events/:id` | Update network event |
| DELETE | `/api/network/events/:id` | Delete network event |

### Public Status (No Auth)

| Method | Path | Description |
|---|---|---|
| GET | `/api/public/status` | Public status page (org branding, events; no `creator_name`, no secrets) |

---

## Portal — `/api/portal` (portal token)

| Method | Path | Description |
|---|---|---|
| POST | `/api/portal/login` | Customer login (account_no + PPPoE password) |
| GET | `/api/portal/me` | Subscriber profile + stats |
| GET | `/api/portal/invoices` | Subscriber invoices |
| GET | `/api/portal/invoices/:id` | Invoice detail (public org info only) |
| GET | `/api/portal/payments` | Payment claims history |
| POST | `/api/portal/payments` | Submit payment claim (pending; staff verifies) |
| GET | `/api/portal/sessions` | RADIUS sessions |
| GET | `/api/portal/tickets` | Subscriber tickets |
| POST | `/api/portal/tickets` | Create ticket |
| GET | `/api/portal/notices` | Notifications |
| GET | `/api/portal/kb` | Knowledge base articles |
| GET | `/api/portal/kb/:id` | KB article (view counter) |
| POST | `/api/portal/kb/:id/feedback` | Article feedback |

Portal submissions create **pending claims only** — no synchronous settlement. Staff or signed
gateway webhooks verify and settle.

---

## Gateway / Payments — `/api/gateways` (authRequired, billing roles)

| Method | Path | Description |
|---|---|---|
| GET | `/api/gateways` | Providers, transactions, reconciliations, mandates |
| POST | `/api/gateways/checkout` | Create checkout (idempotency_key supported) |
| POST | `/api/gateways/verify/:id` | Staff verifies a pending transaction |
| POST | `/api/gateways/bank/reconcile` | Manual bank reconciliation |
| POST | `/api/gateways/mandates` | Create recurring mandate |
| DELETE | `/api/gateways/mandates/:id` | Revoke mandate |

### Webhooks (Public, Signature-Verified)

| Path | Description |
|---|---|
| `POST /api/gateways/webhook/:provider` | JazzCash/Easypaisa/bank transfer webhook |

Requires a fresh timestamp (within 5 minutes), validates subscriber/invoice ownership, caps
settlement to invoice balance, and rejects duplicate/replay requests.

---

## External API — `/api/v1` (API Key Auth)

Auth: `X-API-Key: isk_...` or `Authorization: Bearer isk_...`
Rate plans: burst (per-second), per-minute, monthly quota (HTTP 429 when exhausted).
All requests logged to `api_request_log`. All queries tenant-scoped.

| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/` | Endpoint index |
| GET | `/api/v1/me` | API key + tenant info + rate plan + usage |
| GET | `/api/v1/usage` | Daily usage for the API key |
| GET | `/api/v1/summary` | Tenant summary (subscribers, invoices, tickets) |
| GET | `/api/v1/plans` | List plans (filter: `active`, `search`) |
| GET | `/api/v1/subscribers` | List subscribers (no PPPoE password) |
| GET | `/api/v1/subscribers/:id` | Subscriber detail |
| GET | `/api/v1/invoices` | List invoices |
| GET | `/api/v1/invoices/:id` | Invoice detail + items |
| GET | `/api/v1/tickets` | List tickets |
| GET | `/api/v1/tickets/:id` | Ticket detail + comments |

---

## Ops & Integrations — `/api/ops` (authRequired)

| Path | Roles | Description |
|---|---|---|
| GET/POST/PUT/DELETE `/api/ops/rate-plans` | admin / adminOnly | External API rate plans |
| GET/POST/DELETE `/api/ops/api-keys` | admin / adminOnly | External API keys |
| GET `/api/ops/api-analytics` | admin/billing/support | External API usage analytics |
| GET `/api/ops/api-keys/:id/usage` | admin/billing/support | Per-key usage (last 50 requests) |
| GET/POST/PUT/DELETE `/api/ops/dns` | admin/technician | DNS records |
| GET/POST/DELETE `/api/ops/dhcp` | admin/technician | DHCP leases |
| GET/POST/PUT/DELETE `/api/ops/shaping` | admin/technician | Bandwidth shaping rules |
| GET/POST/DELETE `/api/ops/tr069` | admin/technician | TR-069 device records |
| POST `/api/ops/tr069/:id/provision` | admin/technician | Save provisioning profile |
| GET/POST/DELETE `/api/ops/email-ticket-rules` | admin / adminOnly | Email-to-ticket rules |
| POST `/api/ops/email-ticket-rules/ingest` | adminOnly | Simulated email ingest → ticket |
| GET/POST/DELETE `/api/ops/chatbot/intents` | admin / adminOnly | WhatsApp chatbot intents |
| POST `/api/ops/chatbot/reply` | all | Test chatbot reply |

---

## Settings — `/api/settings` (authRequired)

| Method | Path | Roles | Description |
|---|---|---|---|
| GET | `/api/settings` | all | Public settings (secrets redacted) |
| PUT | `/api/settings` | adminOnly | Update settings (value validation; secrets super_admin only) |
| GET | `/api/settings/users` | adminOnly | Tenant staff users |
| POST | `/api/settings/users` | adminOnly | Create staff user (password strength enforced) |
| PUT | `/api/settings/users/:id` | adminOnly | Update staff user |
| DELETE | `/api/settings/users/:id` | adminOnly | Delete staff user (super_admin protected) |
| GET | `/api/settings/audit` | adminOnly | Audit log |
| GET | `/api/settings/backup` | adminOnly | Backup export (redacts staff credentials for tenants) |
| POST | `/api/settings/backup/restore` | adminOnly | Backup restore (checksum-validated, scoped) |
| GET | `/api/security/overview` | adminOnly | Security overview (policy + stats) |
| PUT | `/api/security/policy` | adminOnly | Security policy (booleans + ints validated) |
| GET | `/api/security/sessions` | all | Active sessions |
| GET | `/api/security/login-history` | adminOnly | Login history |
| GET | `/api/security/events` | adminOnly | Security events |
| GET | `/api/security/permissions` | all | RBAC matrix |

---

## AI — `/api/ai` (authRequired)

| Method | Path | Roles | Description |
|---|---|---|---|
| GET | `/api/ai/health` | all | Provider health + usage + budget |
| GET | `/api/ai/agents` | all | List agents |
| POST | `/api/ai/agents/:id/run` | `ai.use` permission | Run an agent |
| GET | `/api/ai/runs` | all | Run history |
| GET | `/api/ai/runs/:id` | all | Run detail |
| GET | `/api/ai/tool-logs` | admin, super_admin | Tool call logs |
| GET | `/api/ai/insights` | all | Insights |
| POST | `/api/ai/insights/refresh` | admin/billing/super_admin | Refresh insights |
| GET | `/api/ai/forecast/revenue` | all | Revenue forecast |
| GET | `/api/ai/forecast/bandwidth` | all | Bandwidth forecast |
| GET | `/api/ai/forecast/inventory` | all | Inventory forecast |
| GET | `/api/ai/churn` | all | Churn risk |
| GET | `/api/ai/budget` | all | AI usage + budget remaining |

---

## Knowledge Base — `/api/kb` (authRequired)

| Method | Path | Roles | Description |
|---|---|---|---|
| GET | `/api/kb/categories` | all | List categories |
| POST | `/api/kb/categories` | `kb.write` | Create category |
| PUT/DELETE | `/api/kb/categories/:id` | `kb.write` | Update/delete category |
| GET | `/api/kb/articles` | all | List articles (filter: `status`, `category`, `search`) |
| POST | `/api/kb/articles` | `kb.write` | Create article |
| GET | `/api/kb/articles/:id` | all | Article detail |
| PUT/DELETE | `/api/kb/articles/:id` | `kb.write` | Update/delete article |
| POST | `/api/kb/articles/:id/feedback` | all | Helpful/not helpful |

---

## Multi-Warehouse — `/api/warehouse` (authRequired)

| Path | Roles | Description |
|---|---|---|
| GET/POST/PUT/DELETE `/api/warehouse/warehouses` | read/manage | Warehouses |
| GET `/api/warehouse/warehouses/:id/users` | read | Warehouse staff |
| POST/DELETE `/api/warehouse/warehouses/:id/users` | manage | Assign/remove staff |
| `/api/warehouse/stock`, `/api/warehouse/transfers`, `/api/warehouse/procurement` | read/write | Stock movements, transfers, procurement |

---

## Rate Limiting

| Endpoint | Limit | Window |
|---|---|---|
| General API | 1200 req/min | per IP |
| Auth login | 20 attempts | 5 min per IP |
| Password reset | 20 attempts | 5 min per IP |
| External API key | burst + per-minute + monthly quota | per key/rate plan |

---

## Health Checks

| Path | Description |
|---|---|
| `GET /api/health/live` | Process is alive |
| `GET /api/health/ready` | Dependencies (DB, migrations, storage) ready |

---

## SDK / Client

The frontend uses a lightweight fetch wrapper in `client/src/api.ts` that injects the auth
token from localStorage and parses JSON responses. No external SDK required.
