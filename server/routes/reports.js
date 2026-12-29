import { Router } from 'express';
import { db, getSettings } from '../db.js';
import { authRequired } from '../auth.js';
import { asyncHandler, csvResponse, strVal, enumVal } from '../lib/http.js';
import { tenantWhere } from '../services/tenancy.js';
import { profitAndLoss, collectionStats, monthlyRevenue, staffPerformance } from '../services/finance.js';
import { buildXlsx } from '../lib/xlsx.js';
import { buildPdf } from '../lib/pdf.js';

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
const T = (req, alias = '') => tenantWhere(req.tenantId, alias);

reportsRouter.get('/revenue', asyncHandler((req, res) => {
  const months = monthsBack(Math.min(12, Math.max(3, Number(req.query.months) || 6)));
  const t = req.tenantId;
  const series = months.map((m) => {
    const billed = db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS s FROM invoices
      WHERE ${T(req)} AND issue_date >= ? AND issue_date <= ? AND status != 'void'`)
      .get(t, m.start, m.end).s;
    const collected = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments
      WHERE ${T(req)} AND received_at >= ? AND received_at <= ?`)
      .get(t, m.start, m.end).s;
    const byMethod = db.prepare(`SELECT method, COALESCE(SUM(amount_cents), 0) AS s FROM payments
      WHERE ${T(req)} AND received_at >= ? AND received_at <= ? GROUP BY method`)
      .all(t, m.start, m.end);
    return { month: m.label, billed: round(billed), collected: round(collected), byMethod: Object.fromEntries(byMethod.map((r) => [r.method, round(r.s)])) };
  });
  res.json({ series, total_billed: round(series.reduce((a, b) => a + b.billed * 100, 0)),
    total_collected: round(series.reduce((a, b) => a + b.collected * 100, 0)) });
}));

reportsRouter.get('/subscribers', asyncHandler((req, res) => {
  const t = req.tenantId;
  const byStatus = db.prepare(`SELECT status, COUNT(*) AS c FROM subscribers WHERE ${T(req)} GROUP BY status`).all(t);
  const byPlan = db.prepare(`SELECT p.id, p.name, p.code, p.price_cents, COUNT(s.id) AS total,
    SUM(CASE WHEN s.status = 'active' THEN 1 ELSE 0 END) AS active
    FROM plans p LEFT JOIN subscribers s ON s.plan_id = p.id AND ${T(req, 's')}
    WHERE p.tenant_id = ? GROUP BY p.id ORDER BY p.price_cents`).all(t, t);
  const byCity = db.prepare(`SELECT city, COUNT(*) AS c FROM subscribers WHERE ${T(req)} AND city != '' GROUP BY city ORDER BY c DESC`).all(t);
  const growth = monthsBack(6).map((m) => ({
    month: m.label,
    new_subscribers: db.prepare(`SELECT COUNT(*) AS c FROM subscribers
      WHERE ${T(req)} AND substr(joined_at, 1, 10) >= ? AND substr(joined_at, 1, 10) <= ?`).get(t, m.start, m.end).c,
  }));
  res.json({ byStatus, byPlan: byPlan.map((p) => ({ ...p, mrr: round((p.active || 0) * p.price_cents) })),
    byCity, growth });
}));

reportsRouter.get('/bandwidth', asyncHandler((req, res) => {
  const days = Math.min(30, Math.max(7, Number(req.query.days) || 14));
  const t = req.tenantId;
  const series = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const r = db.prepare(`SELECT COALESCE(SUM(input_octets), 0) AS rx, COALESCE(SUM(output_octets), 0) AS tx,
      COUNT(*) AS sessions FROM radius_sessions WHERE ${T(req)} AND substr(start_time, 1, 10) = ?`).get(t, day);
    series.push({ day, upload_gb: Math.round(r.rx / 1024 ** 3 * 100) / 100,
      download_gb: Math.round(r.tx / 1024 ** 3 * 100) / 100, sessions: r.sessions });
  }
  const top = db.prepare(`SELECT s.account_no, s.full_name, p.name AS plan_name,
    COALESCE(SUM(rs.input_octets + rs.output_octets), 0) AS octets, COUNT(rs.id) AS sessions
    FROM radius_sessions rs JOIN subscribers s ON s.id = rs.subscriber_id
    LEFT JOIN plans p ON p.id = s.plan_id WHERE ${T(req, 'rs')}
    GROUP BY s.id ORDER BY octets DESC LIMIT 10`).all(t)
    .map((r) => ({ ...r, total_gb: Math.round(r.octets / 1024 ** 3 * 100) / 100 }));
  res.json({ series, top_subscribers: top });
}));

