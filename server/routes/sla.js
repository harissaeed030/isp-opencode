import { Router } from 'express';
import { authRequired, requireRoles } from '../auth.js';
import { asyncHandler, fail, strVal } from '../lib/http.js';
import {
  createSlaPolicy, listSlaPolicies, getSlaReport, calculateSlaCredits,
  applySlaCredits, listSlaCredits,
} from '../services/sla.js';

export const slaRouter = Router();
slaRouter.use(authRequired);

slaRouter.get('/policies', asyncHandler((req, res) => {
  res.json({ data: listSlaPolicies(req.tenantId) });
}));

slaRouter.post('/policies', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const policy = createSlaPolicy(req.tenantId, req.body, req.user.id);
  res.status(201).json({ policy });
}));

slaRouter.get('/report', asyncHandler((req, res) => {
  const from = strVal(req.query.from, 'from', { max: 40 });
  const to = strVal(req.query.to, 'to', { max: 40 });
  res.json(getSlaReport(req.tenantId, { from, to }));
}));

slaRouter.get('/credits', asyncHandler((req, res) => {
  const from = strVal(req.query.from, 'from', { max: 40 });
  const to = strVal(req.query.to, 'to', { max: 40 });
  res.json(calculateSlaCredits(req.tenantId, { from, to }));
}));

slaRouter.post('/credits/apply', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const result = applySlaCredits(req.tenantId, req.user.id);
  res.json(result);
}));

slaRouter.get('/credit-log', asyncHandler((req, res) => {
  res.json({ data: listSlaCredits(req.tenantId) });
}));
