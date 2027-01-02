import crypto from 'node:crypto';
import { Router } from 'express';
import { db, now, nextNumber, getSettings, audit } from '../db.js';
import { portalRequired, signPortalToken } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, moneyVal, paginate } from '../lib/http.js';
import { decorateInvoice } from '../services/billing.js';
import { getQuotaRows, currentPeriod } from '../services/quotas.js';
import { publicGatewayInfo, createCheckout } from '../services/payments/gateways.js';
import { buildPdf } from '../lib/pdf.js';
import { tenantBranding, publicOrgInfo } from '../services/tenancy.js';
import { authRateLimit } from '../services/security.js';
import { dispatchEvent } from '../services/communications.js';

export const portalRouter = Router();

const eq = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

portalRouter.post('/login', authRateLimit, asyncHandler((req, res) => {
  const settings = getSettings();
  if (settings.portal_enabled !== 'true') fail(403, 'Customer portal is disabled');
  const account = strVal(req.body.account_no, 'account_no', { max: 120, required: true });
  const password = strVal(req.body.password, 'password', { max: 200, required: true });
  const sub = db.prepare('SELECT * FROM subscribers WHERE LOWER(account_no) = LOWER(?) OR LOWER(pppoe_username) = LOWER(?)')
    .get(account, account);
  if (!sub || !eq(password, sub.pppoe_password)) fail(401, 'Invalid account number or password');
  if (['suspended', 'terminated'].includes(String(sub.status || '').toLowerCase())) {
    fail(403, 'Account is not active. Please contact support.');
  }
  const tenant = db.prepare('SELECT status, subscription_expires_at FROM tenants WHERE id = ?').get(sub.tenant_id || 1);
  if (tenant && (tenant.status !== 'active' || (tenant.subscription_expires_at && Date.parse(tenant.subscription_expires_at) < Date.now()))) {
    fail(403, 'Service is temporarily unavailable. Please contact support.');
  }
  audit(null, 'portal.login', 'subscriber', sub.id, {}, req.ip, sub.tenant_id || 1);
  res.json({
    token: signPortalToken(sub.id),
    subscriber: { id: sub.id, account_no: sub.account_no, full_name: sub.full_name, status: sub.status },
  });
}));

portalRouter.use(portalRequired);

const mySub = (req) => req.portalSubscriber.id;

portalRouter.get('/me', asyncHandler((req, res) => {
  const s = db.prepare(`SELECT s.id, s.account_no, s.full_name, s.company, s.email, s.phone, s.address, s.city,
    s.status, s.pppoe_username, s.static_ip, s.mac_address, s.connection_type, s.billing_day,
    s.balance_cents, s.joined_at, s.expires_at, s.nas_id, p.name AS plan_name, p.code AS plan_code,
    p.download_mbps, p.upload_mbps, p.data_cap_gb, n.name AS nas_name
    FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id LEFT JOIN nas_devices n ON n.id = s.nas_id
    WHERE s.id = ?`).get(mySub(req));
  const settings = getSettings();
  const stats = {
    unpaid_invoices: db.prepare("SELECT COUNT(*) AS c FROM invoices WHERE subscriber_id = ? AND status IN ('unpaid','partial')").get(s.id).c,
    open_tickets: db.prepare("SELECT COUNT(*) AS c FROM tickets WHERE subscriber_id = ? AND status NOT IN ('resolved','closed')").get(s.id).c,
    active_sessions: db.prepare("SELECT COUNT(*) AS c FROM radius_sessions WHERE subscriber_id = ? AND status = 'active'").get(s.id).c,
    unread_notifications: db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE subscriber_id = ?').get(s.id).c,
  };
  const org = publicOrgInfo(s.tenant_id);
  res.json({
    subscriber: s,
    stats,
    org: {
      name: org.name, tagline: org.org_tagline, email: org.org_email, phone: org.org_phone,
      address: org.org_address, currency: org.currency, currency_symbol: org.currency_symbol,
    },
    features: {
      payments: settings.portal_allow_payments === 'true',
      dunning_enabled: settings.dunning_enabled === 'true',
      gateways: publicGatewayInfo().filter((g) => g.enabled),
    },
  });
}));

