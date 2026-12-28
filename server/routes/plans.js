import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, boolVal, moneyVal, enumVal } from '../lib/http.js';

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

function planWithCounts(id) {
  return db.prepare(`SELECT p.*, (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id) AS subscriber_count,
                     (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id AND s.status = 'active') AS active_count
                     FROM plans p WHERE p.id = ?`).get(id);
}

plansRouter.get('/', asyncHandler((_req, res) => {
  const rows = db.prepare(`SELECT p.*,
    (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id) AS subscriber_count,
    (SELECT COUNT(*) FROM subscribers s WHERE s.plan_id = p.id AND s.status = 'active') AS active_count
    FROM plans p ORDER BY p.price_cents ASC, p.id ASC`).all();
  res.json({ data: rows });
}));

plansRouter.get('/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const plan = planWithCounts(id);
  if (!plan) fail(404, 'Plan not found');
  res.json({ plan });
}));

plansRouter.post('/', asyncHandler((req, res) => {
  const v = parsePlan(req.body);
  if (db.prepare('SELECT id FROM plans WHERE code = ?').get(v.code)) fail(409, 'Plan code already exists');
  if (!Number.isFinite(v.burst_ratio) || v.burst_ratio < 1 || v.burst_ratio > 10) fail(400, 'burst_ratio must be between 1 and 10');
  const ts = now();
  const r = db.prepare(`INSERT INTO plans (name, code, description, download_mbps, upload_mbps, data_cap_gb,
    price_cents, billing_cycle, vlan_id, burst_ratio, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(v.name, v.code, v.description, v.download_mbps, v.upload_mbps, v.data_cap_gb, v.price_cents,
      v.billing_cycle, v.vlan_id, v.burst_ratio, v.active, ts, ts);
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'plan.create', 'plan', id, { code: v.code }, req.ip);
  res.status(201).json({ plan: planWithCounts(id) });
}));

plansRouter.put('/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare('SELECT * FROM plans WHERE id = ?').get(id);
  if (!existing) fail(404, 'Plan not found');
  const v = parsePlan(req.body, existing);
  if (db.prepare('SELECT id FROM plans WHERE code = ? AND id != ?').get(v.code, id)) fail(409, 'Plan code already exists');
  db.prepare(`UPDATE plans SET name=?, code=?, description=?, download_mbps=?, upload_mbps=?, data_cap_gb=?,
    price_cents=?, billing_cycle=?, vlan_id=?, burst_ratio=?, active=?, updated_at=? WHERE id=?`)
    .run(v.name, v.code, v.description, v.download_mbps, v.upload_mbps, v.data_cap_gb, v.price_cents,
      v.billing_cycle, v.vlan_id, v.burst_ratio, v.active, now(), id);
  audit(req.user.id, 'plan.update', 'plan', id, {}, req.ip);
  res.json({ plan: planWithCounts(id) });
}));

plansRouter.delete('/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const plan = db.prepare('SELECT id, name FROM plans WHERE id = ?').get(id);
  if (!plan) fail(404, 'Plan not found');
  db.prepare('DELETE FROM plans WHERE id = ?').run(id);
  audit(req.user.id, 'plan.delete', 'plan', id, { name: plan.name }, req.ip);
  res.json({ ok: true });
}));
