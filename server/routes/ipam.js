import { Router } from 'express';
import { db, audit } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, buildWhere, paginate, csvResponse } from '../lib/http.js';
import { createPool, poolStats, allocateIp, releaseAllocation } from '../services/ipam.js';

export const ipamRouter = Router();
ipamRouter.use(authRequired);

const getPool = (id) => db.prepare('SELECT * FROM ip_pools WHERE id = ?').get(id);

ipamRouter.get('/summary', asyncHandler((_req, res) => {
  const pools = db.prepare('SELECT * FROM ip_pools ORDER BY id').all().map(poolStats);
  const totals = pools.reduce((acc, p) => ({
    pools: acc.pools + 1, total_ips: acc.total_ips + p.total,
    allocated: acc.allocated + p.allocated, reserved: acc.reserved + p.reserved,
    free: acc.free + p.free, used: acc.used + p.used,
  }), { pools: 0, total_ips: 0, allocated: 0, reserved: 0, free: 0, used: 0 });
  totals.utilization = totals.total_ips ? Number(((totals.used / totals.total_ips) * 100).toFixed(1)) : 0;
  res.json({ pools, totals });
}));

ipamRouter.get('/pools', asyncHandler((_req, res) => {
  res.json({ data: db.prepare('SELECT * FROM ip_pools ORDER BY id').all().map(poolStats) });
}));

ipamRouter.post('/pools', requireRoles('admin', 'technician'), asyncHandler((req, res) => {
  const name = strVal(req.body.name, 'name', { max: 100, required: true });
  const cidr = strVal(req.body.cidr, 'cidr', { max: 30, required: true });
  const gateway = strVal(req.body.gateway, 'gateway', { max: 40 }) || null;
  const nasId = req.body.nas_id ? intVal(req.body.nas_id, 'nas_id', { min: 1 }) : null;
  if (nasId && !db.prepare('SELECT id FROM nas_devices WHERE id = ?').get(nasId)) fail(400, 'NAS device not found');
  const vlanId = req.body.vlan_id !== undefined && req.body.vlan_id !== '' ? intVal(req.body.vlan_id, 'vlan_id', { min: 1, max: 4094 }) : null;
  const pool = createPool({
    name, cidr, gateway, nas_id: nasId, vlan_id: vlanId,
    area: strVal(req.body.area, 'area', { max: 100 }),
    notes: strVal(req.body.notes, 'notes', { max: 500 }),
    userId: req.user.id,
  });
  res.status(201).json({ pool: poolStats(pool) });
}));

ipamRouter.put('/pools/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = getPool(id);
  if (!existing) fail(404, 'IP pool not found');
  const name = strVal(req.body.name ?? existing.name, 'name', { max: 100, required: true });
  const dup = db.prepare('SELECT id FROM ip_pools WHERE name = ? AND id != ?').get(name, id);
  if (dup) fail(409, 'IP pool name already exists');
  db.prepare('UPDATE ip_pools SET name=?, area=?, vlan_id=?, notes=? WHERE id=?')
    .run(name, strVal(req.body.area ?? existing.area, 'area', { max: 100 }),
      req.body.vlan_id !== undefined ? (intVal(req.body.vlan_id, 'vlan_id', { min: 1, max: 4094 }) || null) : existing.vlan_id,
      strVal(req.body.notes ?? existing.notes, 'notes', { max: 500 }), id);
  audit(req.user.id, 'ipam.pool.update', 'ip_pool', id, {}, req.ip);
  res.json({ pool: poolStats(getPool(id)) });
}));

ipamRouter.delete('/pools/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const pool = getPool(id);
  if (!pool) fail(404, 'IP pool not found');
  const used = db.prepare("SELECT COUNT(*) AS c FROM ip_allocations WHERE pool_id = ? AND status != 'free'").get(id).c;
  if (used) fail(409, `Release all ${used} allocated/reserved addresses before deleting this pool`);
  db.prepare('DELETE FROM ip_pools WHERE id = ?').run(id);
  audit(req.user.id, 'ipam.pool.delete', 'ip_pool', id, { name: pool.name }, req.ip);
  res.json({ ok: true });
}));

ipamRouter.get('/export.csv', asyncHandler((_req, res) => {
  const rows = db.prepare(`SELECT a.*, p.name AS pool_name, s.account_no, s.full_name
    FROM ip_allocations a JOIN ip_pools p ON p.id = a.pool_id
    LEFT JOIN subscribers s ON s.id = a.subscriber_id ORDER BY p.id, a.ip_address`).all();
  csvResponse(res, 'ipam-allocations.csv',
    ['Pool', 'IP Address', 'Status', 'Subscriber', 'Account', 'Note', 'Allocated At'],
    rows.map((r) => [r.pool_name, r.ip_address, r.status, r.full_name || '', r.account_no || '', r.note, r.allocated_at || '']));
}));

ipamRouter.get('/allocations', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const conds = []; const params = [];
  if (req.query.pool_id) { conds.push('a.pool_id = ?'); params.push(intVal(req.query.pool_id, 'pool_id', { min: 1 })); }
  if (req.query.status) { conds.push('a.status = ?'); params.push(strVal(req.query.status, 'status', { max: 20 })); }
  if (req.query.search) {
    conds.push('(a.ip_address LIKE ? OR s.full_name LIKE ? OR s.account_no LIKE ? OR a.note LIKE ?)');
    const q = `%${String(req.query.search).trim()}%`; params.push(q, q, q, q);
  }
  const where = buildWhere(conds, params);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM ip_allocations a
    LEFT JOIN subscribers s ON s.id = a.subscriber_id ${where}`).get(...params).c;
  const data = db.prepare(`SELECT a.*, p.name AS pool_name, s.account_no, s.full_name
    FROM ip_allocations a JOIN ip_pools p ON p.id = a.pool_id
    LEFT JOIN subscribers s ON s.id = a.subscriber_id ${where}
    ORDER BY a.status = 'free', p.id, a.ip_address LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

ipamRouter.post('/allocations', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const poolId = intVal(req.body.pool_id, 'pool_id', { min: 1, required: true });
  const allocation = allocateIp({
    pool_id: poolId,
    ip_address: strVal(req.body.ip_address, 'ip_address', { max: 40 }),
    subscriber_id: req.body.subscriber_id ? intVal(req.body.subscriber_id, 'subscriber_id', { min: 1 }) : null,
    status: strVal(req.body.status, 'status', { max: 20 }),
    note: strVal(req.body.note, 'note', { max: 300 }),
    reassign: req.body.reassign === true,
    userId: req.user.id,
  });
  res.status(201).json({ allocation });
}));

ipamRouter.post('/allocations/:id/release', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  res.json({ allocation: releaseAllocation(id, req.user.id) });
}));

ipamRouter.delete('/allocations/:id', requireRoles('admin', 'technician'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const row = db.prepare('SELECT status FROM ip_allocations WHERE id = ?').get(id);
  if (!row) fail(404, 'IP allocation not found');
  if (row.status !== 'free') releaseAllocation(id, req.user.id);
  else db.prepare('DELETE FROM ip_allocations WHERE id = ?').run(id);
  res.json({ ok: true });
}));
