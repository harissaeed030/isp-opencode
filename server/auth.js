import crypto from 'node:crypto';
import { db, now, setSetting, getSettings } from './db.js';
import { fail } from './lib/http.js';

export const ROLES = ['admin', 'billing', 'support', 'technician'];
export const ROLE_LABELS = {
  admin: 'Administrator',
  billing: 'Billing',
  support: 'Support',
  technician: 'Technician',
};

function tokenSecret() {
  if (process.env.ISP_TOKEN_SECRET) return process.env.ISP_TOKEN_SECRET;
  const s = getSettings().token_secret;
  if (s) return s;
  const generated = crypto.randomBytes(32).toString('hex');
  setSetting('token_secret', generated);
  return generated;
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

export function signToken(user, ttlSeconds = 60 * 60 * 24 * 7) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    sub: user.id,
    username: user.username,
    role: user.role,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  }));
  const sig = b64url(crypto.createHmac('sha256', tokenSecret()).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = b64url(crypto.createHmac('sha256', tokenSecret()).update(`${header}.${payload}`).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.scope === 'portal') return null;
    if (data.exp && data.exp < Math.floor(Date.now() / 1000)) return null;
    const user = db.prepare('SELECT id, username, full_name, email, role, active FROM users WHERE id = ?').get(data.sub);
    if (!user || !user.active) return null;
    return user;
  } catch {
    return null;
  }
}

export function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    email: user.email,
    role: user.role,
    active: Boolean(user.active),
    last_login_at: user.last_login_at || null,
    created_at: user.created_at || null,
  };
}

export function authRequired(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = verifyToken(token);
  if (!user) return next(new Error('UNAUTHORIZED'));
  req.user = user;
  next();
}

export function requireRoles(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new Error('UNAUTHORIZED'));
    if (!roles.includes(req.user.role)) return next(new Error('FORBIDDEN'));
    next();
  };
}

export const adminOnly = requireRoles('admin');

export function touchLogin(userId) {
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), userId);
}

/* Customer self-service portal tokens (scoped to a single subscriber) */
export function signPortalToken(subscriberId, ttlSeconds = 60 * 60 * 24) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT', scope: 'portal' }));
  const payload = b64url(JSON.stringify({
    sub: subscriberId,
    scope: 'portal',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  }));
  const sig = b64url(crypto.createHmac('sha256', tokenSecret()).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

export function verifyPortalToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = b64url(crypto.createHmac('sha256', tokenSecret()).update(`${header}.${payload}`).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.scope !== 'portal' || (data.exp && data.exp < Math.floor(Date.now() / 1000))) return null;
    const sub = db.prepare('SELECT id, account_no, full_name, status FROM subscribers WHERE id = ?').get(data.sub);
    return sub || null;
  } catch {
    return null;
  }
}

export function portalRequired(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const sub = verifyPortalToken(token);
  if (!sub) return next(new Error('PORTAL_UNAUTHORIZED'));
  req.portalSubscriber = sub;
  next();
}
