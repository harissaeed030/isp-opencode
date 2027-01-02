import { db, now, nextNumber, getSettings, audit } from '../db.js';
import { fail } from '../lib/http.js';
import { sendPaymentReceipt } from './notifications.js';

const today = () => new Date().toISOString().slice(0, 10);

export function addDays(date, days) {
  const d = new Date(date + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function monthBounds(date = new Date()) {
  const d = new Date(date);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
  return { start, end, label: `${year}-${String(month + 1).padStart(2, '0')}` };
}

export function recomputeInvoice(invoiceId) {
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
  if (!invoice) return;
  const items = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS subtotal FROM invoice_items WHERE invoice_id = ?').get(invoiceId);
  const payments = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS paid FROM payments WHERE invoice_id = ?').get(invoiceId);
  const discount = Math.max(0, Math.round(Number(invoice.discount_cents) || 0));
  const subtotal = Math.max(0, Math.round(items.subtotal) - discount);
  const taxRate = invoice.tax_rate_snapshot !== null && invoice.tax_rate_snapshot !== undefined
    ? Number(invoice.tax_rate_snapshot) : (Number(getSettings().tax_rate) || 0);
  const taxCents = Math.round((subtotal * taxRate) / 100);
  const total = subtotal + taxCents;
  const paid = Math.min(Math.round(payments.paid), total);
  let status = invoice.status;
  if (status !== 'void') status = paid >= total && total > 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
  db.prepare(`UPDATE invoices SET subtotal_cents = ?, tax_cents = ?, total_cents = ?, paid_cents = ?, status = ?, updated_at = ?
              WHERE id = ?`).run(subtotal, taxCents, total, paid, status, now(), invoiceId);
}

export function recomputeSubscriberBalance(subscriberId) {
  const billed = db.prepare('SELECT COALESCE(SUM(total_cents), 0) AS s FROM invoices WHERE subscriber_id = ? AND status != ?')
    .get(subscriberId, 'void').s;
  const paid = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments WHERE subscriber_id = ?')
    .get(subscriberId).s;
  db.prepare('UPDATE subscribers SET balance_cents = ? WHERE id = ?').run(Math.round(billed - paid), subscriberId);
}

export function decorateInvoice(inv) {
  const t = today();
  return {
    ...inv,
    is_overdue: inv.status !== 'paid' && inv.status !== 'void' && inv.due_date < t,
    days_overdue: inv.due_date < t && inv.status !== 'paid' && inv.status !== 'void'
      ? Math.floor((Date.parse(t) - Date.parse(inv.due_date)) / 86400000) : 0,
  };
}

export function createInvoiceForSubscriber(subscriberId, periodStart, periodEnd, opts = {}) {
  const sub = db.prepare('SELECT * FROM subscribers WHERE id = ?').get(subscriberId);
  if (!sub) fail(404, 'Subscriber not found');
  if (opts.tenantId !== undefined && opts.tenantId !== null && Number(sub.tenant_id) !== Number(opts.tenantId)) {
    fail(404, 'Subscriber not found');
  }
  const plan = sub.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(sub.plan_id) : null;
  const prefix = getSettings().invoice_prefix || 'INV';
  const dueDays = Number(getSettings().billing_due_days) || 14;
  const issueDate = opts.issue_date || today();
  const dueDate = opts.due_date || addDays(issueDate, dueDays);
  const number = nextNumber('invoices', 'number', `${prefix}-${new Date().getUTCFullYear()}`);
  const description = opts.description || `${plan ? plan.name : 'Internet Service'} — ${periodStart} to ${periodEnd}`;
  const unitPrice = opts.unit_price_cents !== undefined ? opts.unit_price_cents : (plan ? plan.price_cents : 0);
  const quantity = opts.quantity ?? 1;
  const ts = now();
  const tenantId = Number(sub.tenant_id) || Number(opts.tenantId) || 1;

  const currency = opts.currency || sub.billing_currency || getSettings().currency || 'USD';
  const taxRate = opts.tax_rate !== undefined ? Number(opts.tax_rate) : (Number(getSettings().tax_rate) || 0);
  const discountCents = Math.max(0, Math.round(Number(opts.discount_cents) || 0));
  const result = db.prepare(`INSERT INTO invoices
    (tenant_id, number, subscriber_id, period_start, period_end, issue_date, due_date, notes, currency,
     tax_rate_snapshot, discount_cents, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tenantId, number, subscriberId, periodStart, periodEnd, issueDate, dueDate, opts.notes || '',
      currency, taxRate, discountCents, ts, ts);
  const invoiceId = Number(result.lastInsertRowid);

  db.prepare(`INSERT INTO invoice_items (tenant_id, invoice_id, description, quantity, unit_price_cents, amount_cents)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(tenantId, invoiceId, description, quantity, unitPrice, Math.round(unitPrice * quantity));

  if (Array.isArray(opts.extraItems)) {
    for (const item of opts.extraItems) {
      const q = Number(item.quantity) || 1;
      const p = Math.round((Number(item.unit_price) || 0) * 100);
      db.prepare(`INSERT INTO invoice_items (tenant_id, invoice_id, description, quantity, unit_price_cents, amount_cents)
                  VALUES (?, ?, ?, ?, ?, ?)`).run(tenantId, invoiceId, String(item.description || 'Additional charge'), q, p, Math.round(q * p));
    }
  }
  recomputeInvoice(invoiceId);
  recomputeSubscriberBalance(subscriberId);
  return db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId);
}

export function runBillingCycle({ period = monthBounds().label, subscriberIds = null, userId = null, tenantId = null } = {}) {
  const [year, mon] = period.split('-').map(Number);
  if (!year || !mon || mon < 1 || mon > 12) fail(400, 'period must be YYYY-MM');
  const start = new Date(Date.UTC(year, mon - 1, 1)).toISOString().slice(0, 10);
  const end = new Date(Date.UTC(year, mon, 0)).toISOString().slice(0, 10);

  let subs = tenantId
    ? db.prepare("SELECT * FROM subscribers WHERE status = 'active' AND tenant_id = ?").all(tenantId)
    : db.prepare("SELECT * FROM subscribers WHERE status = 'active'").all();
  if (Array.isArray(subscriberIds) && subscriberIds.length) {
    const set = new Set(subscriberIds.map(Number));
    subs = subs.filter((s) => set.has(s.id));
  }

  const created = [];
  const skipped = [];
  for (const sub of subs) {
    const existing = db.prepare('SELECT id FROM invoices WHERE subscriber_id = ? AND period_start = ? AND status != ? LIMIT 1')
      .get(sub.id, start, 'void');
    if (existing) {
      skipped.push(sub.id);
      continue;
    }
    const inv = createInvoiceForSubscriber(sub.id, start, end);
    created.push(inv.id);
    audit(userId, 'billing.run', 'invoice', inv.id, { subscriber_id: sub.id, period });
  }
  return { period, created: created.length, skipped: skipped.length, invoiceIds: created };
}

export function recordPayment({ subscriberId, invoiceId = null, amountCents, method = 'cash', referenceNo = '', receivedAt = null, notes = '', userId = null, tenantId = null }) {
  if (amountCents <= 0) fail(400, 'Payment amount must be greater than zero');
  const sub = tenantId
    ? db.prepare('SELECT id, tenant_id FROM subscribers WHERE id = ? AND tenant_id = ?').get(subscriberId, tenantId)
    : db.prepare('SELECT id, tenant_id FROM subscribers WHERE id = ?').get(subscriberId);
  if (!sub) fail(404, 'Subscriber not found');
  const effectiveTenant = Number(sub.tenant_id) || Number(tenantId) || 1;

  let targetInvoiceId = invoiceId ? Number(invoiceId) : null;
  if (targetInvoiceId) {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ?').get(targetInvoiceId, subscriberId);
    if (!inv) fail(404, 'Invoice not found for this subscriber');
    if (inv.status === 'paid' || inv.status === 'void') fail(400, 'Invoice is already settled or void');
  } else {
    const oldest = db.prepare(`SELECT id FROM invoices WHERE subscriber_id = ? AND status IN ('unpaid', 'partial', 'overdue')
                               AND total_cents > paid_cents ORDER BY due_date ASC, id ASC LIMIT 1`).get(subscriberId);
    targetInvoiceId = oldest ? oldest.id : null;
  }

  const prefix = getSettings().payment_prefix || 'PAY';
  const reference = nextNumber('payments', 'reference', `${prefix}-${new Date().getUTCFullYear()}`);
  const ts = now();
  const res = db.prepare(`INSERT INTO payments
    (tenant_id, reference, invoice_id, subscriber_id, amount_cents, method, reference_no, received_at, recorded_by, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(effectiveTenant, reference, targetInvoiceId, subscriberId, amountCents, method, referenceNo || '',
      receivedAt || ts.slice(0, 10), userId || null, notes || '', ts);

  if (targetInvoiceId) recomputeInvoice(targetInvoiceId);
  recomputeSubscriberBalance(subscriberId);
  audit(userId, 'payment.create', 'payment', Number(res.lastInsertRowid), { subscriber_id: subscriberId, amount_cents: amountCents });
  sendPaymentReceipt(db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(res.lastInsertRowid)));

  return db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(res.lastInsertRowid));
}
