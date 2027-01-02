import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, boolVal, moneyVal, enumVal } from '../lib/http.js';
import { tenantWhere } from '../services/tenancy.js';

export const plansRouter = Router();
plansRouter.use(authRequired);

const CYCLES = ['monthly', 'quarterly', 'yearly'];

function parsePlan(body, existing = null) {
  const d = existing || {};
  return {
    name: strVal(body.name ?? d.name, 'name', { max: 120, required: true }),
    code: strVal(body.code ?? d.code, 'code', { max: 40, required: true }).toUpperCase().replace(/\s+/g, '-'),
    description: strVal(body.description ?? d.description, 'description', { max: 500 }),
    download_mbps: intVal(body.download_mbps ?? d.download_mbps, 'download_mbps', { min: 1, max: 100000, def: 10 }),
    upload_mbps: intVal(body.upload_mbps ?? d.upload_mbps, 'upload_mbps', { min: 1, max: 100000, def: 10 }),
    data_cap_gb: intVal(body.data_cap_gb ?? d.data_cap_gb, 'data_cap_gb', { min: 0, max: 100000, def: 0 }),
    price_cents: moneyVal(body.price ?? (d.price_cents !== undefined ? d.price_cents / 100 : 0), 'price', { required: body.price !== undefined }),
    billing_cycle: enumVal(body.billing_cycle, CYCLES, 'billing_cycle', d.billing_cycle || 'monthly'),
    vlan_id: body.vlan_id !== undefined ? (intVal(body.vlan_id, 'vlan_id', { min: 1, max: 4094 }) || null) : (d.vlan_id ?? null),
    burst_ratio: Number(body.burst_ratio ?? d.burst_ratio ?? 1.5),
    active: boolVal(body.active, d.active ?? 1),
  };
}

function planWithCounts(id, tenantId) {
  return db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id AND s.tenant_id = p.tenant_id) AS subscriber_count,
                     (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id AND s.tenant_id = p.tenant_id AND s.status = 'active') AS active_count
                     FROM plans p WHERE p.id = ? AND ${tenantWhere(tenantId, 'p')}`).get(id, tenantId);
}

plansRouter.get('/', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT p.*,
    (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id AND s.tenant_id = p.tenant_id) AS subscriber_count,
    (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id AND s.tenant_id = p.tenant_id AND s.status = 'active') AS active_count
    FROM plans p WHERE ${tenantWhere(req.tenantId, 'p')} ORDER BY p.price_cents ASC, p.id ASC`).all(req.tenantId);
  res.json({ data: rows });
}));

plansRouter.get('/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const plan = planWithCounts(id, req.tenantId);
  if (!plan) fail(404, 'Plan not found');
  res.json({ plan });
}));

plansRouter.post('/', asyncHandler((req, res) => {
  const v = parsePlan(req.body);
  if (!Number.isFinite(v.burst_ratio) || v.burst_ratio < 1 || v.burst_ratio > 10) fail(400, 'burst_ratio must be between 1 and 10');
  const existing = db.prepare('SELECT id, tenant_id FROM plans WHERE code = ?').get(v.code);
  if (existing) {
    fail(409, existing.tenant_id === req.tenantId ? 'Plan code already exists' : 'Plan code is reserved by another organization; choose a different code');
  }
  const ts = now();
  const r = db.prepare(`INSERT INTO plans (tenant_id, name, code, description, download_mbps, upload_mbps, data_cap_gb,
    price_cents, billing_cycle, vlan_id, burst_ratio, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.tenantId, v.name, v.code, v.description, v.download_mbps, v.upload_mbps, v.data_cap_gb, v.price_cents,
      v.billing_cycle, v.vlan_id, v.burst_ratio, v.active, ts, ts);
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'plan.create', 'plan', id, { code: v.code }, req.ip, req.tenantId);
  res.status(201).json({ plan: planWithCounts(id, req.tenantId) });
}));

plansRouter.put('/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT * FROM plans WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'Plan not found');
  const v = parsePlan(req.body, existing);
  if (!Number.isFinite(v.burst_ratio) || v.burst_ratio < 1 || v.burst_ratio > 10) fail(400, 'burst_ratio must be between 1 and 10');
  const dup = db.prepare('SELECT id, tenant_id FROM plans WHERE code = ? AND id != ?').get(v.code, id);
  if (dup) {
    fail(409, dup.tenant_id === req.tenantId ? 'Plan code already exists' : 'Plan code is reserved by another organization; choose a different code');
  }
  db.prepare(`UPDATE plans SET name=?, code=?, description=?, download_mbps=?, upload_mbps=?, data_cap_gb=?,
    price_cents=?, billing_cycle=?, vlan_id=?, burst_ratio=?, active=?, updated_at=? WHERE id=? AND ${tenantWhere(req.tenantId)}`)
    .run(v.name, v.code, v.description, v.download_mbps, v.upload_mbps, v.data_cap_gb, v.price_cents,
      v.billing_cycle, v.vlan_id, v.burst_ratio, v.active, now(), id, req.tenantId);
  audit(req.user.id, 'plan.update', 'plan', id, {}, req.ip, req.tenantId);
  res.json({ plan: planWithCounts(id, req.tenantId) });
}));

plansRouter.delete('/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const plan = db.prepare(`SELECT id, name FROM plans WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!plan) fail(404, 'Plan not found');
  db.prepare(`DELETE FROM plans WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'plan.delete', 'plan', id, { name: plan.name }, req.ip, req.tenantId);
  res.json({ ok: true });
}));
