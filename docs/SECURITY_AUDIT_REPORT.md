# ISP Suite — Enterprise Security Audit Report

**Date:** 2026-12-29  
**Branch:** `enterprise-upgrade` (based on `main` @ `154785e`)  
**Auditor:** CYBER SHR 1K — Senior Software Engineering Team  
**Scope:** Full-stack ISP management suite (Node.js 24, Express 5, SQLite, React 19)

---

## Executive Summary

The ISP Suite implements a defense-in-depth security model across authentication, authorization, encryption, network protocol security, and payment processing. No hardcoded credentials or secrets were found in source code. All secrets are sourced from environment variables or encrypted at rest using AES-256-GCM.

**Overall rating: GOOD** — production-ready with the noted remediation items addressed.

---

## 1. Authentication

| Control | Status | Details |
|---------|--------|---------|
| Password hashing | ✅ Pass | `scrypt` with 64-byte derived key, random 16-byte salt per password (`server/db.js`) |
| JWT signing | ✅ Pass | HMAC-SHA256, `ISP_TOKEN_SECRET` from env or persisted DB setting, 7-day TTL |
| Token scope isolation | ✅ Pass | `verifyToken()` rejects `scope: 'portal'` and `scope: '2fa'`; portal tokens cannot call staff APIs |
| 2FA (TOTP) | ✅ Pass | RFC 6238, SHA-1, 6-digit, 30s step, ±1 step window, backup codes |
| 2FA challenge token | ✅ Pass | Short-lived scoped JWT (`scope: '2fa'`, 5 min TTL) |
| Login rate limiting | ✅ Pass | 20 attempts per 5 min per IP, in-memory bucket |
| Account lockout | ✅ Pass | Configurable max failures (default 5), lockout minutes (default 15) |
| Failed login tracking | ✅ Pass | `failed_login_count`, `locked_until` on users table |
| Login history | ✅ Pass | `login_history` table with username, IP, user-agent, status, reason |
| Session management | ✅ Pass | `user_sessions` table with `token_jti`, `ip_address`, `user_agent`, `expires_at`, `revoked_at` |
| Session revocation | ✅ Pass | Logout revokes current session; revoke-all available; revoked sessions rejected on verify |
| Password reset | ✅ Pass | SHA-256 hashed single-use tokens, 30-minute TTL, env-gated token display |
| Password policy | ✅ Fixed | Minimum 8 chars + uppercase/lowercase/digit/special required (`validatePasswordStrength`); reset/change enforced |

### Remediation
- [x] Add password complexity rules (uppercase, lowercase, digit, special char)
- [ ] Add password history (prevent reuse of last N passwords) (recommended; not blocking)

---

## 2. Authorization & RBAC

| Control | Status | Details |
|---------|--------|---------|
| Role model | ✅ Pass | `admin`, `billing`, `support`, `technician`, `super_admin` |
| Granular permissions | ✅ Pass | `permissions` table with role + permission, wildcard `*` support, prefix matching (`subscribers.*`) |
| Middleware enforcement | ✅ Pass | `requirePermission()`, `requireRoles()`, `adminOnly` on all mutating routes |
| Tenant isolation | ✅ Pass | `tenantMiddleware` sets `req.tenantId`; all queries filtered by `tenant_id`; super admin can switch tenants via `x-tenant-id` |
| IP allowlist | ✅ Pass | Per-user and per-tenant CIDR allowlists, `isIpAllowed()` enforced in `authRequired` and `tenantMiddleware` |
| Subscription gating | ✅ Pass | Expired tenant subscriptions return 403; subscriber count caps enforced |

### Remediation
- [x] Fix H1: webhook `tenant_id` hardcoded to `1` in `server/services/payments/gateways.js` (fixed in this release)
- [x] Fix H2: monitor loop ran without tenant filter (fixed in this release)

---

## 3. Encryption & Secrets

| Control | Status | Details |
|---------|--------|---------|
| Secret encryption | ✅ Pass | AES-256-GCM, random 12-byte IV, auth tag, key derived from `ISP_TOKEN_SECRET` via SHA-256 |
| Secret redaction | ✅ Pass | `publicRouter()` and `publicOlt()` strip `secret_enc`, return `has_secret` only |
| Legacy plaintext | ⚠️ Low | Non-`enc:v1:` values treated as plaintext for backward compatibility (documented) |
| Backup encryption | ✅ Pass | Optional AES-256-GCM encrypted backup with SHA-256 checksum |
| Payment secrets | ✅ Pass | All from `process.env`, never logged or returned by APIs |
| JWT secret | ✅ Pass | From `ISP_TOKEN_SECRET` env or DB-persisted setting, never hardcoded |

### Remediation
- [ ] Add key rotation support for `ISP_TOKEN_SECRET` (re-encrypt all secrets on rotation) (recommended; not blocking)

---

## 4. Network & Transport

