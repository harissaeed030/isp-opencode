import crypto from 'node:crypto';
import { Router } from 'express';
import { db, now, hashPassword, verifyPassword, audit, getSettings } from '../db.js';
import {
  signToken, signTwoFactorChallenge, verifyTwoFactorChallenge,
  publicUser, authRequired, touchLogin,
} from '../auth.js';
import { asyncHandler, requireFields, strVal, fail } from '../lib/http.js';
import {
  authRateLimit, checkLoginLockout, recordFailedLogin, resetFailedLogins,
  createSession, loginHistoryRow, revokeAllSessions, securityEvent,
} from '../services/security.js';
import { verifyTotp, safeEqual } from '../services/crypto.js';

export const authRouter = Router();

function issueStaffSession(user, req) {
  const jti = crypto.randomUUID();
  const token = signToken(user, undefined, { sid: jti, jti });
  createSession(user, jti, req);
  return token;
}

authRouter.post('/login', authRateLimit, asyncHandler((req, res) => {
  requireFields(req.body, ['username', 'password']);
  const username = strVal(req.body.username, 'username', { max: 100, required: true });
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const ua = req.headers['user-agent'] || '';
  if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
    audit(null, 'auth.failed_login', 'user', username, {}, req.ip);
    loginHistoryRow({ userId: user?.id, username, tenantId: user?.tenant_id || 1, status: 'failed', ip: req.ip, ua, reason: 'invalid_credentials' });
    recordFailedLogin(user);
    fail(401, 'Invalid username or password');
  }
  if (!checkLoginLockout(user)) {
    loginHistoryRow({ userId: user.id, username, tenantId: user.tenant_id || 1, status: 'blocked', ip: req.ip, ua, reason: 'account_locked' });
    fail(423, 'Account temporarily locked due to failed login attempts');
  }
  resetFailedLogins(user.id);
  const settings2fa = getSettings().security_require_2fa_admin === 'true';
  const isAdmin = user.role === 'admin' || user.role === 'super_admin';
  if (user.two_factor_enabled && (settings2fa && isAdmin || !settings2fa)) {
    const challenge = signTwoFactorChallenge(user);
    loginHistoryRow({ userId: user.id, username, tenantId: user.tenant_id || 1, status: '2fa_required', ip: req.ip, ua });
    return res.json({ requires_2fa: true, challenge_token: challenge });
  }
  touchLogin(user.id);
  audit(user.id, 'auth.login', 'user', user.id, {}, req.ip);
  loginHistoryRow({ userId: user.id, username, tenantId: user.tenant_id || 1, status: 'success', ip: req.ip, ua });
  res.json({ token: issueStaffSession(user, req), user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) });
}));

authRouter.post('/verify-2fa', authRateLimit, asyncHandler((req, res) => {
  requireFields(req.body, ['challenge_token', 'code']);
  const user = verifyTwoFactorChallenge(req.body.challenge_token);
  if (!user) fail(401, 'Invalid or expired 2FA challenge');
  const code = String(req.body.code || '').trim();
  let backupUsed = false;
  const backupCodes = JSON.parse(user.two_factor_backup_codes || '[]');
  const valid = verifyTotp(user.two_factor_secret, code);
  if (!valid && backupCodes.includes(code)) {
    backupUsed = true;
    const remaining = backupCodes.filter((c) => c !== code);
    db.prepare('UPDATE users SET two_factor_backup_codes = ? WHERE id = ?').run(JSON.stringify(remaining), user.id);
  }
  if (!valid && !backupUsed) {
    loginHistoryRow({ userId: user.id, username: user.username, tenantId: user.tenant_id || 1,
      status: 'failed', ip: req.ip, ua: req.headers['user-agent'] || '', reason: 'invalid_2fa' });
    fail(401, 'Invalid 2FA code');
  }
  touchLogin(user.id);
  audit(user.id, 'auth.verify_2fa', 'user', user.id, { backup_used: backupUsed }, req.ip);
  loginHistoryRow({ userId: user.id, username: user.username, tenantId: user.tenant_id || 1, status: 'success', ip: req.ip, ua: req.headers['user-agent'] || '' });
  res.json({ token: issueStaffSession(user, req), user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) });
}));

authRouter.get('/me', authRequired, (req, res) => res.json({
  user: publicUser(req.user),
  tenant_id: req.tenantId || req.user.tenant_id || 1,
  permissions: req.user.role === 'admin' || req.user.role === 'super_admin' ? ['*']
    : db.prepare('SELECT permission FROM permissions WHERE role = ?').all(req.user.role).map((r) => r.permission),
}));

authRouter.post('/change-password', authRequired, asyncHandler((req, res) => {
  requireFields(req.body, ['current_password', 'new_password']);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(String(req.body.current_password), user.password_hash)) fail(400, 'Current password is incorrect');
  const pw = String(req.body.new_password);
  if (pw.length < 8) fail(400, 'New password must be at least 8 characters');
  if (safeEqual(pw, String(req.body.current_password))) fail(400, 'New password must differ from the current password');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(pw), user.id);
  revokeAllSessions(user.id);
  audit(user.id, 'auth.change_password', 'user', user.id, {}, req.ip);
  securityEvent({ tenantId: user.tenant_id, userId: user.id, kind: 'auth.password_change', ip: req.ip });
  res.json({ ok: true, message: 'Password changed; all sessions were revoked. Please sign in again.' });
}));

authRouter.post('/logout', authRequired, asyncHandler((req, res) => {
  const jti = req.user.token_jti || null;
  if (jti) db.prepare('UPDATE user_sessions SET revoked_at = ? WHERE token_jti = ?').run(now(), jti);
  audit(req.user.id, 'auth.logout', 'user', req.user.id, {}, req.ip);
  res.json({ ok: true });
}));
