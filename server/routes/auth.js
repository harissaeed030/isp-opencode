import { Router } from 'express';
import { db, now, hashPassword, verifyPassword, audit } from '../db.js';
import { signToken, publicUser, authRequired, touchLogin } from '../auth.js';
import { asyncHandler, requireFields, strVal, fail } from '../lib/http.js';

export const authRouter = Router();

authRouter.post('/login', asyncHandler((req, res) => {
  requireFields(req.body, ['username', 'password']);
  const username = strVal(req.body.username, 'username', { max: 100, required: true });
  const password = String(req.body.password || '');
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
    audit(null, 'auth.failed_login', 'user', username, {}, req.ip);
    fail(401, 'Invalid username or password');
  }
  touchLogin(user.id);
  audit(user.id, 'auth.login', 'user', user.id, {}, req.ip);
  res.json({ token: signToken(user), user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(user.id)) });
}));

authRouter.get('/me', authRequired, (req, res) => res.json({ user: publicUser(req.user) }));

authRouter.post('/change-password', authRequired, asyncHandler((req, res) => {
  requireFields(req.body, ['current_password', 'new_password']);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!verifyPassword(String(req.body.current_password), user.password_hash)) fail(400, 'Current password is incorrect');
  const pw = String(req.body.new_password);
  if (pw.length < 6) fail(400, 'New password must be at least 6 characters');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(pw), user.id);
  audit(user.id, 'auth.change_password', 'user', user.id, {}, req.ip);
  res.json({ ok: true });
}));

authRouter.post('/logout', authRequired, (req, res) => {
  audit(req.user.id, 'auth.logout', 'user', req.user.id, {}, req.ip);
  res.json({ ok: true });
});
