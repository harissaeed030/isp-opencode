import { Router } from 'express';
import { db, now, audit, uid, getSettings } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import {
  asyncHandler, buildWhere, fail, paginate, intVal, strVal, enumVal, csvResponse,
} from '../lib/http.js';
import { generateClientsConf, generateUsersFile } from '../services/radius.js';
import { tenantWhere } from '../services/tenancy.js';

export const networkRouter = Router();
networkRouter.use(authRequired);

const NAS_STATUS = ['active', 'maintenance', 'offline'];
const NAS_TYPES = ['bras', 'olt', 'router', 'switch', 'other'];

function parseNas(body, existing = null) {
  const d = existing || {};
  return {
    name: strVal(body.name ?? d.name, 'name', { max: 120, required: true }),
    short_name: strVal(body.short_name ?? d.short_name, 'short_name', { max: 40, required: true }),
    ip_address: strVal(body.ip_address ?? d.ip_address, 'ip_address', { max: 50, required: true }),
    vendor: strVal(body.vendor ?? d.vendor, 'vendor', { max: 80, def: 'Generic' }),
    model: strVal(body.model ?? d.model, 'model', { max: 80 }),
    type: enumVal(body.type, NAS_TYPES, 'type', d.type || 'bras'),
    radius_secret: strVal(body.radius_secret ?? d.radius_secret, 'radius_secret', { max: 120, required: true }),
    coa_port: intVal(body.coa_port ?? d.coa_port, 'coa_port', { min: 1, max: 65535, def: 3799 }),
    location: strVal(body.location ?? d.location, 'location', { max: 120 }),
    status: enumVal(body.status, NAS_STATUS, 'status', d.status || 'active'),
  };
}

// NAS devices — radius secrets are never returned over JSON.
function publicNas(row) {
  if (!row) return row;
  const { radius_secret, ...rest } = row;
  return { ...rest, radius_secret_configured: Boolean(radius_secret) };
}

networkRouter.get('/nas', asyncHandler((req, res) => {
  const t = req.tenantId;
  const rows = db.prepare(`SELECT n.*,
    (SELECT COUNT(*) FROM subscribers s WHERE s.nas_id = n.id) AS subscriber_count,
    (SELECT COUNT(*) FROM radius_sessions rs WHERE rs.nas_id = n.id AND rs.status = 'active') AS active_sessions
    FROM nas_devices n WHERE ${tenantWhere(t, 'n')} ORDER BY n.id`).all(t).map(publicNas);
  res.json({ data: rows });
}));

networkRouter.get('/nas/:id/config', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const nas = db.prepare(`SELECT * FROM nas_devices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!nas) fail(404, 'NAS device not found');
  const config = `client ${nas.short_name} {\n  ipaddr = ${nas.ip_address}\n  secret = ${nas.radius_secret}\n  coa_port = ${nas.coa_port}\n  nastype = ${nas.vendor}\n}\n`;
  res.json({ config });
}));

networkRouter.post('/nas', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const v = parseNas(req.body);
  if (db.prepare('SELECT id FROM nas_devices WHERE short_name = ?').get(v.short_name)) fail(409, 'NAS short name already exists');
  const r = db.prepare(`INSERT INTO nas_devices (tenant_id, name, short_name, ip_address, vendor, model, type, radius_secret,
    coa_port, location, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.tenantId, v.name, v.short_name, v.ip_address, v.vendor, v.model, v.type, v.radius_secret, v.coa_port, v.location, v.status, now());
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'nas.create', 'nas', id, { short_name: v.short_name }, req.ip, req.tenantId);
  res.status(201).json({ nas: publicNas(db.prepare(`SELECT * FROM nas_devices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) });
}));

networkRouter.put('/nas/:id', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT * FROM nas_devices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'NAS device not found');
  const v = parseNas(req.body, existing);
  if (db.prepare('SELECT id FROM nas_devices WHERE short_name = ? AND id != ?').get(v.short_name, id)) fail(409, 'NAS short name already exists');
  db.prepare(`UPDATE nas_devices SET name=?, short_name=?, ip_address=?, vendor=?, model=?, type=?, radius_secret=?,
    coa_port=?, location=?, status=? WHERE id=? AND ${tenantWhere(req.tenantId)}`)
    .run(v.name, v.short_name, v.ip_address, v.vendor, v.model, v.type, v.radius_secret, v.coa_port, v.location, v.status, id, req.tenantId);
  audit(req.user.id, 'nas.update', 'nas', id, {}, req.ip, req.tenantId);
  res.json({ nas: publicNas(db.prepare(`SELECT * FROM nas_devices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) });
}));