portalRouter.put('/profile', asyncHandler((req, res) => {
  const allowed = ['full_name', 'company', 'email', 'phone', 'address', 'city'];
  const updates = [];
  const params = [];
  for (const key of allowed) if (req.body?.[key] !== undefined) {
    const value = strVal(req.body[key], key, { max: key === 'address' ? 300 : 160 });
    if (key === 'email' && value && !/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/.test(value)) {
      fail(400, 'Enter a valid email address');
    }
    updates.push(`${key} = ?`);
    params.push(value);
  }
  if (!updates.length) fail(400, 'No profile fields supplied');
  db.prepare(`UPDATE subscribers SET ${updates.join(', ')}, updated_at = ? WHERE id = ?`).run(now(), ...params, mySub(req));
  res.json({ subscriber: db.prepare('SELECT id, account_no, full_name, company, email, phone, address, city FROM subscribers WHERE id = ?').get(mySub(req)) });
}));

portalRouter.get('/invoices', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 20);
  const where = 'WHERE subscriber_id = ?';
  const rows = db.prepare(`SELECT * FROM invoices ${where} ORDER BY issue_date DESC, id DESC LIMIT ? OFFSET ?`)
    .all(mySub(req), limit, offset).map(decorateInvoice);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM invoices ${where}`).get(mySub(req)).c;
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

portalRouter.get('/invoices/:id', asyncHandler((req, res) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ?').get(intVal(req.params.id, 'id', { min: 1 }), mySub(req));
  if (!inv) fail(404, 'Invoice not found');
  const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id').all(inv.id);
  const payments = db.prepare('SELECT * FROM payments WHERE invoice_id = ? ORDER BY id DESC').all(inv.id);
  res.json({ invoice: { ...decorateInvoice(inv), items, payments }, org: publicOrgInfo(req.portalSubscriber.tenant_id) });
}));

portalRouter.get('/payments', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 20);
  const rows = db.prepare(`SELECT p.*, i.number AS invoice_number FROM payments p
    LEFT JOIN invoices i ON i.id = p.invoice_id WHERE p.subscriber_id = ? ORDER BY p.id DESC LIMIT ? OFFSET ?`)
    .all(mySub(req), limit, offset);
  const total = db.prepare('SELECT COUNT(*) AS c FROM payments WHERE subscriber_id = ?').get(mySub(req)).c;
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

portalRouter.post('/payments', asyncHandler((req, res) => {
  if (getSettings().portal_allow_payments !== 'true') fail(403, 'Online payments are disabled');
  const amountCents = moneyVal(req.body.amount, 'amount', { required: true });
  const method = enumVal(req.body.method, ['card', 'bank_transfer', 'mobile_money'], 'method', 'card');
  const tenantId = req.portalSubscriber.tenant_id || 1;
  let invoiceId = req.body.invoice_id ? intVal(req.body.invoice_id, 'invoice_id', { min: 1 }) : null;
  const inv = invoiceId
    ? db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ?').get(invoiceId, mySub(req))
    : db.prepare("SELECT * FROM invoices WHERE subscriber_id = ? AND status IN ('unpaid','partial') ORDER BY due_date ASC LIMIT 1").get(mySub(req));
  if (invoiceId && !inv) fail(404, 'Invoice not found');
  if (inv && ['paid', 'void'].includes(inv.status)) fail(400, 'Invoice is not payable');
  const due = inv ? inv.total_cents - inv.paid_cents : Math.max(0, db.prepare('SELECT balance_cents FROM subscribers WHERE id = ?').get(mySub(req)).balance_cents);
  if (due <= 0) fail(400, 'No outstanding balance to pay');
  if (amountCents > due) fail(400, `Amount exceeds outstanding balance (${(due / 100).toFixed(2)})`);
  // Portal submissions are payment claims only. Staff/gateway verification settles real payments.
  const reference = strVal(req.body.reference_no, 'reference_no', { max: 100, def: '' });
  const extId = `PORTAL-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const currency = publicOrgInfo(tenantId).currency || 'USD';
  const r = db.prepare(`INSERT INTO gateway_transactions
    (tenant_id, provider, external_id, idempotency_key, subscriber_id, invoice_id, amount_cents, currency,
     status, signature_valid, raw_payload, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`)
    .run(tenantId, method === 'bank_transfer' ? 'bank_transfer' : method, extId, `portal:${extId}`, mySub(req),
      inv?.id ?? null, amountCents, currency, JSON.stringify({ source: 'portal', method, reference }), now(), now());
  const txId = Number(r.lastInsertRowid);
  audit(null, 'portal.payment_claim', 'gateway_transaction', txId, { subscriber_id: mySub(req), amount_cents: amountCents }, req.ip, tenantId);
  res.status(201).json({
    payment: { id: txId, amount_cents: amountCents, status: 'pending', method, invoice_id: inv?.id ?? null },
    transaction: db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(txId),
    status: 'pending',
    message: 'Payment claim submitted for verification.',
  });
}));

