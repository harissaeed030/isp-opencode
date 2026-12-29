import { Router } from 'express';
import { db, audit } from '../db.js';
import { asyncHandler, fail, requireFields, strVal, intVal, moneyVal, enumVal } from '../lib/http.js';
import { authRequired, requireRoles } from '../auth.js';
import { requirePermission } from '../services/security.js';
import { tenantWhere } from '../services/tenancy.js';
import { recomputeInvoice } from '../services/billing.js';
import {
  listCurrencies, convertCurrency, recordExpense,
  dailyRevenue, monthlyRevenue, profitAndLoss, collectionStats, staffPerformance, reconciliationSummary,
} from '../services/finance.js';

export const financeRouter = Router();
financeRouter.use(authRequired);

financeRouter.get('/finance/overview', requirePermission('billing.read'), asyncHandler((req, res) => {
  const t = req.tenantId;
  res.json({
    currencies: listCurrencies(),
    daily_revenue: dailyRevenue(t, 30),
    monthly_revenue: monthlyRevenue(t, 12),
    profit_loss: profitAndLoss(t, req.query),
    collections: collectionStats(t),
    reconciliation: reconciliationSummary(t),
    staff_performance: staffPerformance(t),
    expenses: db.prepare('SELECT * FROM expenses WHERE tenant_id = ? ORDER BY incurred_at DESC, id DESC LIMIT 100').all(t),
  });
}));

financeRouter.get('/finance/expenses', requirePermission('billing.read'), asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM expenses WHERE tenant_id = ? ORDER BY id DESC').all(req.tenantId) });
}));

financeRouter.post('/finance/expenses', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  requireFields(req.body, ['description', 'amount']);
  const expense = recordExpense({
    tenantId: req.tenantId,
    category: strVal(req.body.category, 'category', { max: 60, def: 'operations' }),
    description: strVal(req.body.description, 'description', { max: 300, required: true }),
    amountCents: moneyVal(req.body.amount, 'amount', { required: true }),
    currency: strVal(req.body.currency, 'currency', { max: 10 }) || undefined,
    incurredAt: strVal(req.body.incurred_at, 'incurred_at', { max: 20 }) || undefined,
    reference: strVal(req.body.reference, 'reference', { max: 100 }),
    userId: req.user.id,
  });
  res.status(201).json({ expense });
}));

financeRouter.delete('/finance/expenses/:id', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  const row = db.prepare(`SELECT * FROM expenses WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!row) fail(404, 'Expense not found');
  db.prepare('DELETE FROM expenses WHERE id = ?').run(row.id);
  audit(req.user.id, 'finance.expense_delete', 'expense', row.id, {}, req.ip);
  res.json({ ok: true });
}));

financeRouter.put('/invoices/:id/finance', requireRoles('admin', 'billing', 'super_admin'), asyncHandler((req, res) => {
  const inv = db.prepare(`SELECT * FROM invoices WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(intVal(req.params.id, 'id', { min: 1, required: true }), req.tenantId);
  if (!inv) fail(404, 'Invoice not found');
  const codes = listCurrencies().map((c) => c.code);
  db.prepare('UPDATE invoices SET discount_cents=?, tax_rate_snapshot=?, currency=?, updated_at=? WHERE id=?')
    .run(req.body.discount !== undefined ? moneyVal(req.body.discount, 'discount') : inv.discount_cents,
      req.body.tax_rate !== undefined ? Number(req.body.tax_rate) : (inv.tax_rate_snapshot ?? 0),
      req.body.currency ? enumVal(req.body.currency, codes, 'currency') : inv.currency,
      new Date().toISOString(), inv.id);
  recomputeInvoice(inv.id);
  res.json({ invoice: db.prepare('SELECT * FROM invoices WHERE id = ?').get(inv.id) });
}));

financeRouter.get('/finance/convert', requirePermission('billing.read'), asyncHandler((req, res) => {
  const amount = Math.round(Number(req.query.amount) || 0);
  const from = strVal(req.query.from, 'from', { max: 10, def: 'USD' });
  const to = strVal(req.query.to, 'to', { max: 10, def: 'PKR' });
  res.json({ from, to, amount_cents: amount, converted_cents: convertCurrency(amount, from, to) });
}));
