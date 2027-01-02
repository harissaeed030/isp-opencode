import { Router } from 'express';
import { db, now, audit, hashPassword } from '../db.js';
import { publicUser } from '../auth.js';
import { asyncHandler, fail, requireFields, validatePasswordStrength, strVal, intVal, enumVal, boolVal } from '../lib/http.js';
import { requirePermission } from '../services/security.js';
import { getTenant, tenantBranding, tenantWhere } from '../services/tenancy.js';
import { ensureDefaultWarehouse } from '../services/warehouse.js';

export const saasRouter = Router();
saasRouter.use(requirePermission('saas.read'));

function validLogoUrl(value) {
  if (!value) return '';
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') fail(400, 'brand_logo_url must use https:// or a local /path');
    return value;
  } catch {
    fail(400, 'brand_logo_url must be a valid https:// URL or local /path');
  }
}

function publicTenant(t) {
  if (!t) return null;
  const used = db.prepare('SELECT COUNT(*) AS c FROM subscribers WHERE tenant_id = ?').get(t.id).c;
  return { ...t, subscribers_used: used,
    subscription_expired: Boolean(t.subscription_expires_at && Date.parse(t.subscription_expires_at) < Date.now()) };
}

saasRouter.get('/subscription', asyncHandler((req, res) => {
  const t = getTenant(req.tenantId);
  const plan = db.prepare('SELECT * FROM tenant_plans WHERE code = ?').get(t.subscription_plan);
  res.json({
    tenant: publicTenant(t),
    plan,
    branding: tenantBranding(req.tenantId),
    plans: db.prepare('SELECT * FROM tenant_plans ORDER BY max_subscribers').all(),
    branches: db.prepare('SELECT * FROM branches WHERE tenant_id = ? ORDER BY id').all(req.tenantId),
  });
}));

saasRouter.put('/branding', requirePermission('saas.write'), asyncHandler((req, res) => {
  const t = getTenant(req.tenantId);
  const color = strVal(req.body.brand_color, 'brand_color', { max: 20 });
  if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) fail(400, 'brand_color must be a hex color like #2563eb');
  db.prepare(`UPDATE tenants SET brand_name=?, brand_color=?, brand_logo_url=?, currency=?, currency_symbol=?, updated_at=? WHERE id=?`)
    .run(strVal(req.body.brand_name ?? t.brand_name, 'brand_name', { max: 120 }),
      color || t.brand_color,
      validLogoUrl(strVal(req.body.brand_logo_url ?? t.brand_logo_url, 'brand_logo_url', { max: 500 })),
      strVal(req.body.currency ?? t.currency, 'currency', { max: 10 }) || t.currency,
      strVal(req.body.currency_symbol ?? t.currency_symbol, 'currency_symbol', { max: 10 }) || t.currency_symbol,
      now(), t.id);
  audit(req.user.id, 'saas.branding_update', 'tenant', t.id, {}, req.ip);
  res.json({ tenant: publicTenant(getTenant(t.id)) });
}));

saasRouter.post('/branches', requirePermission('saas.write'), asyncHandler((req, res) => {
  requireFields(req.body, ['name', 'code']);
  const t = getTenant(req.tenantId);
  const plan = db.prepare('SELECT * FROM tenant_plans WHERE code = ?').get(t.subscription_plan);
  const count = db.prepare('SELECT COUNT(*) AS c FROM branches WHERE tenant_id = ?').get(t.id).c;
  if (plan && count >= plan.max_branches) fail(403, 'Branch limit reached for current subscription plan');
  const code = strVal(req.body.code, 'code', { max: 30, required: true }).toUpperCase();
  if (db.prepare('SELECT id FROM branches WHERE tenant_id = ? AND code = ?').get(t.id, code)) fail(409, 'Branch code already exists');
  const r = db.prepare(`INSERT INTO branches (tenant_id, name, code, city, address, manager, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)`)
    .run(t.id, strVal(req.body.name, 'name', { max: 120, required: true }),
      code,
      strVal(req.body.city, 'city', { max: 80 }), strVal(req.body.address, 'address', { max: 300 }),
      strVal(req.body.manager, 'manager', { max: 120 }), now());
  audit(req.user.id, 'saas.branch_create', 'branch', Number(r.lastInsertRowid), {}, req.ip);
  res.status(201).json({ branch: db.prepare('SELECT * FROM branches WHERE id = ?').get(Number(r.lastInsertRowid)) });
}));

