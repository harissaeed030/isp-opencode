# Security — ISP Suite

## Security Rating

**GOOD** — production-ready with noted remediation items addressed.

## Authentication

| Control | Implementation |
|---|---|
| Password hashing | scrypt, 64-byte derived key, random 16-byte salt per password |
| JWT signing | HMAC-SHA256, `ISP_TOKEN_SECRET` from env or DB setting |
| JWT TTL | 7 days (configurable via `security_session_hours`, default 168h) |
| Token scopes | `staff` (API), `portal` (customer portal), `2fa` (5-min challenge) |
| 2FA (TOTP) | RFC 6238, SHA-1, 6-digit, 30s step, ±1 step window, backup codes |
| Login rate limit | 20 attempts per 5 min per IP |
| Account lockout | Configurable max failures (default 5), lockout minutes (default 15) |
| Session management | `user_sessions` table with JTI, IP, user-agent, expiry, revocation |
| Session revocation | Logout revokes current session; revoke-all on password change |
| Password reset | SHA-256 hashed single-use tokens, 30-minute TTL |
| Password strength | Min 8 chars + uppercase + lowercase + digit + special |
| Password history | Prevents reuse of last 5 passwords (`security_password_history=5`) |

## Authorization & RBAC

| Control | Implementation |
|---|---|
| Roles | `admin`, `billing`, `support`, `technician`, `super_admin` |
| Permissions | Granular permissions table with wildcard (`*`) and prefix matching (`subscribers.*`) |
| Middleware | `requirePermission()`, `requireRoles()`, `adminOnly` on all mutating routes |
| Tenant isolation | `tenantMiddleware` sets `req.tenantId`; all queries filtered by `tenant_id` |
| Super admin tenant switch | `x-tenant-id` header |
| IP allowlist | Per-user and per-tenant CIDR allowlists |
| Subscription gating | Expired tenants return 403; subscriber count caps enforced |
| Super admin protection | Cannot be created/escalated by tenant admins; protected in settings update/delete |

## Encryption & Secrets

| Control | Implementation |
|---|---|
| Secret encryption | AES-256-GCM, random 12-byte IV, auth tag |
| Backup encryption | Optional AES-256-GCM with SHA-256 checksum |
| Secret redaction | Staff credential hashes redacted from tenant backup exports |
| NAS secrets | `radius_secret` redacted from JSON; `radius_secret_configured` boolean |
| Subscriber credentials | `pppoe_password` redacted from list/detail; `pppoe_password_set` boolean |
| Payment secrets | From `process.env` only; never logged or returned by APIs |
| JWT secret | From `ISP_TOKEN_SECRET` env or DB setting; never hardcoded |
| Logger redaction | Recursive redaction of `password`, `token`, `secret`, `authorization`, API keys |

## Network & Transport

| Control | Implementation |
|---|---|
| Security headers | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` |
| CSP | `default-src 'self'`, `frame-ancestors 'none'` |
| API rate limit | 1200 requests per minute per IP |
| Auth rate limit | 20 attempts per 5 min per IP |
| RADIUS | UDP RFC 2865/2864/3576, PAP/CHAP, NAS secret validation, request authenticator |
| RADIUS CoA | RFC 3576 Disconnect-Request on UDP 3799 |
| RouterOS API | TCP 8728 / TLS 8729, MD5-challenge login, `rejectUnauthorized: true` |
| CORS | Not configured (single-origin deployment assumed) |

## Payment Security

| Control | Implementation |
|---|---|
| JazzCash signature | HMAC-SHA256 over sorted fields + salt, timing-safe comparison |
| Easypaisa signature | HMAC-SHA256 or RSA-SHA256 |
| Idempotency | Unique `idempotency_key` per transaction, unique DB index |
| Duplicate settlement | `verified` transactions return `duplicate: true` without re-settling |
| Amount/currency check | Webhook amount/currency must match existing transaction |
| Manual/bank gating | `bank_transfer`/`manual` reject auto-settlement; staff verification required |
| Webhook replay protection | 5-minute timestamp freshness check |
| Portal payments | Pending claims only; staff/gateway verification settles |

## Data Protection

| Control | Implementation |
|---|---|
| SQLite WAL mode | `PRAGMA journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000` |
| Backup/restore | JSON export with SHA-256 checksum; optional AES-256-GCM encryption |
| Demo reset guard | Requires `ISP_ALLOW_DEMO_RESET=1` + `"RESET DEMO DATA"` confirmation |
| Migrations | Versioned, idempotent, transactional; no `DROP TABLE`, no data deletion |
| Parameterized queries | All queries via `node:sqlite` prepared statements |

## Audit & Monitoring

| Control | Implementation |
|---|---|
| Audit log | `audit_logs` table on all state-changing actions (user, action, entity, details, IP) |
| Security events | Dedicated `security_events` table (auth failures, lockouts, 2FA, IP restrictions) |
| Rate limit events | Auth rate limit triggers `security.rate_limit` event |
| Backup audit | Export/restore audited with table counts |
| Request IDs | `X-Request-Id` echoed/generated on every request |

## Critical Fixes Applied

| ID | Finding | Severity | Fix |
|---|---|---|---|
| H1 | Webhook `tenant_id` hardcoded to `1` | High | Reads `sub.tenant_id` from subscriber lookup |
| H2 | Monitor loop without tenant filter | High | Per-tenant monitoring cycle |
| L4 | Easypaisa checkout URL contained space | Low | Removed space from default URL |
| — | Reset token enumeration + backdoor | High | Removed `delivery` field and `ISP_ALLOW_RESET_TOKEN_RESPONSE`; atomic token consumption |
| — | Backup restore role escalation | High | Rejects `super_admin` rows; validates checksum; preserves credentials |
| — | Portal self-settlement | High | Portal payments create pending claims only |
| — | NAS/PPPoE credential exposure | High | Redacted from JSON responses |
| — | Policy validation | Medium | Boolean/int validation; unprefixed keys returned |

## Remaining Recommendations (Not Blocking)

1. Add password complexity and history requirements — **DONE** (v16 migration)
2. Add SSH transport for OLT adapters — **DONE** (sshpass + system ssh)
3. Add SNMP v3 support — **DONE** (system snmpget binary)
4. Add Content-Security-Policy header — **DONE**
5. Add webhook replay protection — **DONE** (5-minute timestamp)
6. Add frontend tests — **PENDING** (no React test framework configured)
7. Add `ISP_TOKEN_SECRET` key rotation procedure — **PENDING** (documented rotation impact only)

## Key Rotation

Rotating `ISP_TOKEN_SECRET`:
- Invalidates existing staff sessions (users must sign in again)
- Previously encrypted backups can no longer be decrypted with the new secret
- API key hashes (SHA-256 of raw key) are not affected — raw keys are never stored
- Rotate deliberately; coordinate with backup re-encryption if needed
