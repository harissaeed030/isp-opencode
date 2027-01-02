import { Router } from 'express';
import { db, now, hashPassword, verifyPassword, setSetting, getSettings, audit } from '../db.js';
import { authRequired, adminOnly, publicUser } from '../auth.js';
import { asyncHandler, fail, strVal, intVal, requireFields, boolVal, validatePasswordStrength } from '../lib/http.js';
import {
  generateTotpSecret, verifyTotp, generateBackupCodes, safeEqual,
} from '../services/crypto.js';
import {
  securityEvent, revokeAllSessions, issuePasswordResetToken, consumePasswordResetToken, loginHistoryRow,
  authRateLimit, enforcePasswordNotReused, rememberPassword,
} from '../services/security.js';

export const securityRouter = Router();

securityRouter.get('/security/overview', adminOnly, asyncHandler((req, res) => {
  const tenantId = req.tenantId || 1;
  res.json({
    policy: {
      require_2fa_admin: getSettings().security_require_2fa_admin === 'true',
      session_hours: Number(getSettings().security_session_hours) || 168,
      max_failed_logins: Number(getSettings().security_max_failed_logins) || 5,
      lockout_minutes: Number(getSettings().security_lockout_minutes) || 15,
      portal_enabled: getSettings().portal_enabled === 'true',
      portal_allow_payments: getSettings().portal_allow_payments === 'true',
    },
    active_sessions: db.prepare('SELECT COUNT(*) AS c FROM user_sessions WHERE revoked_at IS NULL AND tenant_id = ?').get(tenantId).c,
    two_factor_users: db.prepare('SELECT COUNT(*) AS c FROM users WHERE two_factor_enabled = 1 AND tenant_id = ?').get(tenantId).c,
    recent_events: db.prepare('SELECT * FROM security_events WHERE tenant_id = ? ORDER BY id DESC LIMIT 20').all(tenantId),
    recent_logins: db.prepare('SELECT * FROM login_history WHERE tenant_id = ? ORDER BY id DESC LIMIT 20').all(tenantId),
  });
}));

// TOTP 2FA enrollment
securityRouter.post('/security/2fa/setup', authRequired, asyncHandler((req, res) => {
  const secret = generateTotpSecret();
  const codes = generateBackupCodes();
  db.prepare('UPDATE users SET two_factor_secret = ?, two_factor_backup_codes = ? WHERE id = ?')
    .run(secret, JSON.stringify(codes), req.user.id);
  const org = getSettings().org_name.replace(/\s+/g, '');
  res.json({
    secret, backup_codes: codes,
    otpauth_uri: `otpauth://totp/${encodeURIComponent(org)}:${encodeURIComponent(req.user.username)}?secret=${secret}&issuer=${encodeURIComponent(org)}&algorithm=SHA1&digits=6&period=30`,
  });
}));

securityRouter.post('/security/2fa/enable', authRequired, asyncHandler((req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user.two_factor_secret) fail(400, 'Call /security/2fa/setup first');
  if (!verifyTotp(user.two_factor_secret, req.body.code)) fail(400, 'Invalid verification code');
  db.prepare('UPDATE users SET two_factor_enabled = 1 WHERE id = ?').run(user.id);
  audit(user.id, 'security.2fa_enable', 'user', user.id, {}, req.ip);
  securityEvent({ tenantId: user.tenant_id, userId: user.id, kind: '2fa.enabled', ip: req.ip });
  res.json({ ok: true, two_factor_enabled: true });
}));

securityRouter.post('/security/2fa/disable', authRequired, asyncHandler((req, res) => {
  requireFields(req.body, ['code', 'password']);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(String(req.body.password), user.password_hash)) fail(400, 'Password is incorrect');
  const valid = verifyTotp(user.two_factor_secret, String(req.body.code))
    || JSON.parse(user.two_factor_backup_codes || '[]').includes(String(req.body.code));
  if (!valid) fail(400, 'Invalid verification code');
  db.prepare('UPDATE users SET two_factor_enabled = 0, two_factor_secret = NULL, two_factor_backup_codes = "[]" WHERE id = ?').run(user.id);
  audit(user.id, 'security.2fa_disable', 'user', user.id, {}, req.ip);
  securityEvent({ tenantId: user.tenant_id, userId: user.id, kind: '2fa.disabled', ip: req.ip });
  res.json({ ok: true, two_factor_enabled: false });
}));