saasRouter.put('/branches/:id', requirePermission('saas.write'), asyncHandler((req, res) => {
  const b = db.prepare(`SELECT * FROM branches WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!b) fail(404, 'Branch not found');
  const code = strVal(req.body.code ?? b.code, 'code', { max: 30 }).toUpperCase();
  if (db.prepare('SELECT id FROM branches WHERE tenant_id = ? AND code = ? AND id != ?').get(req.tenantId, code, b.id)) fail(409, 'Branch code already exists');
  db.prepare('UPDATE branches SET name=?, code=?, city=?, address=?, manager=?, active=? WHERE id=? AND tenant_id=?')
    .run(strVal(req.body.name ?? b.name, 'name', { max: 120 }),
      code,
      strVal(req.body.city ?? b.city, 'city', { max: 80 }),
      strVal(req.body.address ?? b.address, 'address', { max: 300 }),
      strVal(req.body.manager ?? b.manager, 'manager', { max: 120 }),
      req.body.active !== undefined ? boolVal(req.body.active) : b.active, b.id, req.tenantId);
  audit(req.user.id, 'saas.branch_update', 'branch', b.id, { code }, req.ip);
  res.json({ branch: db.prepare('SELECT * FROM branches WHERE id = ?').get(b.id) });
}));

saasRouter.delete('/branches/:id', requirePermission('saas.write'), asyncHandler((req, res) => {
  const b = db.prepare(`SELECT * FROM branches WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!b) fail(404, 'Branch not found');
  db.prepare('DELETE FROM branches WHERE id = ?').run(b.id);
  audit(req.user.id, 'saas.branch_delete', 'branch', b.id, {}, req.ip);
  res.json({ ok: true });
}));

// Super-admin tenant management
saasRouter.get('/tenants', asyncHandler((req, res) => {
  if (!req.isSuperAdmin) fail(403, 'Super admin access required');
  const rows = db.prepare('SELECT * FROM tenants ORDER BY id').all().map(publicTenant);
  const planCounts = db.prepare('SELECT subscription_plan, COUNT(*) AS c FROM tenants GROUP BY subscription_plan').all();
  res.json({ data: rows, plan_counts: Object.fromEntries(planCounts.map((r) => [r.subscription_plan, r.c])),
    plans: db.prepare('SELECT * FROM tenant_plans ORDER BY max_subscribers').all() });
}));