networkRouter.delete('/nas/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare(`SELECT id FROM nas_devices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) fail(404, 'NAS device not found');
  db.prepare(`DELETE FROM nas_devices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'nas.delete', 'nas', id, {}, req.ip, req.tenantId);
  res.json({ ok: true });
}));

// RADIUS sessions
networkRouter.get('/sessions', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req);
  const conds = [tenantWhere(req.tenantId, 'rs')];
  const params = [req.tenantId];
  if (req.query.status) { conds.push('rs.status = ?'); params.push(enumVal(req.query.status, ['active', 'stopped'], 'status')); }
  if (req.query.nas_id) { conds.push('rs.nas_id = ?'); params.push(intVal(req.query.nas_id, 'nas_id', { min: 1 })); }
  if (req.query.subscriber_id) { conds.push('rs.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.search) {
    conds.push('(rs.username LIKE ? OR rs.session_id LIKE ? OR rs.framed_ip_address LIKE ? OR s.full_name LIKE ?)');
    const q = `%${String(req.query.search).trim()}%`;
    params.push(q, q, q, q);
  }
  const where = `WHERE ${conds.join(' AND ')}`;
  const total = db.prepare(`SELECT COUNT(*) AS c FROM radius_sessions rs LEFT JOIN subscribers s ON s.id = rs.subscriber_id ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT rs.*, s.account_no, s.full_name, n.short_name AS nas_short_name, n.name AS nas_name
                           FROM radius_sessions rs LEFT JOIN subscribers s ON s.id = rs.subscriber_id
                           LEFT JOIN nas_devices n ON n.id = rs.nas_id ${where}
                           ORDER BY rs.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const agg = db.prepare(`SELECT COALESCE(SUM(input_octets), 0) AS rx, COALESCE(SUM(output_octets), 0) AS tx
                          FROM radius_sessions rs ${where}`).get(...params);
  res.json({
    data: rows, total, page, limit, pages: Math.ceil(total / limit),
    total_gb: Math.round((agg.rx + agg.tx) / 1024 ** 3 * 100) / 100,
  });
}));

networkRouter.get('/sessions/export.csv', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT rs.session_id, rs.username, rs.status, rs.start_time, rs.stop_time,
    rs.duration_sec, rs.input_octets, rs.output_octets, rs.framed_ip_address, n.short_name, s.account_no
    FROM radius_sessions rs LEFT JOIN nas_devices n ON n.id = rs.nas_id LEFT JOIN subscribers s ON s.id = rs.subscriber_id
    WHERE ${tenantWhere(req.tenantId, 'rs')} ORDER BY rs.id DESC`).all(req.tenantId);
  csvResponse(res, 'radius-sessions.csv',
    ['Session ID', 'Username', 'Status', 'Start', 'Stop', 'Duration (s)', 'Upload GB', 'Download GB', 'IP', 'NAS', 'Account'],
    rows.map((r) => [r.session_id, r.username, r.status, r.start_time, r.stop_time || '', r.duration_sec,
      (r.input_octets / 1024 ** 3).toFixed(3), (r.output_octets / 1024 ** 3).toFixed(3), r.framed_ip_address, r.short_name || '', r.account_no || '']));
}));

networkRouter.post('/sessions/:id/disconnect', requireRoles('admin', 'technician'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const s = db.prepare(`SELECT * FROM radius_sessions WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!s) fail(404, 'Session not found');
  if (s.status !== 'active') fail(400, 'Session is already stopped');
  db.prepare(`UPDATE radius_sessions SET status = 'stopped', stop_time = ?, terminate_cause = 'Admin-Reset' WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .run(now(), id, req.tenantId);
  audit(req.user.id, 'session.disconnect', 'session', s.session_id, { username: s.username }, req.ip, req.tenantId);
  res.json({ ok: true });
}));

networkRouter.post('/sessions/simulate', requireRoles('admin', 'technician'), asyncHandler((req, res) => {
  const subscriberId = intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true });
  const sub = db.prepare(`SELECT * FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(subscriberId, req.tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  const sid = `SIM-${uid().toUpperCase()}`;
  const ts = now();
  const rx = Math.floor(Math.random() * 2 * 1024 ** 3);
  const tx = Math.floor(Math.random() * 8 * 1024 ** 3);
  db.prepare(`INSERT INTO radius_sessions (tenant_id, session_id, subscriber_id, nas_id, username, calling_station_id,
    framed_ip_address, nas_port, start_time, update_time, input_octets, output_octets, input_packets,
    output_packets, duration_sec, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active')`)
    .run(req.tenantId, sid, sub.id, sub.nas_id, sub.pppoe_username, sub.mac_address || '',
      sub.static_ip || `100.64.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`,
      Math.floor(Math.random() * 2000) + 1, ts, ts, rx, tx, Math.floor(rx / 900), Math.floor(tx / 900));
  audit(req.user.id, 'session.simulate', 'session', sid, { subscriber_id: sub.id }, req.ip, req.tenantId);
  res.status(201).json({ session: db.prepare('SELECT * FROM radius_sessions WHERE session_id = ?').get(sid) });
}));

// RADIUS config & status
networkRouter.get('/radius/status', asyncHandler((req, res) => {
  const settings = getSettings();
  const t = req.tenantId;
  res.json({
    enabled: settings.radius_enabled === 'true',
    auth_port: Number(settings.radius_auth_port),
    acct_port: Number(settings.radius_acct_port),
    bind_host: settings.radius_bind_host,
    active_sessions: db.prepare(`SELECT COUNT(*) AS c FROM radius_sessions WHERE status = 'active' AND ${tenantWhere(t)}`).get(t).c,
    total_sessions: db.prepare(`SELECT COUNT(*) AS c FROM radius_sessions WHERE ${tenantWhere(t)}`).get(t).c,
    nas_count: db.prepare(`SELECT COUNT(*) AS c FROM nas_devices WHERE status = ? AND ${tenantWhere(t)}`).get('active', t).c,
  });
}));

networkRouter.get('/radius/config/:file', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const file = String(req.params.file);
  if (file !== 'clients.conf' && file !== 'users') fail(404, 'Unknown config file');
  const content = file === 'clients.conf' ? generateClientsConf(req.tenantId) : generateUsersFile(req.tenantId);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
  res.send(content);
}));
