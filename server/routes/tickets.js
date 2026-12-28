import { Router } from 'express';
import { db, now, audit, nextNumber } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import {
  asyncHandler, buildWhere, fail, paginate, intVal, strVal, enumVal, csvResponse,
} from '../lib/http.js';

export const ticketsRouter = Router();
ticketsRouter.use(authRequired);

const STATUS = ['open', 'in_progress', 'waiting', 'resolved', 'closed'];
const PRIORITY = ['low', 'medium', 'high', 'urgent'];
const CATEGORY = ['network', 'billing', 'installation', 'hardware', 'other'];

function fullTicket(id) {
  const t = db.prepare(`SELECT t.*, s.account_no, s.full_name AS subscriber_name,
      u1.full_name AS assignee_name, u2.full_name AS creator_name
      FROM tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id
      LEFT JOIN users u1 ON u1.id = t.assigned_to LEFT JOIN users u2 ON u2.id = t.created_by
      WHERE t.id = ?`).get(id);
  if (!t) return null;
  return { ...t, comments: db.prepare(`SELECT c.*, u.full_name AS author_name, u.role AS author_role
    FROM ticket_comments c LEFT JOIN users u ON u.id = c.user_id
    WHERE c.ticket_id = ? ORDER BY c.id`).all(id) };
}

ticketsRouter.get('/', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req);
  const conds = [];
  const params = [];
  if (req.query.status) { conds.push('t.status = ?'); params.push(enumVal(req.query.status, STATUS, 'status')); }
  if (req.query.priority) { conds.push('t.priority = ?'); params.push(enumVal(req.query.priority, PRIORITY, 'priority')); }
  if (req.query.category) { conds.push('t.category = ?'); params.push(enumVal(req.query.category, CATEGORY, 'category')); }
  if (req.query.subscriber_id) { conds.push('t.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.assigned_to) { conds.push('t.assigned_to = ?'); params.push(intVal(req.query.assigned_to, 'assigned_to', { min: 1 })); }
  if (req.query.search) {
    conds.push('(t.number LIKE ? OR t.title LIKE ? OR s.full_name LIKE ? OR s.account_no LIKE ?)');
    const q = `%${String(req.query.search).trim()}%`;
    params.push(q, q, q, q);
  }
  const where = buildWhere(conds, params);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT t.*, s.account_no, s.full_name AS subscriber_name,
                           u.full_name AS assignee_name FROM tickets t
                           LEFT JOIN subscribers s ON s.id = t.subscriber_id
                           LEFT JOIN users u ON u.id = t.assigned_to
                           ${where} ORDER BY t.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

ticketsRouter.get('/export.csv', asyncHandler((_req, res) => {
  const rows = db.prepare(`SELECT t.number, t.title, t.category, t.priority, t.status, t.created_at,
    t.due_at, s.account_no, s.full_name AS subscriber_name, u.full_name AS assignee_name FROM tickets t
    LEFT JOIN subscribers s ON s.id = t.subscriber_id LEFT JOIN users u ON u.id = t.assigned_to
    ORDER BY t.id DESC`).all();
  csvResponse(res, 'tickets.csv',
    ['Number', 'Title', 'Category', 'Priority', 'Status', 'Created', 'Due', 'Account', 'Subscriber', 'Assignee'],
    rows.map((r) => [r.number, r.title, r.category, r.priority, r.status, r.created_at, r.due_at || '',
      r.account_no || '', r.subscriber_name || '', r.assignee_name || '']));
}));

ticketsRouter.get('/:id', asyncHandler((req, res) => {
  const t = fullTicket(intVal(req.params.id, 'id', { min: 1, required: true }));
  if (!t) fail(404, 'Ticket not found');
  res.json({ ticket: t });
}));

ticketsRouter.post('/', asyncHandler((req, res) => {
  const title = strVal(req.body.title, 'title', { max: 200, required: true });
  const description = strVal(req.body.description, 'description', { max: 5000 });
  const subscriberId = req.body.subscriber_id ? intVal(req.body.subscriber_id, 'subscriber_id', { min: 1 }) : null;
  if (subscriberId && !db.prepare('SELECT id FROM subscribers WHERE id = ?').get(subscriberId)) fail(400, 'Subscriber not found');
  const priority = enumVal(req.body.priority, PRIORITY, 'priority', 'medium');
  const status = enumVal(req.body.status, STATUS, 'status', 'open');
  const category = enumVal(req.body.category, CATEGORY, 'category', 'network');
  const assignedTo = req.body.assigned_to ? intVal(req.body.assigned_to, 'assigned_to', { min: 1 }) : null;
  const dueAt = strVal(req.body.due_at, 'due_at', { max: 20 }) || null;
  const number = nextNumber('tickets', 'number', 'TKT');
  const ts = now();
  const r = db.prepare(`INSERT INTO tickets
    (number, subscriber_id, title, description, category, priority, status, assigned_to, created_by,
     due_at, resolved_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(number, subscriberId, title, description, category, priority, status, assignedTo, req.user.id,
      dueAt, ['resolved', 'closed'].includes(status) ? ts : null, ts, ts);
  const id = Number(r.lastInsertRowid);
  if (description) db.prepare('INSERT INTO ticket_comments (ticket_id, user_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(id, req.user.id, description, ts);
  audit(req.user.id, 'ticket.create', 'ticket', id, { number }, req.ip);
  res.status(201).json({ ticket: fullTicket(id) });
}));

ticketsRouter.put('/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
  if (!existing) fail(404, 'Ticket not found');
  const status = enumVal(req.body.status, STATUS, 'status', existing.status);
  const ts = now();
  db.prepare(`UPDATE tickets SET title=?, description=?, category=?, priority=?, status=?, assigned_to=?,
    due_at=?, resolved_at=?, updated_at=? WHERE id=?`)
    .run(strVal(req.body.title ?? existing.title, 'title', { max: 200, required: true }),
      strVal(req.body.description ?? existing.description, 'description', { max: 5000 }),
      enumVal(req.body.category, CATEGORY, 'category', existing.category),
      enumVal(req.body.priority, PRIORITY, 'priority', existing.priority),
      status,
      req.body.assigned_to !== undefined ? (intVal(req.body.assigned_to, 'assigned_to', { min: 1 }) || null) : existing.assigned_to,
      req.body.due_at !== undefined ? (strVal(req.body.due_at, 'due_at', { max: 20 }) || null) : existing.due_at,
      ['resolved', 'closed'].includes(status) ? (existing.resolved_at || ts) : null,
      ts, id);
  audit(req.user.id, 'ticket.update', 'ticket', id, { status }, req.ip);
  res.json({ ticket: fullTicket(id) });
}));

ticketsRouter.post('/:id/comments', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare('SELECT id FROM tickets WHERE id = ?').get(id)) fail(404, 'Ticket not found');
  const body = strVal(req.body.body, 'body', { max: 5000, required: true });
  db.prepare('INSERT INTO ticket_comments (ticket_id, user_id, body, created_at) VALUES (?, ?, ?, ?)')
    .run(id, req.user.id, body, now());
  db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(now(), id);
  audit(req.user.id, 'ticket.comment', 'ticket', id, {}, req.ip);
  res.status(201).json({ ticket: fullTicket(id) });
}));

ticketsRouter.delete('/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare('SELECT id FROM tickets WHERE id = ?').get(id)) fail(404, 'Ticket not found');
  db.prepare('DELETE FROM tickets WHERE id = ?').run(id);
  audit(req.user.id, 'ticket.delete', 'ticket', id, {}, req.ip);
  res.json({ ok: true });
}));
