import { db, now, audit, getSettings } from '../db.js';
import { fail } from '../lib/http.js';
import { monthBounds, addDays } from './billing.js';

export function listCurrencies() {
  return db.prepare('SELECT * FROM currencies ORDER BY code').all();
}

export function convertCurrency(amountCents, from, to) {
  const rows = db.prepare('SELECT * FROM currencies').all();
  const src = rows.find((r) => r.code === from) || rows.find((r) => r.code === getSettings().currency);
  const dst = rows.find((r) => r.code === to);
  if (!src || !dst) fail(400, 'Unknown currency');
  return Math.round((Number(amountCents) / Number(src.rate_to_usd || 1)) * Number(dst.rate_to_usd || 1));
}

export function formatCurrency(amountCents, code) {
  const c = db.prepare('SELECT * FROM currencies WHERE code = ?').get(code || getSettings().currency);
  return `${c?.symbol || code || '$'}${(Number(amountCents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function recordExpense({ tenantId, category, description, amountCents, currency, incurredAt, reference, userId }) {
  const r = db.prepare(`INSERT INTO expenses (tenant_id, category, description, amount_cents, currency,
    incurred_at, reference, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tenantId, category, description, amountCents, currency || getSettings().currency,
      incurredAt || now().slice(0, 10), reference || '', userId, now());
  audit(userId, 'finance.expense_create', 'expense', Number(r.lastInsertRowid), { amount_cents: amountCents });
  return db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(r.lastInsertRowid));
}

export function dailyRevenue(tenantId, days = 30) {
  const since = addDays(now().slice(0, 10), -days);
  return db.prepare(`SELECT received_at AS day, SUM(amount_cents) AS total_cents, COUNT(*) AS count
    FROM payments WHERE tenant_id = ? AND received_at >= ? GROUP BY received_at ORDER BY received_at`)
    .all(tenantId, since);
}

export function monthlyRevenue(tenantId, months = 12) {
  const since = `${monthBounds().label}`;
  const start = new Date();
  start.setUTCMonth(start.getUTCMonth() - months);
  return db.prepare(`SELECT substr(received_at, 1, 7) AS month, SUM(amount_cents) AS total_cents, COUNT(*) AS count
    FROM payments WHERE tenant_id = ? AND received_at >= ? GROUP BY month ORDER BY month`)
    .all(tenantId, start.toISOString().slice(0, 7));
}

export function profitAndLoss(tenantId, { from = '2000-01-01', to = '2999-12-31' } = {}) {
  const revenue = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS total FROM payments
    WHERE tenant_id = ? AND received_at BETWEEN ? AND ?`).get(tenantId, from, to).total;
  const invoiceTotal = db.prepare(`SELECT COALESCE(SUM(total_cents),0) AS total FROM invoices
    WHERE tenant_id = ? AND status != 'void' AND issue_date BETWEEN ? AND ?`).get(tenantId, from, to).total;
  const expenses = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS total FROM expenses
    WHERE tenant_id = ? AND incurred_at BETWEEN ? AND ?`).get(tenantId, from, to).total;
  const byCategory = db.prepare(`SELECT category, SUM(amount_cents) AS total_cents, COUNT(*) AS count
    FROM expenses WHERE tenant_id = ? AND incurred_at BETWEEN ? AND ? GROUP BY category ORDER BY total_cents DESC`)
    .all(tenantId, from, to);
  return { from, to, revenue_cents: revenue, billed_cents: invoiceTotal,
    expense_cents: expenses, profit_cents: revenue - expenses,
    margin_pct: revenue > 0 ? Number((((revenue - expenses) / revenue) * 100).toFixed(2)) : 0,
    expenses_by_category: byCategory };
}

export function collectionStats(tenantId) {
  const totalBilled = db.prepare("SELECT COALESCE(SUM(total_cents),0) AS v FROM invoices WHERE tenant_id = ? AND status != 'void'").get(tenantId).v;
  const totalPaid = db.prepare(`SELECT COALESCE(SUM(p.amount_cents),0) AS v FROM payments p
    JOIN invoices i ON i.id = p.invoice_id WHERE i.tenant_id = ?`).get(tenantId).v;
  const outstanding = db.prepare(`SELECT COALESCE(SUM(total_cents - paid_cents),0) AS v FROM invoices
    WHERE tenant_id = ? AND status IN ('unpaid','partial')`).get(tenantId).v;
  const byMethod = db.prepare('SELECT method, SUM(amount_cents) AS total_cents, COUNT(*) AS count FROM payments WHERE tenant_id = ? GROUP BY method ORDER BY total_cents DESC').all(tenantId);
  return { billed_cents: totalBilled, collected_cents: totalPaid, outstanding_cents: outstanding,
    collection_rate_pct: totalBilled > 0 ? Number(((totalPaid / totalBilled) * 100).toFixed(2)) : 0,
    by_method: byMethod };
}

export function staffPerformance(tenantId) {
  return db.prepare(`SELECT u.id, u.username, u.full_name, u.role,
    (SELECT COUNT(*) FROM payments p WHERE p.recorded_by = u.id) AS payments_recorded,
    (SELECT COALESCE(SUM(p.amount_cents),0) FROM payments p WHERE p.recorded_by = u.id) AS payments_cents,
    (SELECT COUNT(*) FROM tickets t WHERE t.assigned_to = u.id AND t.status IN ('resolved','closed')) AS tickets_resolved,
    (SELECT COUNT(*) FROM audit_logs a WHERE a.user_id = u.id) AS audit_actions
    FROM users u WHERE u.tenant_id = ? ORDER BY payments_cents DESC, tickets_resolved DESC`).all(tenantId);
}

export function reconciliationSummary(tenantId) {
  return {
    gateway_cents: db.prepare("SELECT COALESCE(SUM(amount_cents),0) AS v FROM gateway_transactions WHERE tenant_id = ? AND status = 'verified'").get(tenantId).v,
    matched_count: db.prepare('SELECT COUNT(*) AS c FROM reconciliation_entries WHERE tenant_id = ?').get(tenantId).c,
    pending_count: db.prepare("SELECT COUNT(*) AS c FROM gateway_transactions WHERE tenant_id = ? AND status = 'pending'").get(tenantId).c,
    unmatched: db.prepare(`SELECT g.* FROM gateway_transactions g
      LEFT JOIN reconciliation_entries r ON r.gateway_transaction_id = g.id
      WHERE g.tenant_id = ? AND g.status = 'verified' AND r.id IS NULL`).all(tenantId),
  };
}
