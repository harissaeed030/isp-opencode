import crypto from 'node:crypto';
import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, paginate, csvResponse } from '../lib/http.js';
import { tenantWhere } from '../services/tenancy.js';

export const vouchersRouter = Router();

const genCode = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  const part = (i) => Array.from(bytes.subarray(i, i + 4), (b) => chars[b % chars.length]).join('');
  return `VCH-${part(0)}-${part(4)}`;
};

vouchersRouter.get('/', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = [tenantWhere(req.tenantId, 'v')]; const params = [req.tenantId];
  if (req.query.status) { cond.push('v.status = ?'); params.push(enumVal(req.query.status, ['active', 'used', 'revoked', 'expired'], 'status')); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT v.*, p.name AS plan_name, p.code AS plan_code, p.download_mbps, p.upload_mbps
    FROM vouchers v LEFT JOIN plans p ON p.id = v.plan_id ${where} ORDER BY v.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM vouchers v ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

vouchersRouter.post('/generate', requireRoles('admin', 'billing', 'support'), asyncHandler((req, res) => {
  const count = intVal(req.body.count, 'count', { min: 1, max: 100, def: 1 });
  const duration = intVal(req.body.duration_minutes, 'duration_minutes', { min: 5, max: 43200, def: 1440 });
  const maxSessions = intVal(req.body.max_sessions, 'max_sessions', { min: 1, max: 100, def: 1 });
  const planId = req.body.plan_id ? intVal(req.body.plan_id, 'plan_id', { min: 1 }) : null;
  if (planId && !db.prepare(`SELECT id FROM plans WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(planId, req.tenantId)) fail(400, 'Plan not found');
  const expiresAt = strVal(req.body.expires_at, 'expires_at', { max: 30 }) || null;
  const notes = strVal(req.body.notes, 'notes', { max: 500 });
  const ts = now();
  const created = [];
  for (let i = 0; i < count; i++) {
    let code;
    for (let attempt = 0; attempt < 10; attempt++) {
      code = genCode();
      if (!db.prepare('SELECT id FROM vouchers WHERE code = ?').get(code)) break;
    }
    const r = db.prepare(`INSERT INTO vouchers (tenant_id, code, plan_id, duration_minutes, max_sessions, expires_at, notes, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(req.tenantId, code, planId, duration, maxSessions, expiresAt, notes, ts);
    created.push(Number(r.lastInsertRowid));
  }
  audit(req.user.id, 'voucher.generate', 'voucher', '', { count, duration_minutes: duration }, req.ip, req.tenantId);
  res.status(201).json({ created: created.length, ids: created, vouchers: db.prepare(`SELECT * FROM vouchers WHERE id IN (${created.map(() => '?').join(',')})`).all(...created) });
}));

vouchersRouter.post('/:id/revoke', requireRoles('admin', 'billing', 'support'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const v = db.prepare(`SELECT * FROM vouchers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!v) fail(404, 'Voucher not found');
  db.prepare(`UPDATE vouchers SET status = 'revoked' WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'voucher.revoke', 'voucher', id, { code: v.code }, req.ip);
  res.json({ ok: true });
}));

vouchersRouter.delete('/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare(`SELECT id FROM vouchers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) fail(404, 'Voucher not found');
  db.prepare(`DELETE FROM vouchers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'voucher.delete', 'voucher', id, {}, req.ip);
  res.json({ ok: true });
}));

vouchersRouter.get('/export.csv', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT v.*, p.code AS plan_code FROM vouchers v LEFT JOIN plans p ON p.id = v.plan_id
    WHERE ${tenantWhere(req.tenantId, 'v')} ORDER BY v.id`).all(req.tenantId);
  csvResponse(res, 'vouchers.csv',
    ['code', 'plan_code', 'duration_minutes', 'max_sessions', 'used_count', 'status', 'expires_at'],
    rows.map((r) => [r.code, r.plan_code || '', r.duration_minutes, r.max_sessions, r.used_count, r.status, r.expires_at || '']));
}));
