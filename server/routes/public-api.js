import { Router } from 'express';
import { db } from '../db.js';
import { asyncHandler, fail, intVal, paginate } from '../lib/http.js';
import { apiKeyAuth, startOfUtcMonth } from '../services/api-platform.js';

/**
 * External REST API (v1) for tenant integrations using API keys.
 * Every query is scoped to the key's tenant; responses never include subscriber
 * PPPoE credentials, staff password hashes or encrypted device secrets.
 */
export const publicApiRouter = Router();
publicApiRouter.use(apiKeyAuth);
publicApiRouter.use((req, _res, next) => {
  req.tenantId = req.apiKey.tenant_id;
  next();
});

const searchTerm = (v) => String(v || '').trim().slice(0, 100);
const filterTerm = (v) => String(v || '').trim().slice(0, 40);

function usageFor(req) {
  const monthCount = req.apiKeyMonthCount || 0;
  const totalThisRequest = monthCount + 1;
  return {
    month_requests: totalThisRequest,
    monthly_quota: req.apiPlan.monthly_quota,
    remaining: Math.max(0, req.apiPlan.monthly_quota - totalThisRequest),
  };
}

publicApiRouter.get('/', (_req, res) => {
  res.json({
    api: 'ISP Suite External API',
    version: 'v1',
    auth: 'Send X-API-Key: isk_... or Authorization: Bearer isk_...',
    endpoints: [
      'GET /api/v1/me',
      'GET /api/v1/usage',
      'GET /api/v1/summary',
      'GET /api/v1/plans',
      'GET /api/v1/subscribers',
      'GET /api/v1/subscribers/:id',
      'GET /api/v1/invoices',
      'GET /api/v1/invoices/:id',
      'GET /api/v1/tickets',
      'GET /api/v1/tickets/:id',
    ],
  });
});

publicApiRouter.get('/me', (req, res) => {
  const tenant = req.apiTenant;
  res.json({
    api_key: {
      id: req.apiKey.id,
      name: req.apiKey.name,
      key_prefix: req.apiKey.key_prefix,
      created_at: db.prepare('SELECT created_at FROM api_keys WHERE id = ?').get(req.apiKey.id)?.created_at || null,
    },
    tenant: {
      id: tenant.id,
      name: tenant.brand_name || tenant.name,
      subscription_plan: tenant.subscription_plan,
      currency: tenant.currency,
      currency_symbol: tenant.currency_symbol,
    },
    rate_plan: {
      id: req.apiPlan.id,
      name: req.apiPlan.name,
      rate_limit_per_min: req.apiPlan.rate_limit_per_min,
      burst_limit: req.apiPlan.burst_limit,
      monthly_quota: req.apiPlan.monthly_quota,
    },
    usage: usageFor(req),
  });
});

