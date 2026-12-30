import { Router } from 'express';
import { authRequired, requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, boolVal } from '../lib/http.js';
import { tenantWhere } from '../services/tenancy.js';
import {
  getAnomalyScores, recordAnomalyEvent, listAnomalyEvents,
  acknowledgeAnomaly, getAnomalySettings, setAnomalySettings,
} from '../services/anomaly.js';

export const anomalyRouter = Router();
anomalyRouter.use(authRequired);

anomalyRouter.get('/scores', asyncHandler((req, res) => {
  const period = strVal(req.query.period, 'period', { max: 7 }) || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(period)) fail(400, 'period must be YYYY-MM');
  const result = getAnomalyScores(req.tenantId, period);
  res.json(result);
}));

// Run detection (same as scores but semantically an action; records critical events)
anomalyRouter.post('/scores', asyncHandler((req, res) => {
  const period = strVal(req.body?.period, 'period', { max: 7 }) || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(period)) fail(400, 'period must be YYYY-MM');
  const result = getAnomalyScores(req.tenantId, period);
  // Auto-record critical anomalies
  for (const a of result.anomalies.filter((x) => x.severity === 'critical')) {
    recordAnomalyEvent({ tenantId: req.tenantId, subscriberId: a.subscriber_id, severity: a.severity, reason: a.reason, zScore: a.z_score, usedGb: a.used_gb });
  }
  res.json(result);
}));

anomalyRouter.get('/events', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const severity = strVal(req.query.severity, 'severity', { max: 20 });
  const result = listAnomalyEvents(req.tenantId, { limit, offset, severity });
  res.json({ data: result.data, total: result.total, page, limit, pages: Math.ceil(result.total / limit) });
}));

anomalyRouter.post('/events/:id/acknowledge', requireRoles('admin', 'support', 'super_admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  acknowledgeAnomaly(req.tenantId, id, req.user.id);
  res.json({ ok: true });
}));

anomalyRouter.get('/settings', asyncHandler((req, res) => {
  res.json(getAnomalySettings());
}));

anomalyRouter.put('/settings', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const result = setAnomalySettings(req.body || {});
  res.json(result);
}));

function paginate(req, defaultLimit = 25, maxLimit = 200) {
  const page = Math.max(1, intVal(req.query.page, 'page', { min: 1, def: 1 }));
  const limit = Math.min(maxLimit, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: defaultLimit })));
  return { page, limit, offset: (page - 1) * limit };
}