portalRouter.get('/sessions', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 20);
  const rows = db.prepare(`SELECT r.*, n.short_name AS nas_short_name FROM radius_sessions r
    LEFT JOIN nas_devices n ON n.id = r.nas_id WHERE r.subscriber_id = ? ORDER BY r.id DESC LIMIT ? OFFSET ?`)
    .all(mySub(req), limit, offset);
  const total = db.prepare('SELECT COUNT(*) AS c FROM radius_sessions WHERE subscriber_id = ?').get(mySub(req)).c;
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

portalRouter.get('/tickets', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT t.*, u.full_name AS assignee_name FROM tickets t
    LEFT JOIN users u ON u.id = t.assigned_to WHERE t.subscriber_id = ? ORDER BY t.id DESC`).all(mySub(req));
  res.json({ data: rows });
}));

portalRouter.get('/tickets/:id', asyncHandler((req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id = ? AND subscriber_id = ?').get(intVal(req.params.id, 'id', { min: 1 }), mySub(req));
  if (!t) fail(404, 'Ticket not found');
  const comments = db.prepare(`SELECT c.id, c.body, c.created_at, u.full_name AS author_name, u.role AS author_role
    FROM ticket_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.ticket_id = ? ORDER BY c.id`).all(t.id);
  res.json({ ticket: { ...t, comments } });
}));

portalRouter.post('/tickets', asyncHandler((req, res) => {
  const title = strVal(req.body.title, 'title', { max: 200, required: true });
  const description = strVal(req.body.description, 'description', { max: 5000 });
  const category = enumVal(req.body.category, ['network', 'billing', 'installation', 'hardware', 'other'], 'category', 'network');
  const number = nextNumber('tickets', 'number', 'TKT');
  const ts = now();
  const sub = db.prepare('SELECT phone, email, tenant_id FROM subscribers WHERE id = ?').get(mySub(req));
  const r = db.prepare(`INSERT INTO tickets
    (tenant_id, number, subscriber_id, title, description, category, priority, status, created_by, due_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'medium', 'open', NULL, NULL, ?, ?)`)
    .run(sub.tenant_id || 1, number, mySub(req), title, description, category, ts, ts);
  const id = Number(r.lastInsertRowid);
  if (description) db.prepare('INSERT INTO ticket_comments (tenant_id, ticket_id, user_id, body, created_at) VALUES (?, ?, NULL, ?, ?)')
    .run(sub.tenant_id || 1, id, description, ts);
  void dispatchEvent('ticket_created', {
    tenantId: sub.tenant_id || 1, subscriberId: sub.id, phone: sub.phone, email: sub.email,
    ticket: `${number}: ${title}`, status: 'open',
  });
  audit(null, 'portal.ticket.create', 'ticket', id, { number }, req.ip);
  res.status(201).json({ ticket: db.prepare('SELECT * FROM tickets WHERE id = ?').get(id) });
}));

portalRouter.post('/tickets/:id/comments', asyncHandler((req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id = ? AND subscriber_id = ?').get(intVal(req.params.id, 'id', { min: 1 }), mySub(req));
  if (!t) fail(404, 'Ticket not found');
  const body = strVal(req.body.body, 'body', { max: 5000, required: true });
  db.prepare('INSERT INTO ticket_comments (tenant_id, ticket_id, user_id, body, created_at) VALUES (?, ?, NULL, ?, ?)')
    .run(t.tenant_id || req.portalSubscriber.tenant_id || 1, t.id, body, now());
  db.prepare('UPDATE tickets SET updated_at = ? WHERE id = ?').run(now(), t.id);
  res.status(201).json({ ok: true });
}));

portalRouter.get('/notifications', asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM notifications WHERE subscriber_id = ? ORDER BY id DESC LIMIT 100').all(mySub(req)) });
}));

portalRouter.get('/status', asyncHandler((req, res) => {
  const sub = db.prepare('SELECT nas_id, city, tenant_id FROM subscribers WHERE id = ?').get(mySub(req));
  const rows = db.prepare(`SELECT e.*, n.short_name AS nas_short_name FROM network_events e
    LEFT JOIN nas_devices n ON n.id = e.nas_id
    WHERE e.tenant_id = ? AND e.status IN ('scheduled','active')
      AND (e.nas_id IS NULL OR e.nas_id = ? OR LOWER(e.affected_area) = LOWER(?))
    ORDER BY e.starts_at DESC LIMIT 20`).all(sub.tenant_id || req.portalSubscriber.tenant_id || 1, sub.nas_id, sub.city || '');
  res.json({ data: rows });
}));

portalRouter.get('/quota', asyncHandler((req, res) => {
  const period = currentPeriod();
  const tenantId = req.portalSubscriber.tenant_id || 1;
  const row = getQuotaRows({ period, tenantId }).rows.find((r) => r.id === mySub(req)) || null;
  const alerts = db.prepare('SELECT kind, used_gb, cap_gb, created_at FROM quota_alerts WHERE subscriber_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 10')
    .all(mySub(req), tenantId);
  res.json({ period, quota: row, alerts, throttle_mbps: Number(getSettings().fup_throttle_mbps) || 2 });
}));

portalRouter.get('/usage', asyncHandler((req, res) => {
  const days = Math.min(30, Math.max(7, Number(req.query.days) || 14));
  const rows = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const r = db.prepare(`SELECT COALESCE(SUM(input_octets),0) AS rx, COALESCE(SUM(output_octets),0) AS tx,
      COUNT(*) AS sessions FROM radius_sessions WHERE subscriber_id = ? AND substr(start_time, 1, 10) = ?`)
      .get(mySub(req), day);
    rows.push({ day, download_gb: Number((r.tx / 1024 ** 3).toFixed(3)),
      upload_gb: Number((r.rx / 1024 ** 3).toFixed(3)), sessions: r.sessions });
  }
  res.json({ data: rows });
}));

portalRouter.get('/gateways', (_req, res) => {
  res.json({ data: publicGatewayInfo(), payments_enabled: getSettings().portal_allow_payments === 'true' });
});

portalRouter.post('/checkout', asyncHandler((req, res) => {
  if (getSettings().portal_allow_payments !== 'true') fail(403, 'Online payments are disabled');
  const provider = enumVal(req.body.provider, ['jazzcash', 'easypaisa', 'bank_transfer'], 'provider');
  const amountCents = moneyVal(req.body.amount, 'amount', { required: true });
  const invoiceId = req.body.invoice_id ? intVal(req.body.invoice_id, 'invoice_id', { min: 1 }) : null;
  let invoice = null;
  if (invoiceId) {
    invoice = db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ?').get(invoiceId, mySub(req));
    if (!invoice) fail(404, 'Invoice not found');
    if (['paid', 'void'].includes(invoice.status)) fail(400, 'Invoice is not payable');
    const due = invoice.total_cents - invoice.paid_cents;
    if (due <= 0) fail(400, 'Invoice has no outstanding balance');
    if (amountCents > due) fail(400, `Amount exceeds invoice balance (${(due / 100).toFixed(2)})`);
  } else {
    const balance = Math.max(0, db.prepare('SELECT balance_cents FROM subscribers WHERE id = ?').get(mySub(req)).balance_cents);
    if (balance <= 0) fail(400, 'No outstanding balance to pay');
    if (amountCents > balance) fail(400, 'Amount exceeds outstanding balance');
  }
  const idempotencyKey = req.body.idempotency_key ? strVal(req.body.idempotency_key, 'idempotency_key', { max: 120 }) : null;
  const result = createCheckout(provider, {
    tenantId: req.portalSubscriber.tenant_id || 1,
    subscriberId: mySub(req),
    invoiceId,
    amountCents,
    idempotencyKey,
  });
  audit(null, 'portal.checkout', 'gateway_transaction', result.transaction.id, { provider }, req.ip, req.portalSubscriber.tenant_id || 1);
  res.status(201).json(result);
}));

portalRouter.get('/invoices/:id/pdf', asyncHandler((req, res) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ?').get(intVal(req.params.id, 'id', { min: 1 }), mySub(req));
  if (!inv) fail(404, 'Invoice not found');
  const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id').all(inv.id);
  const sub = db.prepare('SELECT account_no, full_name FROM subscribers WHERE id = ?').get(mySub(req));
  const org = tenantBranding(req.portalSubscriber.tenant_id).org_name || getSettings().org_name;
  const rows = [
    ['Invoice', inv.number], ['Account', sub.account_no], ['Customer', sub.full_name],
    ['Issue Date', inv.issue_date], ['Due Date', inv.due_date], ['Status', inv.status],
    ['--- Line Items ---', ''], ...items.map((i) => [i.description, (i.amount_cents / 100).toFixed(2)]),
    ['--- Totals ---', ''],
    ['Discount', ((inv.discount_cents || 0) / 100).toFixed(2)],
    ['Taxable Subtotal', ((inv.subtotal_cents || 0) / 100).toFixed(2)],
    [`Tax (${inv.tax_rate_snapshot ?? 0}%)`, ((inv.tax_cents || 0) / 100).toFixed(2)],
    ['Total', ((inv.total_cents || 0) / 100).toFixed(2)],
    ['Paid', ((inv.paid_cents || 0) / 100).toFixed(2)],
    ['Balance Due', (((inv.total_cents || 0) - (inv.paid_cents || 0)) / 100).toFixed(2)],
  ];
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${inv.number}.pdf"`);
  res.send(buildPdf({ title: `Invoice ${inv.number}`, headers: ['Description', 'Amount'], rows, org }));
}));

