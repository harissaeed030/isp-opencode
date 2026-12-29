import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { asyncHandler, fail, strVal, intVal, enumVal, boolVal, requireFields } from '../lib/http.js';
import { requirePermission } from '../services/security.js';
import { tenantWhere } from '../services/tenancy.js';
import { checkTarget, runMonitoringCycle, getTopology } from '../services/monitoring.js';

export const monitoringRouter = Router();
monitoringRouter.use(requirePermission('monitor.read'));

monitoringRouter.get('/summary', asyncHandler((req, res) => {
  const t = req.tenantId;
  const statusCounts = db.prepare(`SELECT status, COUNT(*) AS c FROM monitor_targets WHERE tenant_id = ? GROUP BY status`).all(t);
  res.json({
    status: Object.fromEntries(statusCounts.map((r) => [r.status, r.c])),
    open_incidents: db.prepare("SELECT COUNT(*) AS c FROM network_incidents WHERE tenant_id = ? AND status = 'open'").get(t).c,
    avg_latency_ms: db.prepare('SELECT AVG(last_latency_ms) AS v FROM monitor_targets WHERE tenant_id = ?').get(t).v || 0,
    samples_24h: db.prepare(`SELECT COUNT(*) AS c FROM monitor_samples s JOIN monitor_targets t ON t.id = s.target_id
      WHERE t.tenant_id = ? AND s.checked_at > ?`).get(t, new Date(Date.now() - 86400000).toISOString()).c,
    targets: db.prepare('SELECT * FROM monitor_targets WHERE tenant_id = ? ORDER BY id DESC').all(t),
    incidents: db.prepare(`SELECT i.*, t.name AS target_name FROM network_incidents i
      LEFT JOIN monitor_targets t ON t.id = i.target_id
      WHERE i.tenant_id = ? ORDER BY i.id DESC LIMIT 20`).all(t),
  });
}));

monitoringRouter.get('/topology', asyncHandler((req, res) => res.json(getTopology(req.tenantId))));

monitoringRouter.post('/topology/links', requirePermission('monitor.write'), asyncHandler((req, res) => {
  requireFields(req.body, ['from_type', 'from_id', 'to_type', 'to_id']);
  const r = db.prepare(`INSERT INTO topology_links
    (tenant_id, from_type, from_id, to_type, to_id, link_type, capacity_mbps, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'up')`)
    .run(req.tenantId, enumVal(req.body.from_type, ['target', 'nas', 'router', 'olt', 'core'], 'from_type'),
      intVal(req.body.from_id, 'from_id', { min: 1 }),
      enumVal(req.body.to_type, ['target', 'nas', 'router', 'olt', 'core'], 'to_type'),
      intVal(req.body.to_id, 'to_id', { min: 1 }),
      strVal(req.body.link_type, 'link_type', { max: 40, def: 'ethernet' }),
      req.body.capacity_mbps ? intVal(req.body.capacity_mbps, 'capacity_mbps', { min: 1 }) : null);
  res.status(201).json({ link: db.prepare('SELECT * FROM topology_links WHERE id = ?').get(Number(r.lastInsertRowid)) });
}));

monitoringRouter.get('/targets', asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM monitor_targets WHERE tenant_id = ? ORDER BY id DESC').all(req.tenantId) });
}));

