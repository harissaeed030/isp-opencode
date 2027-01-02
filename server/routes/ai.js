import { Router } from 'express';
import { asyncHandler, fail, intVal, strVal } from '../lib/http.js';
import { authRequired, requireRoles } from '../auth.js';
import { requirePermission } from '../services/security.js';
import {
  listAgents, runAgent, listRuns, getRun, listToolLogs, listInsights, refreshInsights,
  forecastRevenue, forecastBandwidth, forecastInventory, churnRisk, getUsage, aiHealth,
} from '../services/ai/index.js';

export const aiRouter = Router();
aiRouter.use(authRequired);

aiRouter.get('/health', asyncHandler((req, res) => {
  res.json(aiHealth(req.tenantId));
}));

aiRouter.get('/agents', asyncHandler((req, res) => {
  res.json({ data: listAgents() });
}));

aiRouter.post('/agents/:id/run', requirePermission('ai.use'), asyncHandler(async (req, res) => {
  const agentId = strVal(req.params.id, 'id', { max: 40, required: true });
  const prompt = strVal(req.body?.prompt, 'prompt', { max: 4000 });
  const run = await runAgent({ agentId, prompt, user: req.user, tenantId: req.tenantId, ip: req.ip });
  res.status(201).json({ run });
}));

aiRouter.get('/runs', asyncHandler((req, res) => {
  const limit = Math.min(100, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: 25 })));
  const offset = Math.max(0, intVal(req.query.offset, 'offset', { min: 0, def: 0 }));
  const agent = strVal(req.query.agent, 'agent', { max: 40 });
  const result = listRuns(req.tenantId, { limit, offset, agent });
  res.json({ ...result, limit, offset });
}));

aiRouter.get('/runs/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const run = getRun(req.tenantId, id);
  if (!run) fail(404, 'AI run not found');
  res.json({ run });
}));

aiRouter.get('/tool-logs', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const limit = Math.min(200, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: 50 })));
  res.json({ data: listToolLogs(req.tenantId, { limit }) });
}));

aiRouter.get('/insights', asyncHandler((req, res) => {
  const limit = Math.min(200, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: 50 })));
  const kind = strVal(req.query.kind, 'kind', { max: 40 });
  res.json({ data: listInsights(req.tenantId, { kind, limit }) });
}));

aiRouter.post('/insights/refresh', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  res.status(201).json(refreshInsights(req.tenantId));
}));

aiRouter.get('/forecast/revenue', asyncHandler((req, res) => {
  const months = Math.min(24, Math.max(2, intVal(req.query.months, 'months', { min: 2, def: 6 })));
  const horizon = Math.min(12, Math.max(1, intVal(req.query.horizon, 'horizon', { min: 1, def: 3 })));
  res.json(forecastRevenue(req.tenantId, { months, horizon }));
}));

aiRouter.get('/forecast/bandwidth', asyncHandler((req, res) => {
  const days = Math.min(60, Math.max(2, intVal(req.query.days, 'days', { min: 2, def: 14 })));
  const horizon = Math.min(30, Math.max(1, intVal(req.query.horizon, 'horizon', { min: 1, def: 7 })));
  res.json(forecastBandwidth(req.tenantId, { days, horizon }));
}));

aiRouter.get('/forecast/inventory', asyncHandler((req, res) => {
  res.json(forecastInventory(req.tenantId));
}));

aiRouter.get('/churn', asyncHandler((req, res) => {
  const limit = Math.min(200, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: 25 })));
  res.json(churnRisk(req.tenantId, { limit }));
}));

aiRouter.get('/budget', asyncHandler((req, res) => {
  res.json(getUsage(req.tenantId));
}));
