import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { asyncHandler, fail, strVal, intVal, requireFields, moneyVal, enumVal } from '../lib/http.js';
import { authRequired, requireRoles } from '../auth.js';
import { requirePermission } from '../services/security.js';
import { tenantWhere } from '../services/tenancy.js';
import {
  PROVIDERS, publicGatewayInfo, createCheckout, handleWebhook,
  reconcileBankPayment, settleTransaction,
} from '../services/payments/gateways.js';

// Public callback surface — signature verified inside handleWebhook
export const gatewayWebhookRouter = Router();
gatewayWebhookRouter.post('/webhook/:provider', asyncHandler((req, res) => {
  const provider = enumVal(req.params.provider, PROVIDERS, 'provider');
  const result = handleWebhook(provider, req.body || {}, null);
  res.json({ ok: true, duplicate: Boolean(result.duplicate), status: result.transaction?.status,
    transaction_id: result.transaction?.id, payment_id: result.payment?.id || null });
}));

export const gatewayRouter = Router();
gatewayRouter.use(authRequired);

gatewayRouter.get('/gateways', asyncHandler((req, res) => {
  const t = req.tenantId;
  res.json({
    providers: publicGatewayInfo(),
    transactions: db.prepare(`SELECT g.*, s.account_no, s.full_name FROM gateway_transactions g
      LEFT JOIN subscribers s ON s.id = g.subscriber_id
      WHERE ${tenantWhere(t, 'g')} ORDER BY g.id DESC LIMIT 100`).all(t),
    reconciliations: db.prepare(`SELECT r.*, p.reference AS payment_reference FROM reconciliation_entries r
      LEFT JOIN payments p ON p.id = r.payment_id WHERE r.tenant_id = ? ORDER BY r.id DESC LIMIT 50`).all(t),
    mandates: db.prepare(`SELECT m.*, s.account_no, s.full_name FROM recurring_mandates m
      JOIN subscribers s ON s.id = m.subscriber_id WHERE m.tenant_id = ? ORDER BY m.id DESC`).all(t),
  });
}));

gatewayRouter.post('/gateways/checkout', requirePermission('billing.write'), asyncHandler((req, res) => {
  requireFields(req.body, ['provider', 'subscriber_id', 'amount']);
  const provider = enumVal(req.body.provider, PROVIDERS, 'provider');
  const amountCents = moneyVal(req.body.amount, 'amount', { required: true });
  const result = createCheckout(provider, {
    tenantId: req.tenantId,
    subscriberId: intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true }),
    invoiceId: req.body.invoice_id ? intVal(req.body.invoice_id, 'invoice_id', { min: 1 }) : null,
    amountCents,
    idempotencyKey: req.body.idempotency_key ? strVal(req.body.idempotency_key, 'idempotency_key', { max: 120 }) : null,
  });
  audit(req.user.id, 'gateway.checkout', 'gateway_transaction', result.transaction.id, { provider }, req.ip);
  res.status(201).json(result);
}));

gatewayRouter.post('/gateways/verify/:id', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  const tx = db.prepare(`SELECT * FROM gateway_transactions WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!tx) fail(404, 'Gateway transaction not found');
  if (tx.status === 'verified') return res.json({ ok: true, duplicate: true, transaction: tx });
  const result = settleTransaction(tx, req.user.id);
  res.json({ ok: true, ...result });
}));

gatewayRouter.post('/gateways/bank/reconcile', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  requireFields(req.body, ['subscriber_id', 'amount']);
  const result = reconcileBankPayment({
    tenantId: req.tenantId,
    subscriberId: intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true }),
    invoiceId: req.body.invoice_id ? intVal(req.body.invoice_id, 'invoice_id', { min: 1 }) : null,
    amountCents: moneyVal(req.body.amount, 'amount', { required: true }),
    reference: strVal(req.body.reference, 'reference', { max: 120 }),
    gatewayTxId: req.body.gateway_transaction_id ? intVal(req.body.gateway_transaction_id, 'gateway_transaction_id', { min: 1 }) : null,
    userId: req.user.id,
  });
  res.status(201).json(result);
}));

gatewayRouter.post('/gateways/mandates', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  requireFields(req.body, ['subscriber_id', 'provider', 'mandate_ref']);
  const sub = db.prepare(`SELECT id FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true }), req.tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  const r = db.prepare(`INSERT INTO recurring_mandates (tenant_id, subscriber_id, provider, mandate_ref, status, created_at)
    VALUES (?, ?, ?, ?, 'active', ?)`)
    .run(req.tenantId, sub.id, enumVal(req.body.provider, PROVIDERS, 'provider'),
      strVal(req.body.mandate_ref, 'mandate_ref', { max: 120, required: true }), now());
  res.status(201).json({ mandate: db.prepare('SELECT * FROM recurring_mandates WHERE id = ?').get(Number(r.lastInsertRowid)) });
}));

gatewayRouter.delete('/gateways/mandates/:id', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  const row = db.prepare(`SELECT * FROM recurring_mandates WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!row) fail(404, 'Mandate not found');
  db.prepare("UPDATE recurring_mandates SET status='revoked' WHERE id=?").run(row.id);
  res.json({ ok: true });
}));
