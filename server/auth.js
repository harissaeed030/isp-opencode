import crypto from 'node:crypto';
import { db, now, setSetting, getSettings } from './db.js';
import { fail } from './lib/http.js';
import { isIpAllowed } from './services/security.js';
import { getTenant } from './services/tenancy.js';

export const ROLES = ['admin', 'billing', 'support', 'technician', 'super_admin'];
export const ROLE_LABELS = {
  admin: 'Administrator',
  billing: 'Billing',
  support: 'Support',
  technician: 'Technician',
  super_admin: 'Super Admin',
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

export function signToken(user, ttlSeconds = null, opts = {}) {
  if (ttlSeconds === null) {
    const s = getSettings();
    ttlSeconds = Number(s.security_session_hours) || 168;
    ttlSeconds = ttlSeconds * 3600;
  }
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(JSON.stringify({
    sub: user.id,
    username: user.username,
    role: user.role,
    tenant_id: user.tenant_id || 1,
    ...(opts.sid ? { sid: opts.sid } : {}),
    ...(opts.jti ? { jti: opts.jti } : {}),
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  }));
  const sig = b64url(crypto.createHmac('sha256', tokenSecret()).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

function signScopedToken(payload, ttlSeconds = 300) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    ...payload,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  }));
  return `${header}.${body}.${b64url(crypto.createHmac('sha256', tokenSecret()).update(`${header}.${body}`).digest())}`;
}

function verifySignedPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const expected = b64url(crypto.createHmac('sha256', tokenSecret()).update(`${header}.${payload}`).digest());
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp && data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch { return null; }
}

export function signTwoFactorChallenge(user) {
  return signScopedToken({ sub: user.id, scope: '2fa' });
}

export function verifyTwoFactorChallenge(token) {
  const data = verifySignedPayload(token);
  if (!data || data.scope !== '2fa') return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(data.sub);
  return user && user.active ? user : null;
}

export function verifyToken(token) {
  const data = verifySignedPayload(token);
  if (!data || data.scope === 'portal' || data.scope === '2fa') return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(data.sub);
  if (!user || !user.active) return null;
  user.token_jti = data.jti || data.sid || null;
  if (user.token_jti) {
    const session = db.prepare('SELECT revoked_at, expires_at FROM user_sessions WHERE token_jti = ?').get(user.token_jti);
    if (session && (session.revoked_at || (session.expires_at && Date.parse(session.expires_at) <= Date.now()))) return null;
  }
  return user;
}

export function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    email: user.email,
    role: user.role,
    active: Boolean(user.active),
    tenant_id: user.tenant_id || 1,
    last_login_at: user.last_login_at || null,
    created_at: user.created_at || null,
  };
}

export function authRequired(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const user = verifyToken(token);
  if (!user) return next(new Error('UNAUTHORIZED'));
  const tenant = getTenant(user.tenant_id || 1);
  if (!isIpAllowed(user, tenant, req.ip)) return next(new Error('FORBIDDEN'));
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

export const adminOnly = requireRoles('admin', 'super_admin');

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
    const sub = db.prepare(`SELECT s.id, s.account_no, s.full_name, s.status, s.tenant_id,
        t.status AS tenant_status, t.subscription_expires_at
      FROM subscribers s LEFT JOIN tenants t ON t.id = s.tenant_id WHERE s.id = ?`).get(data.sub);
    if (!sub) return null;
    if (['suspended', 'terminated'].includes(String(sub.status || '').toLowerCase())) return null;
    if (sub.tenant_status && sub.tenant_status !== 'active') return null;
    if (sub.subscription_expires_at && Date.parse(sub.subscription_expires_at) < Date.now()) return null;
    delete sub.tenant_status;
    delete sub.subscription_expires_at;
    return sub;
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
