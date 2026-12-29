import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { asyncHandler, fail, strVal, intVal, enumVal, requireFields, paginate } from '../lib/http.js';
import { requirePermission } from '../services/security.js';
import { tenantWhere } from '../services/tenancy.js';
import {
  OLT_CAPABILITIES, OLT_VENDORS, publicOlt, getOlt, getOnu,
  discoverOnus, pollOptical, provisionOnu, deactivateOnu, createEncryptedOlt,
} from '../services/olt.js';

export const oltRouter = Router();
oltRouter.use(requirePermission('olt.read'));

oltRouter.get('/capabilities', (_req, res) => res.json({ vendors: OLT_VENDORS, capabilities: OLT_CAPABILITIES }));

oltRouter.get('/devices', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT * FROM olt_devices WHERE ${tenantWhere(req.tenantId)} ORDER BY id DESC`).all(req.tenantId);
  res.json({ data: rows.map(publicOlt) });
}));

oltRouter.post('/devices', requirePermission('olt.write'), asyncHandler((req, res) => {
  requireFields(req.body, ['name', 'vendor', 'host', 'username', 'password']);
  const vendor = enumVal(String(req.body.vendor).toLowerCase(), OLT_VENDORS, 'vendor');
  const host = strVal(req.body.host, 'host', { max: 255, required: true });
  if (!/^[a-zA-Z0-9.\-:]+$/.test(host)) fail(400, 'Invalid OLT host');
  const v = createEncryptedOlt(req.tenantId, { ...req.body, vendor, host });
  const r = db.prepare(`INSERT INTO olt_devices
    (tenant_id, name, vendor, model, host, port, protocol, username, secret_enc, snmp_community,
     snmp_port, optical_oid_template, optical_scale, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?)`)
    .run(v.tenant_id, v.name, v.vendor, v.model, v.host, v.port, v.protocol, v.username, v.secret_enc,
      v.snmp_community, v.snmp_port, v.optical_oid_template, v.optical_scale, now(), now());
  audit(req.user.id, 'olt.device_create', 'olt_device', Number(r.lastInsertRowid), { vendor, host }, req.ip);
  res.status(201).json({ device: publicOlt(getOlt(Number(r.lastInsertRowid), req.tenantId)) });
}));

oltRouter.put('/devices/:id', requirePermission('olt.write'), asyncHandler((req, res) => {
  const d = getOlt(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  db.prepare(`UPDATE olt_devices SET name=?, model=?, host=?, port=?, protocol=?, username=?, secret_enc=?,
    snmp_community=?, snmp_port=?, optical_oid_template=?, optical_scale=?, updated_at=? WHERE id=?`)
    .run(strVal(req.body.name ?? d.name, 'name', { max: 120 }),
      strVal(req.body.model ?? d.model, 'model', { max: 120 }),
      strVal(req.body.host ?? d.host, 'host', { max: 255 }),
      intVal(req.body.port ?? d.port, 'port', { min: 1, max: 65535 }),
      strVal(req.body.protocol ?? d.protocol, 'protocol', { max: 20 }),
      strVal(req.body.username ?? d.username, 'username', { max: 100 }),
      req.body.password ? createEncryptedOlt(req.tenantId, { ...req.body, vendor: d.vendor }).secret_enc : d.secret_enc,
      strVal(req.body.snmp_community ?? d.snmp_community, 'snmp_community', { max: 100 }),
      intVal(req.body.snmp_port ?? d.snmp_port, 'snmp_port', { min: 1, max: 65535 }),
      strVal(req.body.optical_oid_template ?? d.optical_oid_template, 'optical_oid_template', { max: 255 }),
      req.body.optical_scale !== undefined ? Number(req.body.optical_scale) || 1 : d.optical_scale,
      now(), d.id);
  res.json({ device: publicOlt(getOlt(d.id, req.tenantId)) });
}));

oltRouter.delete('/devices/:id', requirePermission('olt.write'), asyncHandler((req, res) => {
  const d = getOlt(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  db.prepare('DELETE FROM olt_devices WHERE id = ?').run(d.id);
  audit(req.user.id, 'olt.device_delete', 'olt_device', d.id, {}, req.ip);
  res.json({ ok: true });
}));

oltRouter.post('/devices/:id/discover', requirePermission('olt.write'), asyncHandler(async (req, res) => {
  const d = getOlt(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.json({ ok: true, ...await discoverOnus(d, req.user.id) });
}));

oltRouter.post('/devices/:id/poll-optical', requirePermission('olt.write'), asyncHandler(async (req, res) => {
  const d = getOlt(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.json({ ok: true, ...await pollOptical(d, req.user.id) });
}));

oltRouter.get('/onu', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const conds = [tenantWhere(req.tenantId, 'o')];
  const params = [req.tenantId];
  if (req.query.olt_id) { conds.push('o.olt_id = ?'); params.push(intVal(req.query.olt_id, 'olt_id', { min: 1 })); }
  if (req.query.status) { conds.push('o.status = ?'); params.push(enumVal(req.query.status, ['discovered', 'provisioned', 'deactivated', 'offline', 'online'], 'status')); }
  if (req.query.search) { conds.push('(o.serial_no LIKE ? OR s.account_no LIKE ? OR s.full_name LIKE ?)');
    const q = `%${String(req.query.search).trim()}%`; params.push(q, q, q); }
  const where = `WHERE ${conds.join(' AND ')}`;
  const from = `FROM onu_devices o JOIN olt_devices d ON d.id = o.olt_id LEFT JOIN subscribers s ON s.id = o.subscriber_id`;
  const total = db.prepare(`SELECT COUNT(*) AS c ${from} ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT o.*, d.name AS olt_name, d.vendor AS olt_vendor, s.account_no, s.full_name AS subscriber_name
    ${from} ${where} ORDER BY o.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

oltRouter.get('/onu/:id', asyncHandler((req, res) => {
  res.json({ onu: getOnu(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId) });
}));

oltRouter.post('/onu/:id/provision', requirePermission('olt.write'), asyncHandler(async (req, res) => {
  const onu = getOnu(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.json(await provisionOnu(onu, req.body?.subscriber_id || null, req.user.id));
}));

oltRouter.post('/onu/:id/register', requirePermission('olt.write'), asyncHandler(async (req, res) => {
  const onu = getOnu(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  const { adapterFor } = await import('../services/olt.js');
  const adapter = adapterFor(getOlt(onu.olt_id, req.tenantId));
  try {
    const response = await adapter.register(onu);
    res.json({ ok: true, response: String(response).slice(-500) });
  } finally { adapter.close(); }
}));

oltRouter.post('/onu/:id/deactivate', requirePermission('olt.write'), asyncHandler(async (req, res) => {
  const onu = getOnu(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.json(await deactivateOnu(onu, req.user.id));
}));

oltRouter.put('/onu/:id/map', requirePermission('olt.write'), asyncHandler((req, res) => {
  const onu = getOnu(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  const subscriberId = req.body?.subscriber_id ? intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true }) : null;
  if (subscriberId && !db.prepare(`SELECT id FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(subscriberId, req.tenantId)) {
    fail(404, 'Subscriber not found');
  }
  db.prepare('UPDATE onu_devices SET subscriber_id=?, updated_at=? WHERE id=?').run(subscriberId, now(), onu.id);
  audit(req.user.id, 'olt.onu_map', 'onu', onu.id, { subscriber_id: subscriberId }, req.ip);
  res.json({ ok: true, subscriber_id: subscriberId });
}));

oltRouter.get('/optical-alerts', asyncHandler((req, res) => {
  res.json({ data: db.prepare(`SELECT a.*, o.serial_no, d.name AS olt_name FROM optical_alerts a
    JOIN onu_devices o ON o.id = a.onu_id JOIN olt_devices d ON d.id = o.olt_id
    WHERE ${tenantWhere(req.tenantId, 'a')} ORDER BY a.id DESC LIMIT 100`).all(req.tenantId) });
}));

oltRouter.post('/optical-alerts/:id/ack', requirePermission('olt.write'), asyncHandler((req, res) => {
  const row = db.prepare(`SELECT * FROM optical_alerts WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!row) fail(404, 'Alert not found');
  db.prepare('UPDATE optical_alerts SET acknowledged_at = ? WHERE id = ?').run(now(), row.id);
  res.json({ ok: true });
}));

oltRouter.get('/faults', asyncHandler((req, res) => {
  res.json({ data: db.prepare(`SELECT f.*, o.serial_no, s.account_no, s.full_name AS subscriber_name
    FROM fiber_faults f LEFT JOIN onu_devices o ON o.id = f.onu_id
    LEFT JOIN subscribers s ON s.id = f.subscriber_id
    WHERE ${tenantWhere(req.tenantId, 'f')} ORDER BY f.id DESC LIMIT 100`).all(req.tenantId) });
}));

oltRouter.post('/faults', requirePermission('olt.write'), asyncHandler((req, res) => {
  requireFields(req.body, ['title']);
  const r = db.prepare(`INSERT INTO fiber_faults
    (tenant_id, onu_id, subscriber_id, title, severity, status, details, reported_at)
    VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`)
    .run(req.tenantId, req.body.onu_id ? intVal(req.body.onu_id, 'onu_id', { min: 1 }) : null,
      req.body.subscriber_id ? intVal(req.body.subscriber_id, 'subscriber_id', { min: 1 }) : null,
      strVal(req.body.title, 'title', { max: 200, required: true }),
      enumVal(req.body.severity, ['critical', 'major', 'minor'], 'severity', 'major'),
      strVal(req.body.details, 'details', { max: 2000 }), now());
  audit(req.user.id, 'olt.fault_create', 'fiber_fault', Number(r.lastInsertRowid), {}, req.ip);
  res.status(201).json({ fault: db.prepare('SELECT * FROM fiber_faults WHERE id = ?').get(Number(r.lastInsertRowid)) });
}));

oltRouter.post('/faults/:id/resolve', requirePermission('olt.write'), asyncHandler((req, res) => {
  const row = db.prepare(`SELECT * FROM fiber_faults WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!row) fail(404, 'Fault not found');
  db.prepare("UPDATE fiber_faults SET status='resolved', resolved_at=? WHERE id=?").run(now(), row.id);
  res.json({ ok: true });
}));
