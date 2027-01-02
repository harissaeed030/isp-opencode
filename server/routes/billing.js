import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import {
  asyncHandler, buildWhere, fail, paginate, intVal, strVal, moneyVal, enumVal, csvResponse, dateOnly,
} from '../lib/http.js';
import {
  createInvoiceForSubscriber, runBillingCycle, recordPayment, recomputeInvoice,
  recomputeSubscriberBalance, decorateInvoice,
} from '../services/billing.js';
import { tenantWhere, publicOrgInfo } from '../services/tenancy.js';

export const billingRouter = Router();
billingRouter.use(authRequired);

const INV_STATUS = ['unpaid', 'partial', 'paid', 'void'];
const METHODS = ['cash', 'bank_transfer', 'mobile_money', 'card', 'other'];

function fullInvoice(id, tenantId) {
  const inv = db.prepare(`SELECT i.*, s.account_no, s.full_name, s.email, s.phone, s.address, s.city, s.company,
                          p.name AS plan_name FROM invoices i
                          JOIN subscribers s ON s.id = i.subscriber_id
                          LEFT JOIN plans p ON p.id = s.plan_id
                          WHERE i.id = ? AND ${tenantWhere(tenantId, 'i')}`).get(id, tenantId);
  if (!inv) return null;
  return {
    ...decorateInvoice(inv),
    items: db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? AND ${tenantWhere(tenantId)} ORDER BY id`).all(id, tenantId),
    payments: db.prepare(`SELECT * FROM payments WHERE invoice_id = ? AND ${tenantWhere(tenantId)} ORDER BY id`).all(id, tenantId),
    org: publicOrgInfo(tenantId),
  };
}

// Invoices
billingRouter.get('/invoices', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req);
  const conds = [tenantWhere(req.tenantId, 'i')];
  const params = [req.tenantId];
  if (req.query.status) {
    const s = String(req.query.status);
    if (s === 'overdue') {
      conds.push("i.status IN ('unpaid','partial') AND i.due_date < ?");
      params.push(dateOnly());
    } else {
      conds.push('i.status = ?');
      params.push(enumVal(s, INV_STATUS, 'status'));
    }
  }
  if (req.query.subscriber_id) { conds.push('i.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.period) { conds.push('substr(i.period_start, 1, 7) = ?'); params.push(strVal(req.query.period, 'period', { max: 7 })); }
  if (req.query.search) {
    conds.push('(i.number LIKE ? OR s.full_name LIKE ? OR s.account_no LIKE ?)');
    const q = `%${String(req.query.search).trim()}%`;
    params.push(q, q, q);
  }
  const where = buildWhere(conds, params);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT i.*, s.account_no, s.full_name, s.email FROM invoices i
                           JOIN subscribers s ON s.id = i.subscriber_id ${where}
                           ORDER BY i.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset).map(decorateInvoice);
  const totals = db.prepare(`SELECT COALESCE(SUM(i.total_cents), 0) AS billed, COALESCE(SUM(i.paid_cents), 0) AS paid
                             FROM invoices i ${where}`).get(...params);
  res.json({
    data: rows, total, page, limit, pages: Math.ceil(total / limit),
    summary: { billed: totals.billed / 100, paid: totals.paid / 100, outstanding: (totals.billed - totals.paid) / 100 },
  });
}));

billingRouter.get('/invoices/export.csv', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT i.number, s.account_no, s.full_name, i.period_start, i.period_end,
    i.issue_date, i.due_date, i.subtotal_cents, i.tax_cents, i.total_cents, i.paid_cents, i.status
    FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id
    WHERE ${tenantWhere(req.tenantId, 'i')} ORDER BY i.id DESC`).all(req.tenantId);
  csvResponse(res, 'invoices.csv',
    ['Invoice', 'Account', 'Customer', 'Period Start', 'Period End', 'Issued', 'Due', 'Subtotal', 'Tax', 'Total', 'Paid', 'Status'],
    rows.map((r) => [r.number, r.account_no, r.full_name, r.period_start, r.period_end, r.issue_date, r.due_date,
      (r.subtotal_cents / 100).toFixed(2), (r.tax_cents / 100).toFixed(2), (r.total_cents / 100).toFixed(2),
      (r.paid_cents / 100).toFixed(2), r.status]));
}));