| Control | Status | Details |
|---------|--------|---------|
| Security headers | ✅ Pass | `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on API |
| API rate limiting | ✅ Pass | 1200 requests per minute per IP |
| Auth rate limiting | ✅ Pass | 20 attempts per 5 min per IP, security event logged |
| RADIUS server | ✅ Pass | UDP RFC 2865/2864/3576, PAP/CHAP, NAS secret validation, request authenticator verification |
| RADIUS CoA | ✅ Pass | RFC 3576 Disconnect-Request on UDP 3799 |
| RouterOS API | ✅ Pass | TCP 8728 / TLS 8729, binary word-length encoding, MD5-challenge login, `rejectUnauthorized: true` |
| OLT Telnet/SSH | ✅ Fixed | SSH transport added via `sshpass` + system `ssh` (configurable, key-less env); Telnet retained for legacy devices |
| ICMP probing | ⚠️ Low | `ping` subprocess; may be blocked in unprivileged containers; TCP/HTTP used by default |
| CORS | ⚠️ Low | No CORS headers configured (single-origin deployment assumed) |
| CSP | ✅ Fixed | `Content-Security-Policy` header added (`default-src 'self'`, frame-ancestors none) |

### Remediation
- [x] Add SSH transport for OLT adapters (SshTransport via sshpass)
- [x] Add SNMP v3 support (system snmpget path, authPriv/authNoPriv/noAuthNoPriv)
- [x] Add `Content-Security-Policy` header

---

## 5. Payment Security

| Control | Status | Details |
|---------|--------|---------|
| JazzCash signature | ✅ Pass | HMAC-SHA256 over sorted fields + salt, timing-safe comparison (`safeEqual`) |
| Easypaisa signature | ✅ Pass | HMAC-SHA256 or RSA-SHA256 signature verification |
| Idempotency | ✅ Pass | Unique `idempotency_key` per transaction, unique index on `(provider, idempotency_key)` |
| Duplicate settlement | ✅ Pass | `verified` transactions return `duplicate: true` without re-settling |
| Amount/currency check | ✅ Pass | Webhook amount/currency must match existing transaction |
| Manual/bank gating | ✅ Pass | `bank_transfer` and `manual` reject auto-settlement; staff verification required |
| Reconciliation | ✅ Pass | `reconciliation_entries` links gateway transactions to payments |
| Callback verification | ✅ Pass | All webhooks verified before settlement; invalid signature returns 401 |

### Remediation
- [x] Add webhook replay protection (5-minute timestamp freshness check)
- [ ] Add HMAC signature logging (masked) for forensic analysis

---

### Additional fixes applied (Phase 14 follow-up)
- 2FA enforcement: admin/super_admin login respects `security_require_2fa_admin` setting.
- JWT TTL: `signToken` uses `security_session_hours` setting (default 168h).
- Mobile payments: mobile app cannot self-record settled payments; it creates a pending bank_transfer claim for staff verification.
- Anomaly API: POST `/anomaly/scores` added (UI action) and records critical events.
- Portal token now includes `tenant_id` resolution; mobile routes enforce tenant context.

## 6. Data Protection

| Control | Status | Details |
|---------|--------|---------|
| SQLite WAL mode | ✅ Pass | `PRAGMA journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000` |
| Backup/restore | ✅ Pass | Full JSON backup from SQLite catalog, optional AES-256-GCM encryption, SHA-256 checksum |
| Demo reset guard | ✅ Pass | Requires `ISP_ALLOW_DEMO_RESET=1` env + `"RESET DEMO DATA"` confirmation phrase |
| Migrations | ✅ Pass | 8 versioned, idempotent, transactional migrations; `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` |
| Production data safety | ✅ Pass | No `DROP TABLE`, no data deletion in migrations, existing records get `tenant_id = 1` default |

### Remediation
- [ ] Add migration preservation test (existing data survives migration)

---

## 7. Input Validation

| Control | Status | Details |
|---------|--------|---------|
| Body validation | ✅ Pass | `requireFields()`, `strVal()`, `intVal()`, `moneyVal()`, `enumVal()`, `boolVal()` helpers |
| SQL injection | ✅ Pass | All queries use parameterized statements via `node:sqlite` prepared statements |
| XSS | ⚠️ Low | Frontend renders user content without explicit escaping (React default escaping applies) |
| Path traversal | ✅ Pass | No dynamic file serving based on user input |

---

## 8. Audit & Monitoring

| Control | Status | Details |
|---------|--------|---------|
| Audit log | ✅ Pass | `audit_logs` table, called on all state-changing actions, includes user, action, entity, details, IP |
| Security events | ✅ Pass | Dedicated `security_events` table for auth failures, lockouts, 2FA, IP restrictions |
| Rate limit events | ✅ Pass | Auth rate limit triggers `security.rate_limit` event |
| Backup audit | ✅ Pass | Backup export/restore audited with table counts |

---

## Critical Findings Fixed in This Release

| ID | Finding | Severity | Fix |
|----|---------|----------|-----|
| H1 | Webhook `tenant_id` hardcoded to `1` | High | Now reads `sub.tenant_id` from subscriber lookup |
| H2 | Monitor loop scanned all targets without tenant filter | High | Now iterates active tenants and runs per-tenant monitoring cycle |
| L4 | Easypaisa checkout URL default contained a space | Low | Removed space from default URL |

---

## Remaining Recommendations (Not Blocking)

1. Add password complexity and history requirements
2. Add SSH transport for OLT adapters (Telnet is plaintext)
3. Add SNMP v3 support (v2c community strings are weak)
4. Add `Content-Security-Policy` header
5. Add webhook replay protection (timestamp/nonce)
6. Add frontend tests (React Testing Library)
7. Add `ISP_TOKEN_SECRET` key rotation procedure

---

## Conclusion

The ISP Suite enterprise codebase follows secure coding practices: parameterized queries, encrypted secrets at rest, HMAC-verified webhooks, idempotent payments, scoped JWT tokens, 2FA, session management, rate limiting, and comprehensive audit logging. With the critical fixes applied, it is suitable for production deployment subject to environment-specific validation (TLS termination, firewall rules, merchant sandbox testing).
