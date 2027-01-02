import crypto from 'node:crypto';
import { db, now, getSettings, verifyPassword } from '../db.js';
import { fail } from '../lib/http.js';
import { sha256 } from './crypto.js';

const buckets = new Map();

export function rateLimit({ key, max, windowMs }) {
  const t = Date.now();
  let entry = buckets.get(key);
  if (!entry || t - entry.start > windowMs) entry = { start: t, count: 0 };
  entry.count++;
  buckets.set(key, entry);
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (t - v.start > windowMs) buckets.delete(k);
  }
  if (entry.count > max) return { allowed: false, retryAfterSec: Math.ceil((entry.start + windowMs - t) / 1000) };
  return { allowed: true, remaining: max - entry.count };
}

export function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', req.path.startsWith('/api') ? 'no-store' : 'public, max-age=60');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none';");
  next();
}

export function apiRateLimit(req, res, next) {
  const result = rateLimit({ key: `api:${req.ip}`, max: 1200, windowMs: 60000 });
  if (!result.allowed) return res.status(429).json({ error: 'Too many requests — please retry shortly' });
  next();
}

export function authRateLimit(req, res, next) {
  const result = rateLimit({ key: `auth:${req.ip}`, max: 20, windowMs: 300000 });
  if (!result.allowed) {
    securityEvent({ kind: 'auth.rate_limit', severity: 'warning', ip: req.ip, detail: 'login rate limit exceeded' });
    return res.status(429).json({ error: 'Too many authentication attempts — try again in a few minutes' });
  }
  next();
}

export function securityEvent({ tenantId = 1, userId = null, kind, severity = 'info', ip = '', detail = '' }) {
  db.prepare(`INSERT INTO security_events (tenant_id, user_id, kind, severity, ip_address, detail, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(tenantId, userId, kind, severity, ip, String(detail), now());
}

function ipMatches(ip, pattern) {
  const p = String(pattern || '').trim();
  if (!p) return false;
  if (p === ip || p === '*') return true;
  if (p.includes('/')) {
    const [net, bits] = p.split('/');
    const prefix = Number(bits);
    const toInt = (addr) => {
      const parts = String(addr).split('.').map(Number);
      if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
      return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
    };
    const a = toInt(ip), b = toInt(net);
    if (a === null || b === null || prefix < 0 || prefix > 32) return false;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (a & mask) === (b & mask);
  }
  return false;
}

export function isIpAllowed(user, tenant, ip) {
  const allowUser = String(user?.ip_allowlist || '').split(',').map((s) => s.trim()).filter(Boolean);
  const allowTenant = String(tenant?.ip_allowlist || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!allowUser.length && !allowTenant.length) return true;
  if (allowUser.length && !allowUser.some((p) => ipMatches(ip, p))) return false;
  if (allowTenant.length && !allowTenant.some((p) => ipMatches(ip, p))) return false;
  return true;
}

export function hasPermission(user, permission) {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'super_admin') return true;
  const row = db.prepare('SELECT permission FROM permissions WHERE role = ? AND permission = ?').get(user.role, permission);
  if (row) return true;
  const prefix = permission.split('.')[0] + '.*';
  return Boolean(db.prepare('SELECT permission FROM permissions WHERE role = ? AND permission = ?').get(user.role, prefix));
}

export function requirePermission(permission) {
  return (req, _res, next) => {
    if (!req.user) return next(new Error('UNAUTHORIZED'));
    if (!hasPermission(req.user, permission)) return next(new Error('FORBIDDEN'));
    next();
  };
}

export function checkLoginLockout(user) {
  if (!user?.locked_until) return true;
  return Date.parse(user.locked_until) <= Date.now();
}

export function recordFailedLogin(user) {
  const s = getSettings();
  const max = Number(s.security_max_failed_logins) || 5;
  const minutes = Number(s.security_lockout_minutes) || 15;
  if (!user) return;
  const count = (user.failed_login_count || 0) + 1;
  const lockedUntil = count >= max ? new Date(Date.now() + minutes * 60000).toISOString() : null;
  db.prepare('UPDATE users SET failed_login_count = ?, locked_until = ? WHERE id = ?').run(count, lockedUntil, user.id);
  if (lockedUntil) securityEvent({ tenantId: user.tenant_id, userId: user.id, kind: 'auth.lockout', severity: 'warning', detail: `${max} failed attempts` });
}

export function resetFailedLogins(userId) {
  db.prepare('UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = ?').run(userId);
}

export function createSession(user, token, req) {
  const settings = getSettings();
  const hours = Number(settings.security_session_hours) || 168;
  const id = crypto.randomUUID();
  const expires = new Date(Date.now() + hours * 3600000).toISOString();
  db.prepare(`INSERT INTO user_sessions
    (id, user_id, tenant_id, token_jti, ip_address, user_agent, created_at, last_seen_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, user.id, user.tenant_id || 1, token, req.ip || '', String(req.headers['user-agent'] || '').slice(0, 250), now(), now(), expires);
  return id;
}

export function loginHistoryRow({ userId = null, username = '', tenantId = 1, status, ip = '', ua = '', reason = '' }) {
  db.prepare(`INSERT INTO login_history (user_id, username, tenant_id, status, ip_address, user_agent, reason, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(userId, username, tenantId, status, ip, String(ua || '').slice(0, 250), reason, now());
}

export function issuePasswordResetToken(userId, ttlMinutes = 30) {
  const raw = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(sha256(raw), userId, new Date(Date.now() + ttlMinutes * 60000).toISOString(), now());
  return raw;
}

export function consumePasswordResetToken(rawToken) {
  const hash = sha256(rawToken);
  const row = db.prepare('SELECT * FROM password_reset_tokens WHERE token_hash = ?').get(hash);
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) fail(400, 'Invalid or expired reset token');
  // Atomic single-use consumption prevents concurrent confirmations from both succeeding.
  const result = db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
    .run(now(), hash);
  if (Number(result.changes || 0) !== 1) fail(400, 'Invalid or expired reset token');
  return row.user_id;
}

export function revokeAllSessions(userId, exceptJti = null) {
  db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND token_jti != ?')
    .run(now(), userId, exceptJti || '');
}


const passwordHistoryLimit = () => {
  const n = Number(getSettings().security_password_history);
  return Number.isInteger(n) && n > 0 ? Math.min(20, n) : 5;
};

/** Reject a new password that matches the current password or recent password history. */
export function enforcePasswordNotReused(userId, newPassword) {
  const current = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId);
  if (current && verifyPassword(newPassword, current.password_hash)) {
    fail(400, 'New password must differ from the current password');
  }
  const limit = passwordHistoryLimit();
  const rows = db.prepare(
    'SELECT password_hash FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT ?'
  ).all(userId, limit);
  if (rows.some((r) => verifyPassword(newPassword, r.password_hash))) {
    fail(400, `Password was used recently; choose one not used in the last ${limit} changes`);
  }
}

/** Archive the previous password hash and prune history beyond the configured limit. */
export function rememberPassword(user) {
  if (!user?.password_hash) return;
  db.prepare(
    'INSERT INTO password_history (tenant_id, user_id, password_hash, created_at) VALUES (?, ?, ?, ?)'
  ).run(user.tenant_id || 1, user.id, user.password_hash, now());
  const limit = passwordHistoryLimit();
  db.prepare(
    'DELETE FROM password_history WHERE user_id = ? AND id NOT IN (SELECT id FROM password_history WHERE user_id = ? ORDER BY id DESC LIMIT ?)'
  ).run(user.id, user.id, limit);
}
