import { Router } from 'express';
import crypto from 'node:crypto';
import { db, now, audit, nextNumber, getSettings } from '../db.js';
import { portalRequired } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, moneyVal, enumVal } from '../lib/http.js';

/**
 * Mobile App API — REST endpoints for iOS/Android customer mobile app.
 *
 * Provides a scoped, mobile-optimized surface for subscribers:
 * authentication, profile, usage, invoices, payments, tickets.
 *
 * Uses the existing portal JWT scope isolation — mobile clients
 * authenticate with the same /api/portal/login flow and call
 * /api/mobile/* endpoints with their portal token.
 */

export const mobileRouter = Router();
mobileRouter.use(portalRequired);

// Ensure tenant context for portal-authenticated mobile requests
mobileRouter.use((req, _res, next) => {
  if (req.portalSubscriber) req.tenantId = req.portalSubscriber.tenant_id || 1;
  next();
});

mobileRouter.get('/me', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });
  res.json({
    subscriber: {
      id: sub.id,
      account_no: sub.account_no,
      full_name: sub.full_name,
      status: sub.status,
    },
  });
}));

mobileRouter.get('/usage', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });

  const period = strVal(req.query.period, 'period', { max: 7 }) || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) fail(400, 'period must be in YYYY-MM format');
  const since = `${period}-01`;
  const next = new Date(since + 'T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  const until = next.toISOString().slice(0, 10);

  const rows = db.prepare(`
    SELECT DATE(start_time) AS day,
           SUM(input_octets + output_octets) AS bytes,
           SUM(input_octets) AS down_bytes,
           SUM(output_octets) AS up_bytes,
           COUNT(*) AS sessions
    FROM radius_sessions
    WHERE subscriber_id = ? AND start_time >= ? AND start_time < ?
    GROUP BY DATE(start_time)
    ORDER BY day
  `).all(sub.id, since, until);

  const total = rows.reduce((a, r) => a + Number(r.bytes || 0), 0);
  res.json({
    period,
    used_gb: Number((total / 1e9).toFixed(3)),
    daily: rows.map((r) => ({
      day: r.day,
      used_gb: Number((Number(r.bytes || 0) / 1e9).toFixed(3)),
      sessions: r.sessions,
    })),
  });
}));

mobileRouter.get('/invoices', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });

  const rows = db.prepare(`
    SELECT id, number, period_start, period_end, issue_date, due_date,
           subtotal_cents, tax_cents, total_cents, paid_cents, status
    FROM invoices
    WHERE subscriber_id = ?
    ORDER BY issue_date DESC
    LIMIT 50
  `).all(sub.id);
  res.json({ data: rows });
}));

mobileRouter.get('/invoices/:id/pdf', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });

  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ?')
    .get(id, sub.id);
  if (!inv) fail(404, 'Invoice not found');
  res.json({
    invoice: {
      id: inv.id,
      number: inv.number,
      total_cents: inv.total_cents,
      status: inv.status,
      due_date: inv.due_date,
      pdf_url: `/api/portal/invoices/${id}/pdf`,
    },
  });
}));

mobileRouter.post('/payments', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });

  const amountCents = moneyVal(req.body.amount, 'amount', { required: true });
  // Mobile can only submit a bank-transfer claim for staff verification.
  // It must NOT self-record settled payments (security/audit rule).
  const balance = Number(db.prepare('SELECT balance_cents FROM subscribers WHERE id = ?').get(sub.id)?.balance_cents || 0);
  if (balance > 0 && amountCents > balance) fail(400, 'Amount exceeds outstanding balance');
  const reference = strVal(req.body.reference, 'reference', { max: 120, def: 'mobile-app' });
  const extId = `MOB-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const currency = getSettings().currency || 'USD';
  const r = db.prepare(`INSERT INTO gateway_transactions
    (tenant_id, subscriber_id, provider, external_id, idempotency_key, amount_cents, currency, status, signature_valid, raw_payload, verified_at, created_at, updated_at)
    VALUES (?, ?, 'bank_transfer', ?, ?, ?, ?, 'pending', 0, ?, NULL, ?, ?)`)
    .run(req.tenantId, sub.id, extId, extId, amountCents, currency, JSON.stringify({ source: 'mobile', reference, subscriber_id: sub.id }), now(), now());
  audit(null, 'mobile.payment_claim', 'gateway_transaction', Number(r.lastInsertRowid), { subscriber_id: sub.id, amount_cents: amountCents }, '');
  res.status(201).json({ ok: true, transaction_id: Number(r.lastInsertRowid), status: 'pending', message: 'Payment claim submitted for staff verification.' });
}));

mobileRouter.get('/tickets', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });

  const rows = db.prepare(`
    SELECT id, number, title, description, category, priority, status, due_at, created_at
    FROM tickets
    WHERE subscriber_id = ?
    ORDER BY created_at DESC
    LIMIT 50
  `).all(sub.id);
  res.json({ data: rows });
}));

mobileRouter.post('/tickets', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });

  const title = strVal(req.body.title, 'title', { max: 200, required: true });
  const description = strVal(req.body.description, 'description', { required: true });
  const category = enumVal(req.body.category, ['network', 'billing', 'installation', 'hardware', 'other'], 'category', 'network');
  const priority = enumVal(req.body.priority, ['low', 'medium', 'high', 'urgent'], 'priority', 'medium');

  const number = nextNumber('tickets', 'number', 'TKT');
  const r = db.prepare(`INSERT INTO tickets
    (tenant_id, number, subscriber_id, title, description, category, priority, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`)
    .run(sub.tenant_id || req.tenantId || 1, number, sub.id, title, description, category, priority, now(), now());

  audit(null, 'mobile.ticket_create', 'ticket', Number(r.lastInsertRowid), { subscriber_id: sub.id, title }, '');
  res.status(201).json({ ok: true, ticket_id: Number(r.lastInsertRowid), number });
}));

mobileRouter.get('/profile', asyncHandler((req, res) => {
  const sub = req.portalSubscriber;
  if (!sub) return res.status(401).json({ error: 'Portal session required' });
  res.json({
    account_no: sub.account_no,
    full_name: sub.full_name,
    status: sub.status,
    updated_at: sub.updated_at,
  });
}));