publicApiRouter.get('/usage', (req, res) => {
  const monthStart = startOfUtcMonth();
  const daily = db.prepare(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS requests,
      SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
      CAST(AVG(latency_ms) AS INTEGER) AS avg_latency_ms
    FROM api_request_log WHERE api_key_id = ? AND created_at >= ?
    GROUP BY substr(created_at, 1, 10) ORDER BY day DESC LIMIT 31`).all(req.apiKey.id, monthStart);
  res.json({ rate_plan: req.apiPlan, usage: usageFor(req), daily });
});

publicApiRouter.get('/summary', (req, res) => {
  const tenantId = req.tenantId;
  const subscriberCounts = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
      COALESCE(SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END), 0) AS suspended
    FROM subscribers WHERE tenant_id = ?`).get(tenantId);
  const invoiceCounts = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN status IN ('unpaid', 'partial') THEN 1 ELSE 0 END), 0) AS open,
      COALESCE(SUM(CASE WHEN status IN ('unpaid', 'partial') AND due_date < ? THEN 1 ELSE 0 END), 0) AS overdue
    FROM invoices WHERE tenant_id = ?`).get(new Date().toISOString().slice(0, 10), tenantId);
  const ticketCounts = db.prepare(`SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN status NOT IN ('resolved', 'closed') THEN 1 ELSE 0 END), 0) AS open
    FROM tickets WHERE tenant_id = ?`).get(tenantId);
  res.json({
    generated_at: new Date().toISOString(),
    subscribers: subscriberCounts,
    invoices: invoiceCounts,
    tickets: ticketCounts,
  });
});

publicApiRouter.get('/plans', asyncHandler((req, res) => {
  const conditions = ['tenant_id = ?'];
  const params = [req.tenantId];
  if (req.query.active !== undefined && req.query.active !== '') {
    conditions.push('active = ?');
    params.push(['1', 'true', 'yes'].includes(String(req.query.active).toLowerCase()) ? 1 : 0);
  }
  const rows = db.prepare(`SELECT id, name, code, description, download_mbps, upload_mbps, data_cap_gb,
      price_cents, billing_cycle, vlan_id, burst_ratio, active, created_at, updated_at
    FROM plans WHERE ${conditions.join(' AND ')} ORDER BY price_cents, id`).all(...params);
  res.json({ data: rows });
}));

publicApiRouter.get('/subscribers', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50, 100);
  const conditions = ['s.tenant_id = ?'];
  const params = [req.tenantId];
  const search = searchTerm(req.query.search);
  if (search) {
    conditions.push('(s.account_no LIKE ? OR s.full_name LIKE ? OR s.email LIKE ? OR s.phone LIKE ? OR s.pppoe_username LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q, q);
  }
  const status = filterTerm(req.query.status);
  if (status) { conditions.push('s.status = ?'); params.push(status); }
  if (req.query.plan_id) {
    conditions.push('s.plan_id = ?');
    params.push(intVal(req.query.plan_id, 'plan_id', { min: 1 }));
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const rows = db.prepare(`SELECT s.id, s.account_no, s.full_name, s.company, s.email, s.phone, s.address, s.city,
      s.plan_id, p.name AS plan_name, s.status, s.pppoe_username, s.connection_type, s.balance_cents,
      s.joined_at, s.expires_at, s.created_at
    FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id
    ${where} ORDER BY s.id LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM subscribers s ${where}`).get(...params).c;
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

publicApiRouter.get('/subscribers/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const row = db.prepare(`SELECT s.id, s.account_no, s.full_name, s.company, s.email, s.phone, s.address, s.city,
      s.plan_id, p.name AS plan_name, s.status, s.pppoe_username, s.connection_type, s.static_ip, s.mac_address,
      s.balance_cents, s.joined_at, s.expires_at, s.created_at
    FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id
    WHERE s.id = ? AND s.tenant_id = ?`).get(id, req.tenantId);
  if (!row) fail(404, 'Subscriber not found');
  res.json({ data: row });
}));

publicApiRouter.get('/invoices', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50, 100);
  const conditions = ['i.tenant_id = ?'];
  const params = [req.tenantId];
  const status = filterTerm(req.query.status);
  if (status) { conditions.push('i.status = ?'); params.push(status); }
  if (req.query.subscriber_id) {
    conditions.push('i.subscriber_id = ?');
    params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 }));
  }
  const search = searchTerm(req.query.search);
  if (search) {
    conditions.push('(i.number LIKE ? OR s.account_no LIKE ? OR s.full_name LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const rows = db.prepare(`SELECT i.id, i.number, i.subscriber_id, s.account_no, s.full_name, i.period_start,
      i.period_end, i.issue_date, i.due_date, i.subtotal_cents, i.tax_cents, i.total_cents, i.paid_cents,
      i.status, i.notes, i.created_at
    FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id
    ${where} ORDER BY i.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id ${where}`).get(...params).c;
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

publicApiRouter.get('/invoices/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const row = db.prepare(`SELECT i.id, i.number, i.subscriber_id, s.account_no, s.full_name, i.period_start,
      i.period_end, i.issue_date, i.due_date, i.subtotal_cents, i.tax_cents, i.total_cents, i.paid_cents,
      i.status, i.notes, i.created_at, i.updated_at
    FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id
    WHERE i.id = ? AND i.tenant_id = ?`).get(id, req.tenantId);
  if (!row) fail(404, 'Invoice not found');
  const items = db.prepare(`SELECT id, description, quantity, unit_price_cents, amount_cents
    FROM invoice_items WHERE invoice_id = ? AND tenant_id = ? ORDER BY id`).all(id, req.tenantId);
  res.json({ data: { ...row, items } });
}));

publicApiRouter.get('/tickets', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50, 100);
  const conditions = ['t.tenant_id = ?'];
  const params = [req.tenantId];
  const status = filterTerm(req.query.status);
  if (status) { conditions.push('t.status = ?'); params.push(status); }
  const priority = filterTerm(req.query.priority);
  if (priority) { conditions.push('t.priority = ?'); params.push(priority); }
  if (req.query.subscriber_id) {
    conditions.push('t.subscriber_id = ?');
    params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 }));
  }
  const search = searchTerm(req.query.search);
  if (search) {
    conditions.push('(t.number LIKE ? OR t.title LIKE ? OR s.account_no LIKE ? OR s.full_name LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const rows = db.prepare(`SELECT t.id, t.number, t.subscriber_id, s.account_no, s.full_name, t.title, t.description,
      t.category, t.priority, t.status, t.due_at, t.resolved_at, t.created_at, t.updated_at
    FROM tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id
    ${where} ORDER BY t.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id ${where}`).get(...params).c;
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

publicApiRouter.get('/tickets/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const row = db.prepare(`SELECT t.id, t.number, t.subscriber_id, s.account_no, s.full_name, t.title, t.description,
      t.category, t.priority, t.status, t.due_at, t.resolved_at, t.created_at, t.updated_at
    FROM tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id
    WHERE t.id = ? AND t.tenant_id = ?`).get(id, req.tenantId);
  if (!row) fail(404, 'Ticket not found');
  const comments = db.prepare(`SELECT id, body, created_at FROM ticket_comments
    WHERE ticket_id = ? AND tenant_id = ? ORDER BY id`).all(id, req.tenantId);
  res.json({ data: { ...row, comments } });
}));