billingRouter.get('/invoices/:id', asyncHandler((req, res) => {
  const inv = fullInvoice(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!inv) fail(404, 'Invoice not found');
  res.json({ invoice: inv });
}));

billingRouter.post('/invoices', asyncHandler((req, res) => {
  const subscriberId = intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true });
  const periodStart = strVal(req.body.period_start, 'period_start', { max: 10 }) || dateOnly();
  const periodEnd = strVal(req.body.period_end, 'period_end', { max: 10 }) || dateOnly();
  const inv = createInvoiceForSubscriber(subscriberId, periodStart, periodEnd, {
    tenantId: req.tenantId,
    description: strVal(req.body.description, 'description', { max: 300 }) || undefined,
    unit_price_cents: req.body.amount !== undefined ? moneyVal(req.body.amount, 'amount', { required: true }) : undefined,
    notes: strVal(req.body.notes, 'notes', { max: 1000 }),
    extraItems: Array.isArray(req.body.extra_items) ? req.body.extra_items : [],
  });
  audit(req.user.id, 'invoice.create', 'invoice', inv.id, { subscriber_id: subscriberId }, req.ip, req.tenantId);
  res.status(201).json({ invoice: fullInvoice(inv.id, req.tenantId) });
}));

billingRouter.post('/invoices/:id/payments', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const inv = db.prepare(`SELECT * FROM invoices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!inv) fail(404, 'Invoice not found');
  const payment = recordPayment({
    subscriberId: inv.subscriber_id,
    invoiceId: id,
    tenantId: req.tenantId,
    amountCents: moneyVal(req.body.amount, 'amount', { required: true }),
    method: enumVal(req.body.method, METHODS, 'method', 'cash'),
    referenceNo: strVal(req.body.reference_no, 'reference_no', { max: 100 }),
    receivedAt: strVal(req.body.received_at, 'received_at', { max: 10 }) || dateOnly(),
    notes: strVal(req.body.notes, 'notes', { max: 500 }),
    userId: req.user.id,
  });
  res.status(201).json({ payment, invoice: fullInvoice(id, req.tenantId) });
}));

billingRouter.post('/invoices/:id/void', requireRoles('admin', 'billing'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const inv = db.prepare(`SELECT * FROM invoices WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!inv) fail(404, 'Invoice not found');
  if (inv.paid_cents > 0) fail(400, 'Cannot void an invoice with recorded payments');
  db.prepare(`UPDATE invoices SET status = 'void', updated_at = ? WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .run(now(), id, req.tenantId);
  recomputeSubscriberBalance(inv.subscriber_id);
  audit(req.user.id, 'invoice.void', 'invoice', id, { number: inv.number }, req.ip, req.tenantId);
  res.json({ invoice: fullInvoice(id, req.tenantId) });
}));

billingRouter.post('/billing/run', requireRoles('admin', 'billing'), asyncHandler((req, res) => {
  const result = runBillingCycle({
    tenantId: req.tenantId,
    period: strVal(req.body.period, 'period', { max: 7 }) || undefined,
    subscriberIds: Array.isArray(req.body.subscriber_ids) ? req.body.subscriber_ids : null,
    userId: req.user.id,
  });
  res.json(result);
}));

billingRouter.get('/billing/aging', asyncHandler((req, res) => {
  const today = dateOnly();
  const rows = db.prepare(`SELECT i.*, s.account_no, s.full_name FROM invoices i
                           JOIN subscribers s ON s.id = i.subscriber_id
                           WHERE i.tenant_id = ? AND i.status IN ('unpaid','partial') AND i.total_cents > i.paid_cents
                           ORDER BY i.due_date ASC`).all(req.tenantId).map(decorateInvoice);
  const buckets = { current: [], '1_30': [], '31_60': [], '60_plus': [] };
  for (const inv of rows) {
    if (inv.due_date >= today) buckets.current.push(inv);
    else if (inv.days_overdue <= 30) buckets['1_30'].push(inv);
    else if (inv.days_overdue <= 60) buckets['31_60'].push(inv);
    else buckets['60_plus'].push(inv);
  }
  const sum = (arr) => arr.reduce((a, b) => a + (b.total_cents - b.paid_cents), 0) / 100;
  res.json({
    buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, { count: v.length, amount: sum(v), invoices: v }])),
    total_outstanding: sum(rows),
  });
}));

// Payments
billingRouter.get('/payments', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req);
  const conds = [tenantWhere(req.tenantId, 'p')];
  const params = [req.tenantId];
  if (req.query.subscriber_id) { conds.push('p.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.method) { conds.push('p.method = ?'); params.push(enumVal(req.query.method, METHODS, 'method')); }
  if (req.query.from) { conds.push('p.received_at >= ?'); params.push(strVal(req.query.from, 'from', { max: 10 })); }
  if (req.query.to) { conds.push('p.received_at <= ?'); params.push(strVal(req.query.to, 'to', { max: 10 })); }
  if (req.query.search) {
    conds.push('(p.reference LIKE ? OR p.reference_no LIKE ? OR s.full_name LIKE ? OR s.account_no LIKE ?)');
    const q = `%${String(req.query.search).trim()}%`;
    params.push(q, q, q, q);
  }
  const where = buildWhere(conds, params);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM payments p JOIN subscribers s ON s.id = p.subscriber_id ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT p.*, s.account_no, s.full_name, i.number AS invoice_number, u.full_name AS recorded_by_name
                           FROM payments p JOIN subscribers s ON s.id = p.subscriber_id
                           LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN users u ON u.id = p.recorded_by
                           ${where} ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const sums = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS total FROM payments p ${where}`).get(...params);
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit), total_amount: sums.total / 100 });
}));