monitoringRouter.post('/targets', requirePermission('monitor.write'), asyncHandler((req, res) => {
  requireFields(req.body, ['name', 'host']);
  const host = strVal(req.body.host, 'host', { max: 255, required: true });
  if (!/^[a-zA-Z0-9.\-:]+$/.test(host)) fail(400, 'Invalid host');
  const r = db.prepare(`INSERT INTO monitor_targets
    (tenant_id, name, host, kind, check_type, check_port, interval_sec, timeout_ms, latency_warn_ms,
     loss_warn_pct, parent_id, nas_id, router_id, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.tenantId, strVal(req.body.name, 'name', { max: 120, required: true }), host,
      enumVal(req.body.kind, ['core', 'router', 'olt', 'wan', 'server', 'branch'], 'kind', 'router'),
      enumVal(req.body.check_type, ['tcp', 'http', 'https', 'icmp'], 'check_type', 'tcp'),
      intVal(req.body.check_port, 'check_port', { min: 1, max: 65535, def: 80 }),
      intVal(req.body.interval_sec, 'interval_sec', { min: 15, max: 86400, def: 60 }),
      intVal(req.body.timeout_ms, 'timeout_ms', { min: 100, max: 10000, def: 1500 }),
      intVal(req.body.latency_warn_ms, 'latency_warn_ms', { min: 1, def: 150 }),
      Number(req.body.loss_warn_pct) || 10,
      req.body.parent_id ? intVal(req.body.parent_id, 'parent_id', { min: 1 }) : null,
      req.body.nas_id ? intVal(req.body.nas_id, 'nas_id', { min: 1 }) : null,
      req.body.router_id ? intVal(req.body.router_id, 'router_id', { min: 1 }) : null,
      boolVal(req.body.active, 1), now());
  audit(req.user.id, 'monitor.target_create', 'monitor_target', Number(r.lastInsertRowid), { host }, req.ip);
  res.status(201).json({ target: db.prepare('SELECT * FROM monitor_targets WHERE id = ?').get(Number(r.lastInsertRowid)) });
}));

monitoringRouter.put('/targets/:id', requirePermission('monitor.write'), asyncHandler((req, res) => {
  const t = db.prepare(`SELECT * FROM monitor_targets WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!t) fail(404, 'Target not found');
  db.prepare(`UPDATE monitor_targets SET name=?, host=?, check_type=?, check_port=?, interval_sec=?,
    timeout_ms=?, latency_warn_ms=?, loss_warn_pct=?, active=? WHERE id=?`)
    .run(strVal(req.body.name ?? t.name, 'name', { max: 120 }),
      strVal(req.body.host ?? t.host, 'host', { max: 255 }),
      enumVal(req.body.check_type ?? t.check_type, ['tcp', 'http', 'https', 'icmp'], 'check_type'),
      intVal(req.body.check_port ?? t.check_port, 'check_port', { min: 1, max: 65535 }),
      intVal(req.body.interval_sec ?? t.interval_sec, 'interval_sec', { min: 15, max: 86400 }),
      intVal(req.body.timeout_ms ?? t.timeout_ms, 'timeout_ms', { min: 100, max: 10000 }),
      intVal(req.body.latency_warn_ms ?? t.latency_warn_ms, 'latency_warn_ms', { min: 1 }),
      Number(req.body.loss_warn_pct ?? t.loss_warn_pct) || 10,
      req.body.active !== undefined ? boolVal(req.body.active) : t.active, t.id);
  res.json({ target: db.prepare('SELECT * FROM monitor_targets WHERE id = ?').get(t.id) });
}));

monitoringRouter.delete('/targets/:id', requirePermission('monitor.write'), asyncHandler((req, res) => {
  const t = db.prepare(`SELECT id FROM monitor_targets WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!t) fail(404, 'Target not found');
  db.prepare('DELETE FROM monitor_targets WHERE id = ?').run(t.id);
  res.json({ ok: true });
}));

monitoringRouter.post('/targets/:id/check', requirePermission('monitor.write'), asyncHandler(async (req, res) => {
  const t = db.prepare(`SELECT * FROM monitor_targets WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!t) fail(404, 'Target not found');
  res.json(await checkTarget(t, req.user.id));
}));

monitoringRouter.get('/targets/:id/samples', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const t = db.prepare(`SELECT id FROM monitor_targets WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!t) fail(404, 'Target not found');
  const limit = intVal(req.query.limit, 'limit', { min: 1, max: 500, def: 100 });
  res.json({ data: db.prepare('SELECT * FROM monitor_samples WHERE target_id = ? ORDER BY id DESC LIMIT ?').all(id, limit) });
}));

monitoringRouter.get('/incidents', asyncHandler((req, res) => {
  res.json({ data: db.prepare(`SELECT i.*, t.name AS target_name FROM network_incidents i
    LEFT JOIN monitor_targets t ON t.id = i.target_id WHERE i.tenant_id = ? ORDER BY i.id DESC LIMIT 100`).all(req.tenantId) });
}));

monitoringRouter.post('/incidents/:id/resolve', requirePermission('monitor.write'), asyncHandler((req, res) => {
  const row = db.prepare(`SELECT * FROM network_incidents WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!row) fail(404, 'Incident not found');
  db.prepare("UPDATE network_incidents SET status='resolved', resolved_at=? WHERE id=?").run(now(), row.id);
  res.json({ ok: true });
}));

monitoringRouter.post('/run', requirePermission('monitor.write'), asyncHandler(async (req, res) => {
  res.json(await runMonitoringCycle(req.tenantId, req.user.id));
}));