// Knowledge base (tenant-scoped, published articles only)
portalRouter.get('/kb', asyncHandler((req, res) => {
  const tenantId = req.portalSubscriber.tenant_id || 1;
  const q = strVal(req.query.q, 'q', { max: 100 }).trim();
  const params = [tenantId];
  const terms = q ? q.split(/\s+/).filter(Boolean).slice(0, 6).map((term) => {
    const like = `%${term}%`;
    params.push(like, like, like, like);
    return '(a.title LIKE ? OR a.summary LIKE ? OR a.body LIKE ? OR a.tags LIKE ?)';
  }) : [];
  const rows = q
    ? db.prepare(`SELECT a.id, a.title, a.slug, a.summary, a.tags, a.views, c.name AS category_name
        FROM kb_articles a LEFT JOIN kb_categories c ON c.id = a.category_id
        WHERE a.tenant_id = ? AND a.status = 'published'
          AND ${terms.join(' AND ')}
        ORDER BY a.views DESC, a.updated_at DESC LIMIT 50`).all(...params)
    : db.prepare(`SELECT a.id, a.title, a.slug, a.summary, a.tags, a.views, c.name AS category_name
        FROM kb_articles a LEFT JOIN kb_categories c ON c.id = a.category_id
        WHERE a.tenant_id = ? AND a.status = 'published'
        ORDER BY c.sort_order, a.title LIMIT 50`).all(tenantId);
  res.json({ data: rows });
}));