saasRouter.post('/tenants', asyncHandler((req, res) => {
  if (!req.isSuperAdmin) fail(403, 'Super admin access required');
  requireFields(req.body, ['name', 'slug']);
  const slug = strVal(req.body.slug, 'slug', { max: 80, required: true }).toLowerCase().replace(/[^a-z0-9-]/g, '-');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail(400, 'Invalid slug');
  if (db.prepare('SELECT id FROM tenants WHERE slug = ?').get(slug)) fail(409, 'Tenant slug already exists');
  const planCode = enumVal(req.body.subscription_plan, ['starter', 'growth', 'enterprise'], 'subscription_plan', 'starter');
  const plan = db.prepare('SELECT * FROM tenant_plans WHERE code = ?').get(planCode);
  const r = db.prepare(`INSERT INTO tenants
    (name, slug, status, subscription_plan, subscription_expires_at, max_subscribers, currency, currency_symbol,
     brand_name, brand_color, ip_allowlist, created_at, updated_at)
    VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(strVal(req.body.name, 'name', { max: 120, required: true }), slug, planCode,
      req.body.subscription_expires_at ? strVal(req.body.subscription_expires_at, 'subscription_expires_at', { max: 40 }) : null,
      req.body.max_subscribers ? intVal(req.body.max_subscribers, 'max_subscribers', { min: 1 }) : plan.max_subscribers,
      strVal(req.body.currency, 'currency', { max: 10 }) || 'USD',
      strVal(req.body.currency_symbol, 'currency_symbol', { max: 10 }) || '$',
      strVal(req.body.brand_name, 'brand_name', { max: 120 }) || strVal(req.body.name, 'name', { max: 120 }),
      strVal(req.body.brand_color, 'brand_color', { max: 20 }) || '#2563eb',
      strVal(req.body.ip_allowlist, 'ip_allowlist', { max: 500 }), now(), now());
  const tenantId = Number(r.lastInsertRowid);
  ensureDefaultWarehouse(tenantId);
  audit(req.user.id, 'saas.tenant_create', 'tenant', tenantId, { slug, planCode }, req.ip);
  res.status(201).json({ tenant: publicTenant(getTenant(tenantId)) });
}));

saasRouter.put('/tenants/:id', asyncHandler((req, res) => {
  if (!req.isSuperAdmin) fail(403, 'Super admin access required');
  const t = getTenant(intVal(req.params.id, 'id', { min: 1, required: true }));
  if (!t) fail(404, 'Tenant not found');
  const planCode = req.body.subscription_plan
    ? enumVal(req.body.subscription_plan, ['starter', 'growth', 'enterprise'], 'subscription_plan') : t.subscription_plan;
  const plan = db.prepare('SELECT * FROM tenant_plans WHERE code = ?').get(planCode);
  const maxSubs = req.body.max_subscribers !== undefined
    ? intVal(req.body.max_subscribers, 'max_subscribers', { min: 1 }) : (planCode !== t.subscription_plan ? plan.max_subscribers : t.max_subscribers);
  const status = req.body.status ? enumVal(req.body.status, ['active', 'suspended', 'cancelled'], 'status') : t.status;
  db.prepare(`UPDATE tenants SET name=?, status=?, subscription_plan=?, subscription_expires_at=?,
    max_subscribers=?, ip_allowlist=?, updated_at=? WHERE id=?`)
    .run(strVal(req.body.name ?? t.name, 'name', { max: 120 }), status, planCode,
      req.body.subscription_expires_at !== undefined
        ? (req.body.subscription_expires_at ? strVal(req.body.subscription_expires_at, 'subscription_expires_at', { max: 40 }) : null)
        : t.subscription_expires_at,
      maxSubs,
      req.body.ip_allowlist !== undefined ? strVal(req.body.ip_allowlist, 'ip_allowlist', { max: 500 }) : t.ip_allowlist,
      now(), t.id);
  audit(req.user.id, 'saas.tenant_update', 'tenant', t.id, { status, planCode, maxSubs }, req.ip);
  res.json({ tenant: publicTenant(getTenant(t.id)) });
}));

saasRouter.post('/tenants/:id/staff', asyncHandler((req, res) => {
  if (!req.isSuperAdmin) fail(403, 'Super admin access required');
  const t = getTenant(intVal(req.params.id, 'id', { min: 1, required: true }));
  if (!t) fail(404, 'Tenant not found');
  requireFields(req.body, ['username', 'password', 'full_name']);
  const username = strVal(req.body.username, 'username', { max: 80, required: true }).toLowerCase();
  const password = String(req.body.password);
  validatePasswordStrength(password);
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) fail(409, 'Username already exists');
  const plan = db.prepare('SELECT * FROM tenant_plans WHERE code = ?').get(t.subscription_plan);
  const count = db.prepare('SELECT COUNT(*) AS c FROM users WHERE tenant_id = ?').get(t.id).c;
  if (plan && count >= plan.max_staff) fail(403, 'Staff limit reached for this subscription plan');
  const r = db.prepare(`INSERT INTO users (username, password_hash, full_name, email, role, active, tenant_id, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)`)
    .run(username,
      hashPassword(password),
      strVal(req.body.full_name, 'full_name', { max: 120, required: true }),
      strVal(req.body.email, 'email', { max: 160 }),
      enumVal(req.body.role, ['admin', 'billing', 'support', 'technician'], 'role', 'admin'),
      t.id, now());
  audit(req.user.id, 'saas.staff_create', 'user', Number(r.lastInsertRowid), { tenant_id: t.id }, req.ip);
  res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(Number(r.lastInsertRowid))) });
}));