// Sessions & login history
securityRouter.get('/security/sessions', authRequired, asyncHandler((req, res) => {
  const rows = req.user.role === 'super_admin'
    ? db.prepare(`SELECT s.*, u.username, u.full_name FROM user_sessions s
                  LEFT JOIN users u ON u.id = s.user_id ORDER BY s.created_at DESC LIMIT 100`).all()
    : req.user.role === 'admin'
      ? db.prepare(`SELECT s.*, u.username, u.full_name FROM user_sessions s
                    LEFT JOIN users u ON u.id = s.user_id WHERE s.tenant_id = ? ORDER BY s.created_at DESC LIMIT 100`).all(req.tenantId || 1)
      : db.prepare('SELECT * FROM user_sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').all(req.user.id);
  res.json({ data: rows.map((r) => ({ ...r, is_current: r.token_jti === req.user.token_jti })) });
}));

securityRouter.delete('/security/sessions/:jti', authRequired, asyncHandler((req, res) => {
  const jti = strVal(req.params.jti, 'jti', { max: 80, required: true });
  const row = db.prepare(`SELECT s.*, u.role AS user_role FROM user_sessions s
    LEFT JOIN users u ON u.id = s.user_id WHERE s.token_jti = ?`).get(jti);
  if (!row) fail(404, 'Session not found');
  const sameTenant = Number(row.tenant_id) === Number(req.tenantId || 1);
  const isAdminOfTenant = req.user.role === 'admin' && sameTenant;
  if (row.user_id !== req.user.id && req.user.role !== 'super_admin' && !isAdminOfTenant) fail(403, 'Not allowed');
  if (row.user_role === 'super_admin' && req.user.role !== 'super_admin' && row.user_id !== req.user.id) fail(403, 'Only a super admin can revoke a super admin session');
  db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE token_jti = ?').run(now(), jti);
  audit(req.user.id, 'security.session_revoke', 'session', jti, {}, req.ip);
  res.json({ ok: true });
}));

securityRouter.post('/security/sessions/revoke-all', authRequired, asyncHandler((req, res) => {
  revokeAllSessions(req.user.id);
  audit(req.user.id, 'security.sessions_revoke_all', 'user', req.user.id, {}, req.ip);
  res.json({ ok: true });
}));

securityRouter.get('/security/login-history', adminOnly, asyncHandler((req, res) => {
  const limit = intVal(req.query.limit, 'limit', { min: 1, max: 200, def: 100 });
  const rows = req.user.role === 'super_admin'
    ? db.prepare(`SELECT l.*, u.full_name FROM login_history l
        LEFT JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT ?`).all(limit)
    : db.prepare(`SELECT l.*, u.full_name FROM login_history l
        LEFT JOIN users u ON u.id = l.user_id WHERE l.tenant_id = ? ORDER BY l.id DESC LIMIT ?`).all(req.tenantId || 1, limit);
  res.json({ data: rows });
}));

securityRouter.get('/security/events', adminOnly, asyncHandler((req, res) => {
  const rows = req.user.role === 'super_admin'
    ? db.prepare('SELECT * FROM security_events ORDER BY id DESC LIMIT 200').all()
    : db.prepare('SELECT * FROM security_events WHERE tenant_id = ? ORDER BY id DESC LIMIT 200').all(req.tenantId || 1);
  res.json({ data: rows });
}));

// IP allowlist, policy and permissions
const POLICY_BOOL_KEYS = ['security_require_2fa_admin', 'portal_enabled', 'portal_allow_payments'];
const POLICY_INT_KEYS = {
  security_session_hours: { min: 1, max: 8760 },
  security_max_failed_logins: { min: 1, max: 50 },
  security_lockout_minutes: { min: 1, max: 1440 },
};