reportsRouter.get('/financial', asyncHandler((req, res) => {
  const t = req.tenantId;
  const from = strVal(req.query.from, 'from', { max: 20 }) || '2000-01-01';
  const to = strVal(req.query.to, 'to', { max: 20 }) || '2999-12-31';
  res.json({
    profit_loss: profitAndLoss(t, { from, to }),
    collections: collectionStats(t),
    monthly_revenue: monthlyRevenue(t, 12),
    staff_performance: staffPerformance(t),
  });
}));

function dataset(type, tenantId) {
  if (type === 'revenue') {
    return {
      name: 'Revenue Report',
      headers: ['Month', 'Billed', 'Collected'],
      rows: monthsBack(12).map((m) => {
        const billed = db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS s FROM invoices
          WHERE tenant_id = ? AND issue_date >= ? AND issue_date <= ? AND status != 'void'`).get(tenantId, m.start, m.end).s;
        const collected = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS s FROM payments
          WHERE tenant_id = ? AND received_at >= ? AND received_at <= ?`).get(tenantId, m.start, m.end).s;
        return [m.label, (billed / 100).toFixed(2), (collected / 100).toFixed(2)];
      }),
    };
  }
  if (type === 'subscribers') {
    return {
      name: 'Subscriber Report',
      headers: ['Account', 'Name', 'Status', 'Plan', 'PPPoE', 'Balance', 'Joined'],
      rows: db.prepare(`SELECT s.account_no, s.full_name, s.status, p.name, s.pppoe_username, s.balance_cents, s.joined_at
        FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = ? ORDER BY s.id`).all(tenantId)
        .map((r) => [r.account_no, r.full_name, r.status, r.name || '', r.pppoe_username, (r.balance_cents / 100).toFixed(2), r.joined_at]),
    };
  }
  if (type === 'profit-loss') {
    const pl = profitAndLoss(tenantId);
    return {
      name: 'Profit & Loss Statement',
      headers: ['Line Item', 'Amount'],
      rows: [
        ['Period From', pl.from], ['Period To', pl.to],
        ['Revenue Collected', (pl.revenue_cents / 100).toFixed(2)],
        ['Invoices Billed', (pl.billed_cents / 100).toFixed(2)],
        ['Operating Expenses', (pl.expense_cents / 100).toFixed(2)],
        ['Net Profit', (pl.profit_cents / 100).toFixed(2)],
        ['Margin %', pl.margin_pct],
        ...pl.expenses_by_category.map((c) => [`Expense: ${c.category}`, (c.total_cents / 100).toFixed(2)]),
      ],
    };
  }
  return {
    name: 'Collections & Receivables Report',
    headers: ['Invoice', 'Account', 'Customer', 'Due Date', 'Total', 'Paid', 'Balance', 'Status'],
    rows: db.prepare(`SELECT i.number, s.account_no, s.full_name, i.due_date, i.total_cents, i.paid_cents, i.status
      FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id
      WHERE i.tenant_id = ? AND i.status IN ('unpaid','partial') ORDER BY i.due_date`).all(tenantId)
      .map((r) => [r.number, r.account_no, r.full_name, r.due_date, (r.total_cents / 100).toFixed(2),
        (r.paid_cents / 100).toFixed(2), ((r.total_cents - r.paid_cents) / 100).toFixed(2), r.status]),
  };
}

function sendReport(res, type, format, tenantId) {
  const { name, headers, rows } = dataset(type, tenantId);
  const filename = `${type}-report.${format}`;
  if (format === 'xlsx') {
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buildXlsx({ headers, rows, sheetName: name, title: name }));
  }
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buildPdf({ title: name, headers, rows,
      org: db.prepare('SELECT brand_name, name FROM tenants WHERE id = ?').get(tenantId)?.brand_name || getSettings().org_name }));
  }
  csvResponse(res, `${type}-report.csv`, headers, rows);
}

reportsRouter.get('/export/:type/:format', asyncHandler((req, res) => {
  const type = enumVal(req.params.type, ['revenue', 'subscribers', 'collections', 'profit-loss'], 'type');
  const format = enumVal(req.params.format, ['csv', 'xlsx', 'pdf'], 'format');
  return sendReport(res, type, format, req.tenantId);
}));

reportsRouter.get('/export/:type', asyncHandler((req, res) => {
  const type = enumVal(req.params.type, ['revenue', 'subscribers', 'collections', 'profit-loss'], 'type');
  const format = enumVal(req.query.format, ['csv', 'xlsx', 'pdf'], 'format', 'csv');
  return sendReport(res, type, format, req.tenantId);
}));
