import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { asyncHandler, fail, strVal, intVal, boolVal, enumVal, requireFields } from '../lib/http.js';
import { requirePermission } from '../services/security.js';
import { tenantWhere } from '../services/tenancy.js';
import { encryptSecret } from '../services/crypto.js';
import {
  publicRouter, getRouter, testRouterConnection, syncRouter, getRouterHealth,
  provisionSubscriber, setSubscriberState, backupRouter,
} from '../services/mikrotik.js';

export const mikrotikRouter = Router();
mikrotikRouter.use(requirePermission('mikrotik.read'));

mikrotikRouter.get('/routers', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT * FROM mikrotik_routers WHERE ${tenantWhere(req.tenantId)} ORDER BY id DESC`).all(req.tenantId);
  res.json({ data: rows.map(publicRouter) });
}));

mikrotikRouter.post('/routers', requirePermission('mikrotik.write'), asyncHandler((req, res) => {
  requireFields(req.body, ['name', 'host', 'username', 'password']);
  const tenantId = req.tenantId;
  const name = strVal(req.body.name, 'name', { max: 120, required: true });
  const host = strVal(req.body.host, 'host', { max: 255, required: true });
  if (!/^[a-zA-Z0-9.\-:]+$/.test(host)) fail(400, 'Invalid router host');
  const r = db.prepare(`INSERT INTO mikrotik_routers
    (tenant_id, name, host, api_port, username, secret_enc, use_tls, nas_id, branch_id, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unknown', ?, ?)`)
    .run(tenantId, name, host, intVal(req.body.api_port, 'api_port', { min: 1, max: 65535, def: 8728 }),
      strVal(req.body.username, 'username', { max: 100, required: true }),
      encryptSecret(String(req.body.password)), boolVal(req.body.use_tls, 0),
      req.body.nas_id ? intVal(req.body.nas_id, 'nas_id', { min: 1 }) : null,
      req.body.branch_id ? intVal(req.body.branch_id, 'branch_id', { min: 1 }) : null,
      now(), now());
  audit(req.user.id, 'mikrotik.router_create', 'mikrotik_router', Number(r.lastInsertRowid), { name, host }, req.ip);
  res.status(201).json({ router: publicRouter(getRouter(Number(r.lastInsertRowid), tenantId)) });
}));

mikrotikRouter.put('/routers/:id', requirePermission('mikrotik.write'), asyncHandler((req, res) => {
  const router = getRouter(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  db.prepare(`UPDATE mikrotik_routers SET name = ?, host = ?, api_port = ?, username = ?, secret_enc = ?,
    use_tls = ?, nas_id = ?, branch_id = ?, updated_at = ? WHERE id = ?`)
    .run(strVal(req.body.name ?? router.name, 'name', { max: 120 }),
      strVal(req.body.host ?? router.host, 'host', { max: 255 }),
      intVal(req.body.api_port ?? router.api_port, 'api_port', { min: 1, max: 65535 }),
      strVal(req.body.username ?? router.username, 'username', { max: 100 }),
      req.body.password ? encryptSecret(String(req.body.password)) : router.secret_enc,
      req.body.use_tls !== undefined ? boolVal(req.body.use_tls) : router.use_tls,
      req.body.nas_id !== undefined ? (req.body.nas_id ? intVal(req.body.nas_id, 'nas_id', { min: 1 }) : null) : router.nas_id,
      req.body.branch_id !== undefined ? (req.body.branch_id ? intVal(req.body.branch_id, 'branch_id', { min: 1 }) : null) : router.branch_id,
      now(), router.id);
  audit(req.user.id, 'mikrotik.router_update', 'mikrotik_router', router.id, {}, req.ip);
  res.json({ router: publicRouter(getRouter(router.id, req.tenantId)) });
}));

mikrotikRouter.delete('/routers/:id', requirePermission('mikrotik.write'), asyncHandler((req, res) => {
  const router = getRouter(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  db.prepare('DELETE FROM mikrotik_routers WHERE id = ?').run(router.id);
  audit(req.user.id, 'mikrotik.router_delete', 'mikrotik_router', router.id, {}, req.ip);
  res.json({ ok: true });
}));

mikrotikRouter.post('/routers/:id/test', requirePermission('mikrotik.write'), asyncHandler(async (req, res) => {
  const router = getRouter(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.json(await testRouterConnection(router));
}));

mikrotikRouter.post('/routers/:id/sync', requirePermission('mikrotik.write'), asyncHandler(async (req, res) => {
  const router = getRouter(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.json({ ok: true, summary: await syncRouter(router, req.user.id) });
}));

mikrotikRouter.get('/routers/:id/health', asyncHandler(async (req, res) => {
  const router = getRouter(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.json(await getRouterHealth(router));
}));

mikrotikRouter.post('/routers/:id/backup', requirePermission('mikrotik.write'), asyncHandler(async (req, res) => {
  const router = getRouter(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  res.status(201).json({ backup: await backupRouter(router, req.user.id) });
}));

mikrotikRouter.get('/backups', asyncHandler((req, res) => {
  res.json({ data: db.prepare(`SELECT id, router_id, filename, size_bytes, created_at
    FROM router_backups WHERE ${tenantWhere(req.tenantId)} ORDER BY id DESC LIMIT 100`).all(req.tenantId) });
}));

mikrotikRouter.get('/backups/:id', asyncHandler((req, res) => {
  const row = db.prepare(`SELECT * FROM router_backups WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!row) fail(404, 'Backup not found');
  res.json({ backup: row });
}));

mikrotikRouter.get('/logs', asyncHandler((req, res) => {
  const limit = intVal(req.query.limit, 'limit', { min: 1, max: 200, def: 50 });
  res.json({ data: db.prepare(`SELECT l.*, s.account_no, s.full_name FROM router_sync_logs l
    LEFT JOIN subscribers s ON s.id = l.subscriber_id
    WHERE ${tenantWhere(req.tenantId, 'l')} ORDER BY l.id DESC LIMIT ?`).all(req.tenantId, limit) });
}));

mikrotikRouter.post('/subscribers/:id/:action', requirePermission('mikrotik.write'), asyncHandler(async (req, res) => {
  const action = enumVal(req.params.action, ['provision', 'suspend', 'activate', 'disconnect'], 'action');
  const subscriberId = intVal(req.params.id, 'id', { min: 1, required: true });
  const subscriber = db.prepare(`SELECT * FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(subscriberId, req.tenantId);
  if (!subscriber) fail(404, 'Subscriber not found');
  const routerId = req.body?.router_id ? intVal(req.body.router_id, 'router_id', { min: 1 })
    : subscriber.nas_id ? db.prepare('SELECT id FROM mikrotik_routers WHERE nas_id = ? AND tenant_id = ? ORDER BY id LIMIT 1').get(subscriber.nas_id, req.tenantId)?.id
    : db.prepare('SELECT id FROM mikrotik_routers WHERE tenant_id = ? ORDER BY id LIMIT 1').get(req.tenantId)?.id;
  if (!routerId) fail(400, 'Specify router_id or configure a MikroTik router for this subscriber');
  const router = getRouter(routerId, req.tenantId);
  const result = action === 'provision'
    ? await provisionSubscriber(router, subscriber, req.user.id)
    : await setSubscriberState(router, subscriber, action, req.user.id);
  res.json({ ok: true, action, router_id: router.id, result });
}));