securityRouter.put('/security/policy', adminOnly, asyncHandler((req, res) => {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) fail(400, 'Invalid policy payload');
  if (req.body.security_require_2fa_admin !== undefined && req.user.role !== 'super_admin') {
    fail(403, 'Only a super admin can change the platform 2FA policy');
  }
  const updates = {};
  for (const k of POLICY_BOOL_KEYS) {
    if (req.body[k] === undefined) continue;
    const v = req.body[k];
    if (![true, false, 'true', 'false', '1', '0', 1, 0].includes(v)) fail(400, `${k} must be true or false`);
    updates[k] = (v === true || v === 'true' || v === '1' || v === 1) ? 'true' : 'false';
  }
  for (const [k, range] of Object.entries(POLICY_INT_KEYS)) {
    if (req.body[k] === undefined) continue;
    const v = Number(req.body[k]);
    if (!Number.isInteger(v) || v < range.min || v > range.max) fail(400, `${k} must be an integer between ${range.min} and ${range.max}`);
    updates[k] = String(v);
  }
  for (const [k, v] of Object.entries(updates)) setSetting(k, v);
  audit(req.user.id, 'security.policy_update', 'settings', '', updates, req.ip, req.tenantId);
  res.json({
    policy: {
      require_2fa_admin: getSettings().security_require_2fa_admin === 'true',
      session_hours: Number(getSettings().security_session_hours) || 168,
      max_failed_logins: Number(getSettings().security_max_failed_logins) || 5,
      lockout_minutes: Number(getSettings().security_lockout_minutes) || 15,
      portal_enabled: getSettings().portal_enabled === 'true',
      portal_allow_payments: getSettings().portal_allow_payments === 'true',
    },
  });
}));

securityRouter.put('/security/users/:id/ip-allowlist', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const user = req.user.role === 'super_admin'
    ? db.prepare('SELECT * FROM users WHERE id = ?').get(id)
    : db.prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ?').get(id, req.tenantId || 1);
  if (!user) fail(404, 'User not found');
  if (user.role === 'super_admin' && req.user.role !== 'super_admin') fail(403, 'Only a super admin can modify a super admin account');
  const list = String(req.body.ip_allowlist || '').split(',').map((s) => s.trim()).filter(Boolean);
  for (const item of list) {
    if (!/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(item)) fail(400, `Invalid IP or CIDR: ${item}`);
  }
  db.prepare('UPDATE users SET ip_allowlist = ? WHERE id = ?').run(list.join(','), id);
  audit(req.user.id, 'security.ip_allowlist', 'user', id, { count: list.length }, req.ip);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)), ip_allowlist: list.join(',') });
}));

securityRouter.get('/security/permissions', adminOnly, asyncHandler((_req, res) => {
  const rows = db.prepare('SELECT * FROM permissions ORDER BY role, permission').all();
  const byRole = {};
  for (const r of rows) (byRole[r.role] ||= []).push(r.permission);
  res.json({ data: byRole });
}));

// Public password reset routes (no auth required — rate limited separately)
export const passwordResetRouter = Router();
passwordResetRouter.post('/security/password-reset/request', authRateLimit, asyncHandler(async (req, res) => {
  requireFields(req.body, ['username']);
  const username = strVal(req.body.username, 'username', { required: true });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !user.active) return res.json({ ok: true, message: 'If the account exists, a reset link has been issued.' });
  const token = issuePasswordResetToken(user.id, 30);
  audit(user.id, 'security.password_reset_request', 'user', user.id, {}, req.ip);
  securityEvent({ tenantId: user.tenant_id, userId: user.id, kind: 'auth.password_reset_requested', ip: req.ip });
  const { sendTemplate } = await import('../services/communications.js');
  const delivered = await sendTemplate({
    channel: 'email', template: 'password_reset', tenantId: user.tenant_id,
    data: { name: user.full_name, reset_token: token, org: getSettings().org_name },
    destination: user.email || `${user.username}@local`,
  }).catch(() => ({ status: 'failed' }));
  void delivered;
  res.json({ ok: true, message: 'If the account exists, a reset link has been issued.' });
}));

passwordResetRouter.post('/security/password-reset/confirm', authRateLimit, asyncHandler((req, res) => {
  requireFields(req.body, ['reset_token', 'new_password']);
  const pw = String(req.body.new_password);
  validatePasswordStrength(pw);
  const userId = consumePasswordResetToken(strVal(req.body.reset_token, 'reset_token', { max: 200, required: true }));
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) fail(400, 'Invalid or expired reset token');
  enforcePasswordNotReused(userId, pw);
  rememberPassword(user);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(pw), userId);
  revokeAllSessions(userId);
  loginHistoryRow({ userId, username: user.username, tenantId: user.tenant_id, status: 'success', ip: req.ip, reason: 'password_reset' });
  audit(userId, 'security.password_reset_confirm', 'user', userId, {}, req.ip);
  res.json({ ok: true });
}));
