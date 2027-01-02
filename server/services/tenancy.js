import { db, getSettings } from '../db.js';
import { fail } from '../lib/http.js';
import { isIpAllowed, securityEvent } from './security.js';

export function getTenant(id) {
  return db.prepare('SELECT * FROM tenants WHERE id = ?').get(id);
}

export function tenantMiddleware(req, _res, next) {
  const user = req.user;
  if (!user) return next(new Error('UNAUTHORIZED'));
  const requested = req.headers['x-tenant-id'];
  const superAdmin = user.role === 'super_admin';
  let tenantId = user.tenant_id || 1;
  if (superAdmin && requested !== undefined) {
    tenantId = Number(requested);
    if (!Number.isInteger(tenantId) || tenantId < 1) return next(fail(400, 'Invalid x-tenant-id header'));
  }
  const tenant = getTenant(tenantId);
  if (!tenant) return next(fail(404, 'Tenant not found'));
  if (!superAdmin) {
    if (tenant.status !== 'active') return next(fail(403, 'Organization account is not active'));
    if (tenant.subscription_expires_at && Date.parse(tenant.subscription_expires_at) < Date.now()) {
      return next(fail(403, 'Organization subscription has expired'));
    }
    if (!isIpAllowed(user, tenant, req.ip)) {
      securityEvent({ tenantId, userId: user.id, kind: 'auth.ip_restricted', severity: 'warning', ip: req.ip });
      return next(new Error('FORBIDDEN'));
    }
  }
  req.tenantId = tenant.id;
  req.tenant = tenant;
  req.isSuperAdmin = superAdmin;
  next();
}

export function tenantWhere(tenantId, alias = '', column = 'tenant_id') {
  const prefix = alias ? `${alias}.` : '';
  return `${prefix}${column} = ?`;
}

export function scopedRows(table, tenantId, where = '', params = [], order = 'id DESC') {
  const clause = `WHERE ${tenantWhere(tenantId)} ${where ? `AND (${where})` : ''}`;
  return db.prepare(`SELECT * FROM ${table} ${clause} ORDER BY ${order}`).all(tenantId, ...params);
}

export function enforceSubscriberLimit(tenantId, userId = null) {
  const tenant = getTenant(tenantId);
  if (!tenant) return;
  if (tenant.subscription_expires_at && Date.parse(tenant.subscription_expires_at) < Date.now()) {
    fail(403, 'Organization subscription has expired');
  }
  const count = db.prepare('SELECT COUNT(*) AS c FROM subscribers WHERE tenant_id = ?').get(tenantId).c;
  if (count >= tenant.max_subscribers) {
    securityEvent({ tenantId, userId, kind: 'tenant.limit_reached', severity: 'warning',
      detail: `subscriber cap ${tenant.max_subscribers}` });
    fail(403, 'Subscriber limit reached for this organization subscription');
  }
}

export function tenantBranding(tenantId) {
  const t = getTenant(tenantId || 1);
  if (!t) return {};
  return {
    org_name: t.brand_name || t.name,
    currency: t.currency,
    currency_symbol: t.currency_symbol,
    brand_color: t.brand_color,
    brand_logo_url: t.brand_logo_url,
    subscription_plan: t.subscription_plan,
  };
}

/** Allowlisted public organization/branding fields; never returns secrets or global policy. */
export function publicOrgInfo(tenantId) {
  const s = getSettings();
  const b = tenantBranding(tenantId);
  return {
    name: b.org_name || s.org_name,
    org_name: b.org_name || s.org_name,
    org_tagline: s.org_tagline,
    org_email: s.org_email,
    org_phone: s.org_phone,
    org_address: s.org_address,
    currency: b.currency || s.currency,
    currency_symbol: b.currency_symbol || s.currency_symbol,
    brand_color: b.brand_color || '',
    brand_logo_url: b.brand_logo_url || '',
  };
}
