import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { asyncHandler, fail, requireFields, strVal, intVal, enumVal, boolVal, paginate } from '../lib/http.js';
import { requirePermission } from '../services/security.js';
import { tenantWhere } from '../services/tenancy.js';
import {
  sendTemplate, upsertTemplate, retryFailedMessages, channelEnabled, dispatchEvent,
} from '../services/communications.js';

export const communicationsRouter = Router();
communicationsRouter.use(requirePermission('communications.read'));

communicationsRouter.get('/overview', asyncHandler((req, res) => {
  const t = req.tenantId;
  const channels = ['sms', 'whatsapp', 'email', 'in_app'].map((channel) => ({
    channel, enabled: channelEnabled(channel),
    sent: db.prepare("SELECT COUNT(*) AS c FROM message_logs WHERE tenant_id = ? AND channel = ? AND status = 'sent'").get(t, channel).c,
    failed: db.prepare("SELECT COUNT(*) AS c FROM message_logs WHERE tenant_id = ? AND channel = ? AND status = 'failed'").get(t, channel).c,
  }));
  res.json({
    channels,
    templates: db.prepare('SELECT * FROM communication_templates ORDER BY key').all(),
    recent: db.prepare('SELECT * FROM message_logs WHERE tenant_id = ? ORDER BY id DESC LIMIT 50').all(t),
    stats: {
      total: db.prepare('SELECT COUNT(*) AS c FROM message_logs WHERE tenant_id = ?').get(t).c,
      sent: db.prepare("SELECT COUNT(*) AS c FROM message_logs WHERE tenant_id = ? AND status = 'sent'").get(t).c,
      failed: db.prepare("SELECT COUNT(*) AS c FROM message_logs WHERE tenant_id = ? AND status = 'failed'").get(t).c,
      skipped: db.prepare("SELECT COUNT(*) AS c FROM message_logs WHERE tenant_id = ? AND status = 'skipped'").get(t).c,
    },
  });
}));

communicationsRouter.get('/templates', (_req, res) => {
  res.json({ data: db.prepare('SELECT * FROM communication_templates ORDER BY key').all() });
});

communicationsRouter.put('/templates/:key', requirePermission('communications.write'), asyncHandler((req, res) => {
  const key = strVal(req.params.key, 'key', { max: 60, required: true });
  const existing = db.prepare('SELECT * FROM communication_templates WHERE key = ?').get(key);
  requireFields(req.body, ['subject', 'body']);
  const tpl = upsertTemplate(key, {
    channel: enumVal(req.body.channel ?? existing?.channel ?? 'sms', ['sms', 'whatsapp', 'email', 'in_app'], 'channel'),
    subject: strVal(req.body.subject, 'subject', { max: 200 }),
    body: strVal(req.body.body, 'body', { max: 4000, required: true }),
    enabled: req.body.enabled !== undefined ? boolVal(req.body.enabled) : true,
  });
  audit(req.user.id, 'comms.template_update', 'communication_template', key, {}, req.ip);
  res.json({ template: tpl });
}));

communicationsRouter.get('/messages', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const conds = [tenantWhere(req.tenantId, 'm')];
  const params = [req.tenantId];
  if (req.query.channel) { conds.push('m.channel = ?'); params.push(enumVal(req.query.channel, ['sms', 'whatsapp', 'email', 'in_app'], 'channel')); }
  if (req.query.status) { conds.push('m.status = ?'); params.push(enumVal(req.query.status, ['queued', 'sent', 'failed', 'skipped'], 'status')); }
  if (req.query.subscriber_id) { conds.push('m.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  const where = `WHERE ${conds.join(' AND ')}`;
  const total = db.prepare(`SELECT COUNT(*) AS c FROM message_logs m ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT m.*, s.account_no, s.full_name FROM message_logs m
    LEFT JOIN subscribers s ON s.id = m.subscriber_id ${where}
    ORDER BY m.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

communicationsRouter.post('/send', requirePermission('communications.write'), asyncHandler(async (req, res) => {
  requireFields(req.body, ['channel', 'destination', 'body']);
  const channel = enumVal(req.body.channel, ['sms', 'whatsapp', 'email', 'in_app'], 'channel');
  const subscriberId = req.body.subscriber_id ? intVal(req.body.subscriber_id, 'subscriber_id', { min: 1 }) : null;
  if (subscriberId && !db.prepare(`SELECT id FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(subscriberId, req.tenantId)) {
    fail(404, 'Subscriber not found');
  }
  const log = await sendTemplate({
    channel, template: strVal(req.body.template, 'template', { max: 60, def: 'general' }),
    tenantId: req.tenantId, subscriberId,
    destination: strVal(req.body.destination, 'destination', { max: 200, required: true }),
    subject: strVal(req.body.subject, 'subject', { max: 200 }),
    body: strVal(req.body.body, 'body', { max: 4000, required: true }),
    data: { org: db.prepare('SELECT brand_name, name FROM tenants WHERE id = ?').get(req.tenantId)?.brand_name },
    userId: req.user.id,
  });
  res.status(201).json({ message: log });
}));

communicationsRouter.post('/dispatch', requirePermission('communications.write'), asyncHandler(async (req, res) => {
  requireFields(req.body, ['event']);
  const results = await dispatchEvent(strVal(req.body.event, 'event', { max: 60, required: true }), {
    ...req.body, tenantId: req.tenantId,
  });
  res.json({ results: results.map((r) => r.status === 'fulfilled' ? r.value : { status: 'failed', error: r.reason?.message }) });
}));

communicationsRouter.post('/retry', requirePermission('communications.write'), asyncHandler(async (req, res) => {
  if (!req.isSuperAdmin && req.user.role !== 'admin') fail(403, 'Admin access required');
  res.json(await retryFailedMessages(intVal(req.body?.limit, 'limit', { min: 1, max: 100, def: 20 })));
}));
