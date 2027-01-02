import { Router } from 'express';
import { db, getSettings } from '../db.js';
import { authRequired } from '../auth.js';
import { asyncHandler } from '../lib/http.js';
import { monthBounds } from '../services/billing.js';

export const dashboardRouter = Router();
dashboardRouter.use(authRequired);

const money = (cents) => Math.round((Number(cents) || 0) / 100 * 100) / 100;

dashboardRouter.get('/', asyncHandler((req, res) => {
  const settings = getSettings();
  const t = req.tenantId;
  const today = new Date().toISOString().slice(0, 10);
  const byStatus = db.prepare('SELECT status, COUNT(*) AS c FROM subscribers WHERE tenant_id = ? GROUP BY status').all(t);
  const statusCounts = Object.fromEntries(byStatus.map((r) => [r.status, r.c]));
  const activeSubs = statusCounts.active || 0;

  const planMix = db.prepare(`SELECT p.name, p.code, COUNT(s.id) AS subscribers, p.price_cents
                              FROM plans p LEFT JOIN subscribers s ON s.plan_id = p.id AND s.tenant_id = p.tenant_id AND s.status = 'active'
                              WHERE p.active = 1 AND p.tenant_id = ? GROUP BY p.id ORDER BY p.id`).all(t);
  const mrrCents = planMix.reduce((sum, p) => sum + p.subscribers * p.price_cents, 0);

  const invoiceStats = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN status != 'void' THEN total_cents END), 0) AS billed_cents,
      COALESCE(SUM(paid_cents), 0) AS collected_cents,
      COALESCE(SUM(CASE WHEN status IN ('unpaid','partial') AND due_date < ? THEN total_cents - paid_cents END), 0) AS overdue_cents,
      COALESCE(SUM(CASE WHEN status IN ('unpaid','partial') THEN total_cents - paid_cents END), 0) AS outstanding_cents
    FROM invoices WHERE tenant_id = ?`).get(today, t);

  const revenue = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - i, 1));
    const label = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    const billed = db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS s FROM invoices
                               WHERE tenant_id = ? AND issue_date >= ? AND issue_date <= ? AND status != 'void'`).get(t, start, end).s;
    const collected = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments
                                  WHERE tenant_id = ? AND received_at >= ? AND received_at <= ?`).get(t, start, end).s;
    const newSubs = db.prepare(`SELECT COUNT(*) AS c FROM subscribers WHERE tenant_id = ? AND substr(joined_at, 1, 10) >= ? AND substr(joined_at, 1, 10) <= ?`).get(t, start, end).c;
    revenue.push({ month: label, billed: money(billed), collected: money(collected), new_subscribers: newSubs });
  }

  const sessionStats = db.prepare(`SELECT
      COUNT(*) AS active_sessions,
      COALESCE(SUM(input_octets + output_octets), 0) AS total_octets
    FROM radius_sessions WHERE tenant_id = ? AND status = 'active'`).get(t);
  const traffic7d = [];
  for (let i = 6; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const row = db.prepare(`SELECT COALESCE(SUM(input_octets), 0) AS rx, COALESCE(SUM(output_octets), 0) AS tx
                            FROM radius_sessions WHERE tenant_id = ? AND substr(start_time, 1, 10) = ?`).get(t, day);
    traffic7d.push({
      day,
      download_gb: Math.round(row.tx / 1024 ** 3 * 100) / 100,
      upload_gb: Math.round(row.rx / 1024 ** 3 * 100) / 100,
    });
  }

  const ticketStats = db.prepare('SELECT status, COUNT(*) AS c FROM tickets WHERE tenant_id = ? GROUP BY status').all(t);
  const ticketByStatus = Object.fromEntries(ticketStats.map((r) => [r.status, r.c]));
  const ticketPriority = db.prepare("SELECT priority, COUNT(*) AS c FROM tickets WHERE tenant_id = ? AND status NOT IN ('resolved','closed') GROUP BY priority").all(t);

  const recentInvoices = db.prepare(`SELECT i.id, i.number, i.total_cents, i.paid_cents, i.status, i.due_date, i.created_at,
      s.account_no, s.full_name FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id
      WHERE i.tenant_id = ? ORDER BY i.id DESC LIMIT 6`).all(t);
  const recentPayments = db.prepare(`SELECT p.id, p.reference, p.amount_cents, p.method, p.received_at,
      s.account_no, s.full_name FROM payments p JOIN subscribers s ON s.id = p.subscriber_id
      WHERE p.tenant_id = ? ORDER BY p.id DESC LIMIT 6`).all(t);
  const recentTickets = db.prepare(`SELECT t.id, t.number, t.title, t.priority, t.status, t.created_at,
      s.account_no, s.full_name FROM tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id
      WHERE t.tenant_id = ? ORDER BY t.id DESC LIMIT 6`).all(t);
  const nasStatus = db.prepare(`SELECT id, name, short_name, ip_address, type, status, last_seen_at FROM nas_devices
    WHERE tenant_id = ? ORDER BY id`).all(t);

  res.json({
    currency_symbol: settings.currency_symbol,
    currency: settings.currency,
    kpis: {
      active_subscribers: activeSubs,
      total_subscribers: byStatus.reduce((a, b) => a + b.c, 0),
      suspended_subscribers: statusCounts.suspended || 0,
      pending_subscribers: statusCounts.pending || 0,
      expired_subscribers: statusCounts.expired || 0,
      mrr: money(mrrCents),
      arr: money(mrrCents * 12),
      billed_total: money(invoiceStats.billed_cents),
      collected_total: money(invoiceStats.collected_cents),
      outstanding: money(invoiceStats.outstanding_cents),
      overdue: money(invoiceStats.overdue_cents),
      active_sessions: sessionStats.active_sessions,
      traffic_total_gb: Math.round(sessionStats.total_octets / 1024 ** 3 * 10) / 10,
      open_tickets: (ticketByStatus.open || 0) + (ticketByStatus.in_progress || 0) + (ticketByStatus.waiting || 0),
      urgent_tickets: ticketPriority.find((x) => x.priority === 'urgent')?.c || 0,
      collection_rate: invoiceStats.billed_cents > 0
        ? Math.round(invoiceStats.collected_cents / invoiceStats.billed_cents * 1000) / 10 : 100,
    },
    revenue,
    traffic7d,
    planMix: planMix.map((p) => ({ ...p, mrr: money(p.subscribers * p.price_cents) })),
    ticketByStatus,
    ticketPriority,
    recentInvoices,
    recentPayments,
    recentTickets,
    nasStatus,
    currentPeriod: monthBounds(),
  });
}));
