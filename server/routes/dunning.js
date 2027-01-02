import { Router } from 'express';
import { db, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, intVal, paginate } from '../lib/http.js';
import { runDunning } from '../services/dunning.js';
import { tenantWhere } from '../services/tenancy.js';

export const dunningRouter = Router();

dunningRouter.get('/notifications', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 25);
  const cond = [tenantWhere(req.tenantId, 'n')]; const params = [req.tenantId];
  if (req.query.subscriber_id) { cond.push('n.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.template) { cond.push('n.template = ?'); params.push(String(req.query.template)); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT n.*, s.account_no, s.full_name, i.number AS invoice_number
    FROM notifications n JOIN subscribers s ON s.id = n.subscriber_id LEFT JOIN invoices i ON i.id = n.invoice_id
    ${where} ORDER BY n.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM notifications n ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

dunningRouter.post('/dunning/run', requireRoles('admin', 'billing'), asyncHandler((req, res) => {
  const dryRun = req.body.dry_run === true;
  const result = runDunning({ userId: req.user.id, dryRun, disconnect: null, tenantId: req.tenantId });
  if (!dryRun) audit(req.user.id, 'dunning.run', 'system', '', result, req.ip, req.tenantId);
  res.json(result);
}));
