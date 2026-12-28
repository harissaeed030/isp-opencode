import { Router } from 'express';
import { db } from '../db.js';
import { authRequired } from '../auth.js';
import { asyncHandler, csvResponse, strVal } from '../lib/http.js';

export const reportsRouter = Router();
reportsRouter.use(authRequired);

function monthsBack(n) {
  const out = [];
  const today = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - i, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    out.push({
      label: `${y}-${String(m + 1).padStart(2, '0')}`,
      start: new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10),
      end: new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10),
    });
  }
  return out;
}

const round = (cents) => Math.round(cents / 100) / 100;

reportsRouter.get('/revenue', asyncHandler((req, res) => {
  const months = monthsBack(Math.min(12, Math.max(3, Number(req.query.months) || 6)));
  const series = months.map((m) => {
    const billed = db.prepare('SELECT COALESCE(SUM(total_cents), 0) AS s FROM invoices WHERE issue_date >= ? AND issue_date <= ? AND status != ?')
      .get(m.start, m.end, 'void').s;
    const collected = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments WHERE received_at >= ? AND received_at <= ?')
      .get(m.start, m.end).s;
    const byMethod = db.prepare('SELECT method, COALESCE(SUM(amount_cents), 0) AS s FROM payments WHERE received_at >= ? AND received_at <= ? GROUP BY method')
      .all(m.start, m.end);
    return { month: m.label, billed: round(billed), collected: round(collected), byMethod: Object.fromEntries(byMethod.map((r) => [r.method, round(r.s)])) };
  });
  res.json({ series, total_billed: round(series.reduce((a, b) => a + b.billed * 100, 0)),
    total_collected: round(series.reduce((a, b) => a + b.collected * 100, 0)) });
}));

reportsRouter.get('/subscribers', asyncHandler((_req, res) => {
  const byStatus = db.prepare('SELECT status, COUNT(*) AS c FROM subscribers GROUP BY status').all();
  const byPlan = db.prepare(`SELECT p.id, p.name, p.code, p.price_cents, COUNT(s.id) AS total,
    SUM(CASE WHEN s.status = 'active' THEN 1 ELSE 0 END) AS active
    FROM plans p LEFT JOIN subscribers s ON s.plan_id = p.id GROUP BY p.id ORDER BY p.price_cents`).all();
  const byCity = db.prepare('SELECT city, COUNT(*) AS c FROM subscribers WHERE city != \'\' GROUP BY city ORDER BY c DESC').all();
  const growth = monthsBack(6).map((m) => ({
    month: m.label,
    new_subscribers: db.prepare('SELECT COUNT(*) AS c FROM subscribers WHERE substr(joined_at, 1, 10) >= ? AND substr(joined_at, 1, 10) <= ?').get(m.start, m.end).c,
  }));
  res.json({ byStatus, byPlan: byPlan.map((p) => ({ ...p, mrr: round((p.active || 0) * p.price_cents) })),
    byCity, growth });
}));

reportsRouter.get('/bandwidth', asyncHandler((req, res) => {
  const days = Math.min(30, Math.max(7, Number(req.query.days) || 14));
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const r = db.prepare(`SELECT COALESCE(SUM(input_octets), 0) AS rx, COALESCE(SUM(output_octets), 0) AS tx,
      COUNT(*) AS sessions FROM radius_sessions WHERE substr(start_time, 1, 10) = ?`).get(day);
    series.push({ day, upload_gb: Math.round(r.rx / 1024 ** 3 * 100) / 100,
      download_gb: Math.round(r.tx / 1024 ** 3 * 100) / 100, sessions: r.sessions });
  }
  const top = db.prepare(`SELECT s.account_no, s.full_name, p.name AS plan_name,
    COALESCE(SUM(rs.input_octets + rs.output_octets), 0) AS octets, COUNT(rs.id) AS sessions
    FROM radius_sessions rs JOIN subscribers s ON s.id = rs.subscriber_id
    LEFT JOIN plans p ON p.id = s.plan_id GROUP BY s.id ORDER BY octets DESC LIMIT 10`).all()
    .map((r) => ({ ...r, total_gb: Math.round(r.octets / 1024 ** 3 * 100) / 100 }));
  res.json({ series, top_subscribers: top });
}));

reportsRouter.get('/export/:type', asyncHandler((req, res) => {
  const type = strVal(req.params.type, 'type', { max: 30, required: true });
  if (type === 'revenue') {
    const rows = monthsBack(12).map((m) => {
      const billed = db.prepare('SELECT COALESCE(SUM(total_cents), 0) AS s FROM invoices WHERE issue_date >= ? AND issue_date <= ? AND status != ?').get(m.start, m.end, 'void').s;
      const collected = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments WHERE received_at >= ? AND received_at <= ?').get(m.start, m.end).s;
      return [m.label, (billed / 100).toFixed(2), (collected / 100).toFixed(2)];
    });
    csvResponse(res, 'revenue-report.csv', ['Month', 'Billed', 'Collected'], rows);
  } else if (type === 'subscribers') {
    const rows = db.prepare(`SELECT s.account_no, s.full_name, s.status, p.name, s.pppoe_username, s.balance_cents, s.joined_at
      FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id ORDER BY s.id`).all();
    csvResponse(res, 'subscriber-report.csv', ['Account', 'Name', 'Status', 'Plan', 'PPPoE', 'Balance', 'Joined'],
      rows.map((r) => [r.account_no, r.full_name, r.status, r.name || '', r.pppoe_username, (r.balance_cents / 100).toFixed(2), r.joined_at]));
  } else {
    const rows = db.prepare(`SELECT i.number, s.account_no, s.full_name, i.due_date, i.total_cents, i.paid_cents, i.status
      FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id
      WHERE i.status IN ('unpaid','partial') ORDER BY i.due_date`).all();
    csvResponse(res, 'collections-report.csv', ['Invoice', 'Account', 'Customer', 'Due Date', 'Total', 'Paid', 'Balance', 'Status'],
      rows.map((r) => [r.number, r.account_no, r.full_name, r.due_date, (r.total_cents / 100).toFixed(2),
        (r.paid_cents / 100).toFixed(2), ((r.total_cents - r.paid_cents) / 100).toFixed(2), r.status]));
  }
}));