portalRouter.get('/kb/:id', asyncHandler((req, res) => {
  const tenantId = req.portalSubscriber.tenant_id || 1;
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const row = db.prepare(`SELECT a.*, c.name AS category_name FROM kb_articles a
    LEFT JOIN kb_categories c ON c.id = a.category_id
    WHERE a.id = ? AND a.tenant_id = ? AND a.status = 'published'`).get(id, tenantId);
  if (!row) fail(404, 'Article not found');
  db.prepare('UPDATE kb_articles SET views = views + 1 WHERE id = ?').run(id);
  res.json({ article: { ...row, views: row.views + 1 } });
}));

portalRouter.post('/kb/:id/feedback', asyncHandler((req, res) => {
  const tenantId = req.portalSubscriber.tenant_id || 1;
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const exists = db.prepare("SELECT id FROM kb_articles WHERE id = ? AND tenant_id = ? AND status = 'published'").get(id, tenantId);
  if (!exists) fail(404, 'Article not found');
  const helpful = req.body?.helpful === true || req.body?.helpful === 1 || req.body?.helpful === 'true';
  db.prepare(helpful
    ? 'UPDATE kb_articles SET helpful_count = helpful_count + 1 WHERE id = ?'
    : 'UPDATE kb_articles SET not_helpful_count = not_helpful_count + 1 WHERE id = ?').run(id);
  const row = db.prepare('SELECT helpful_count, not_helpful_count FROM kb_articles WHERE id = ?').get(id);
  res.json({ ok: true, ...row });
}));