billingRouter.get('/payments/export.csv', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT p.reference, p.received_at, s.account_no, s.full_name, i.number,
    p.amount_cents, p.method, p.reference_no FROM payments p
    JOIN subscribers s ON s.id = p.subscriber_id LEFT JOIN invoices i ON i.id = p.invoice_id
    WHERE ${tenantWhere(req.tenantId, 'p')} ORDER BY p.id DESC`).all(req.tenantId);
  csvResponse(res, 'payments.csv',
    ['Reference', 'Date', 'Account', 'Customer', 'Invoice', 'Amount', 'Method', 'Reference No'],
    rows.map((r) => [r.reference, r.received_at, r.account_no, r.full_name, r.invoice_number || '',
      (r.amount_cents / 100).toFixed(2), r.method, r.reference_no]));
}));

billingRouter.post('/payments', asyncHandler((req, res) => {
  const payment = recordPayment({
    subscriberId: intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true }),
    invoiceId: req.body.invoice_id || null,
    tenantId: req.tenantId,
    amountCents: moneyVal(req.body.amount, 'amount', { required: true }),
    method: enumVal(req.body.method, METHODS, 'method', 'cash'),
    referenceNo: strVal(req.body.reference_no, 'reference_no', { max: 100 }),
    receivedAt: strVal(req.body.received_at, 'received_at', { max: 10 }) || dateOnly(),
    notes: strVal(req.body.notes, 'notes', { max: 500 }),
    userId: req.user.id,
  });
  res.status(201).json({ payment });
}));

billingRouter.delete('/payments/:id', requireRoles('admin', 'billing'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const pay = db.prepare(`SELECT * FROM payments WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!pay) fail(404, 'Payment not found');
  db.prepare(`DELETE FROM payments WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  if (pay.invoice_id) recomputeInvoice(pay.invoice_id);
  recomputeSubscriberBalance(pay.subscriber_id);
  audit(req.user.id, 'payment.delete', 'payment', id, { reference: pay.reference }, req.ip, req.tenantId);
  res.json({ ok: true });
}));
