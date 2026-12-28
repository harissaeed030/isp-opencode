import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, buildWhere, paginate } from '../lib/http.js';
import { createNotification, NOTIFICATION_TEMPLATES } from '../services/notifications.js';

export const announcementsRouter = Router();
announcementsRouter.use(authRequired);

const VALID_STATUSES = ['active', 'suspended', 'pending', 'expired'];

function parseSegment(raw) {
  let s = raw || {};
  if (typeof s === 'string') {
    try { s = JSON.parse(s); } catch { fail(400, 'segment must be valid JSON'); }
  }
  if (typeof s !== 'object' || Array.isArray(s)) fail(400, 'segment must be an object');
  return s;
}

export function matchSubscribers(segment = {}) {
  const s = parseSegment(segment);
  const conds = []; const params = [];
  if (s.status && s.status !== 'all') {
    conds.push('s.status = ?'); params.push(enumVal(s.status, VALID_STATUSES, 'segment.status'));
  }
  if (s.plan_id) { conds.push('s.plan_id = ?'); params.push(intVal(s.plan_id, 'segment.plan_id', { min: 1 })); }
  if (s.nas_id) { conds.push('s.nas_id = ?'); params.push(intVal(s.nas_id, 'segment.nas_id', { min: 1 })); }
  if (s.city) { conds.push('LOWER(s.city) = LOWER(?)'); params.push(strVal(s.city, 'segment.city', { max: 100 })); }
  const where = buildWhere(conds, params);
  return db.prepare(`SELECT s.id, s.account_no, s.full_name, s.email, s.phone, s.city, s.status
    FROM subscribers s ${where} ORDER BY s.id`).all(...params);
}

announcementsRouter.post('/preview', asyncHandler((req, res) => {
  const recipients = matchSubscribers(req.body?.segment);
  const byStatus = recipients.reduce((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {});
  res.json({ recipient_count: recipients.length, by_status: byStatus, sample: recipients.slice(0, 10) });
}));

announcementsRouter.get('/', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req);
  const total = db.prepare('SELECT COUNT(*) AS c FROM announcements').get().c;
  const data = db.prepare(`SELECT a.*, u.full_name AS author_name FROM announcements a
    LEFT JOIN users u ON u.id = a.created_by ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(limit, offset);
  res.json({ data: data.map((r) => ({ ...r, segment: safeJson(r.segment) })), total, page, limit, pages: Math.ceil(total / limit) });
}));

function safeJson(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

announcementsRouter.post('/', requireRoles('admin', 'billing', 'support'), asyncHandler((req, res) => {
  const subject = strVal(req.body.subject, 'subject', { max: 200, required: true });
  const body = strVal(req.body.body, 'body', { max: 5000, required: true });
  const template = enumVal(req.body.template, NOTIFICATION_TEMPLATES, 'template', 'announcement');
  const segment = parseSegment(req.body.segment);
  const recipients = matchSubscribers(segment);
  if (!recipients.length) fail(400, 'No subscribers match the selected audience');
  if (recipients.length > 5000) fail(400, 'Audience too large (max 5000 recipients per broadcast)');
  const ts = now();
  const segmentJson = JSON.stringify(segment);
  const r = db.prepare(`INSERT INTO announcements (subject, body, template, segment, recipient_count, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(subject, body, template, segmentJson, recipients.length, req.user.id, ts);
  const id = Number(r.lastInsertRowid);
  const insert = db.prepare(`INSERT INTO notifications
    (subscriber_id, invoice_id, channel, template, subject, body, status, created_at, sent_at)
    VALUES (?, NULL, 'in_app', ?, ?, ?, 'sent', ?, ?)`);
  for (const sub of recipients) insert.run(sub.id, template, subject, body, ts, ts);
  audit(req.user.id, 'announcement.send', 'announcement', id, {
    subject, template, segment, recipient_count: recipients.length,
  }, req.ip);
  res.status(201).json({
    announcement: db.prepare('SELECT * FROM announcements WHERE id = ?').get(id),
    recipient_count: recipients.length,
  });
}));

announcementsRouter.delete('/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const row = db.prepare('SELECT id, subject FROM announcements WHERE id = ?').get(id);
  if (!row) fail(404, 'Announcement not found');
  db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
  audit(req.user.id, 'announcement.delete', 'announcement', id, { subject: row.subject }, req.ip);
  res.json({ ok: true });
}));
