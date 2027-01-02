import { Router } from 'express';
import { db, audit } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, boolVal, csvResponse } from '../lib/http.js';
import { getQuotaRows, evaluateQuotas, setQuotaOverride, currentPeriod } from '../services/quotas.js';
import { tenantWhere } from '../services/tenancy.js';

export const quotasRouter = Router();
quotasRouter.use(authRequired);

quotasRouter.get('/', asyncHandler((req, res) => {
  const period = strVal(req.query.period, 'period', { max: 7 }) || currentPeriod();
  if (!/^\d{4}-\d{2}$/.test(period)) fail(400, 'period must be YYYY-MM');
  const { rows, summary, alerts } = getQuotaRows({
    period,
    tenantId: req.tenantId,
    status: strVal(req.query.status, 'status', { max: 20 }) || '',
    search: strVal(req.query.search, 'search', { max: 100 }) || '',
  });
  res.json({ data: rows, summary, alerts, period });
}));

quotasRouter.get('/export.csv', asyncHandler((req, res) => {
  const period = strVal(req.query.period, 'period', { max: 7 }) || currentPeriod();
  if (!/^\d{4}-\d{2}$/.test(period)) fail(400, 'period must be YYYY-MM');
  const { rows } = getQuotaRows({ period, tenantId: req.tenantId });
  csvResponse(res, `fup-usage-${period}.csv`,
    ['Account', 'Subscriber', 'Plan', 'Cap (GB)', 'Used (GB)', 'Download (GB)', 'Upload (GB)', 'Usage %', 'Sessions', 'State', 'Throttled'],
    rows.map((r) => [r.account_no, r.full_name, r.plan_name || '', r.cap_gb, r.used_gb, r.down_gb,
      r.up_gb, r.pct, r.session_count, r.state, r.throttled ? 'yes' : 'no']));
}));

quotasRouter.post('/evaluate', requireRoles('admin', 'billing'), asyncHandler((req, res) => {
  const period = strVal(req.body?.period, 'period', { max: 7 }) || currentPeriod();
  if (!/^\d{4}-\d{2}$/.test(period)) fail(400, 'period must be YYYY-MM');
  const apply = boolVal(req.body?.apply, 0) === 1;
  const result = evaluateQuotas({ period, apply, userId: req.user.id, tenantId: req.tenantId });
  res.json(result);
}));

quotasRouter.put('/override/:subscriberId', requireRoles('admin'), asyncHandler((req, res) => {
  const subscriberId = intVal(req.params.subscriberId, 'subscriberId', { min: 1, required: true });
  if (!db.prepare(`SELECT id FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(subscriberId, req.tenantId)) fail(404, 'Subscriber not found');
  let capGb = null;
  if (req.body.cap_gb !== undefined && req.body.cap_gb !== null && req.body.cap_gb !== '') {
    capGb = Number(req.body.cap_gb);
    if (!Number.isFinite(capGb) || capGb < 0 || capGb > 100000) fail(400, 'cap_gb must be between 0 and 100000');
  }
  setQuotaOverride({
    subscriberId, capGb, tenantId: req.tenantId,
    throttled: boolVal(req.body.throttled, 0) === 1,
    reason: strVal(req.body.reason, 'reason', { max: 300 }),
    userId: req.user.id,
  });
  res.json({ ok: true });
}));

quotasRouter.delete('/override/:subscriberId', requireRoles('admin'), asyncHandler((req, res) => {
  const subscriberId = intVal(req.params.subscriberId, 'subscriberId', { min: 1, required: true });
  if (!db.prepare(`SELECT id FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(subscriberId, req.tenantId)) fail(404, 'Subscriber not found');
  db.prepare(`DELETE FROM quota_overrides WHERE subscriber_id = ? AND ${tenantWhere(req.tenantId)}`).run(subscriberId, req.tenantId);
  audit(req.user.id, 'fup.override_clear', 'subscriber', subscriberId, {}, req.ip, req.tenantId);
  res.json({ ok: true });
}));
