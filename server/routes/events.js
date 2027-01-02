import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal } from '../lib/http.js';
import { tenantWhere, publicOrgInfo } from '../services/tenancy.js';

export const eventsRouter = Router();
export const publicStatusRouter = Router();

const TYPE = ['maintenance', 'outage', 'incident', 'upgrade'];
const SEVERITY = ['info', 'warning', 'critical'];
const STATUS = ['scheduled', 'active', 'resolved'];

const selectEvent = `SELECT e.*, n.short_name AS nas_short_name, u.full_name AS creator_name
  FROM network_events e LEFT JOIN nas_devices n ON n.id = e.nas_id LEFT JOIN users u ON u.id = e.created_by`;
const selectPublicEvent = `SELECT e.id, e.tenant_id, e.title, e.description, e.type, e.severity, e.nas_id,
    e.affected_area, e.starts_at, e.ends_at, e.status, e.created_at, e.updated_at, n.short_name AS nas_short_name
  FROM network_events e LEFT JOIN nas_devices n ON n.id = e.nas_id`;

eventsRouter.get('/', asyncHandler((req, res) => {
  const cond = [tenantWhere(req.tenantId, 'e')]; const params = [req.tenantId];
  if (req.query.status) { cond.push('e.status = ?'); params.push(enumVal(req.query.status, STATUS, 'status')); }
  if (req.query.type) { cond.push('e.type = ?'); params.push(enumVal(req.query.type, TYPE, 'type')); }
  const where = `WHERE ${cond.join(' AND ')}`;
  res.json({ data: db.prepare(`${selectEvent} ${where} ORDER BY e.starts_at DESC, e.id DESC LIMIT 200`).all(...params) });
}));

function validateNasId(nasId, tenantId) {
  if (!nasId) return null;
  const id = intVal(nasId, 'nas_id', { min: 1 });
  if (!db.prepare('SELECT id FROM nas_devices WHERE id = ? AND tenant_id = ?').get(id, tenantId)) fail(404, 'NAS device not found');
  return id;
}

eventsRouter.post('/', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const title = strVal(req.body.title, 'title', { max: 200, required: true });
  const ts = now();
  const r = db.prepare(`INSERT INTO network_events
    (tenant_id, title, description, type, severity, nas_id, affected_area, starts_at, ends_at, status, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    req.tenantId, title, strVal(req.body.description, 'description', { max: 5000 }),
    enumVal(req.body.type, TYPE, 'type', 'maintenance'),
    enumVal(req.body.severity, SEVERITY, 'severity', 'info'),
    validateNasId(req.body.nas_id, req.tenantId),
    strVal(req.body.affected_area, 'affected_area', { max: 120 }),
    strVal(req.body.starts_at, 'starts_at', { max: 30, required: true }),
    strVal(req.body.ends_at, 'ends_at', { max: 30 }) || null,
    enumVal(req.body.status, STATUS, 'status', 'scheduled'),
    req.user.id, ts, ts
  );
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'network_event.create', 'network_event', id, { title }, req.ip, req.tenantId);
  res.status(201).json({ event: db.prepare(`${selectEvent} WHERE e.id = ? AND ${tenantWhere(req.tenantId, 'e')}`).get(id, req.tenantId) });
}));

eventsRouter.put('/:id', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const e = db.prepare(`SELECT * FROM network_events WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!e) fail(404, 'Event not found');
  db.prepare(`UPDATE network_events SET title=?, description=?, type=?, severity=?, nas_id=?, affected_area=?,
    starts_at=?, ends_at=?, status=?, updated_at=? WHERE id=? AND ${tenantWhere(req.tenantId)}`).run(
    req.body.title !== undefined ? strVal(req.body.title, 'title', { max: 200, required: true }) : e.title,
    req.body.description !== undefined ? strVal(req.body.description, 'description', { max: 5000 }) : e.description,
    enumVal(req.body.type, TYPE, 'type', e.type),
    enumVal(req.body.severity, SEVERITY, 'severity', e.severity),
    req.body.nas_id !== undefined ? validateNasId(req.body.nas_id, req.tenantId) : e.nas_id,
    req.body.affected_area !== undefined ? strVal(req.body.affected_area, 'affected_area', { max: 120 }) : e.affected_area,
    req.body.starts_at !== undefined ? strVal(req.body.starts_at, 'starts_at', { max: 30, required: true }) : e.starts_at,
    req.body.ends_at !== undefined ? (strVal(req.body.ends_at, 'ends_at', { max: 30 }) || null) : e.ends_at,
    enumVal(req.body.status, STATUS, 'status', e.status), now(), id, req.tenantId
  );
  audit(req.user.id, 'network_event.update', 'network_event', id, {}, req.ip, req.tenantId);
  res.json({ event: db.prepare(`${selectEvent} WHERE e.id = ? AND ${tenantWhere(req.tenantId, 'e')}`).get(id, req.tenantId) });
}));

eventsRouter.delete('/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare(`SELECT id FROM network_events WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) fail(404, 'Event not found');
  db.prepare(`DELETE FROM network_events WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'network_event.delete', 'network_event', id, {}, req.ip);
  res.json({ ok: true });
}));

publicStatusRouter.get('/status', asyncHandler((req, res) => {
  // Public status is scoped to one organization; default tenant 1 unless a slug is supplied.
  let tenantId = 1;
  let tenant = null;
  if (req.query.tenant) {
    const slug = String(req.query.tenant).toLowerCase();
    tenant = db.prepare('SELECT id, status FROM tenants WHERE slug = ?').get(slug);
    if (!tenant || tenant.status !== 'active') return res.json({ org: publicOrgInfo(1), overall: 'operational', events: [] });
    tenantId = tenant.id;
  }
  const info = publicOrgInfo(tenantId);
  const org = { org_name: info.name, org_tagline: info.org_tagline, currency: info.currency, currency_symbol: info.currency_symbol };
  const events = db.prepare(`${selectPublicEvent}
    WHERE e.tenant_id = ? AND e.status IN ('active','scheduled','resolved') ORDER BY
      CASE e.status WHEN 'active' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, e.starts_at DESC LIMIT 30`).all(tenantId);
  res.json({ org, overall: events.some((e) => e.status === 'active' && e.severity !== 'info') ? 'degraded' : 'operational', events });
}));
