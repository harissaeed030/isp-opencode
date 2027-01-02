import { db, now, migrationStatus } from '../../db.js';
import { profitAndLoss, collectionStats } from '../finance.js';
import {
  forecastRevenue, forecastBandwidth, churnRisk, forecastInventory,
  lastMonthLabels,
} from './forecast.js';

const money = (cents) => Math.round((Number(cents) || 0)) / 100;

/**
 * Safe, allow-listed tools available to AI agents.
 * Every tool is read-only, tenant-scoped, bounded in size, and returns plain JSON.
 */
export const TOOLS = {
  network_overview: {
    description: 'NAS device health, active RADIUS sessions, 7-day traffic and network events',
    keywords: ['network', 'nas', 'session', 'bandwidth', 'traffic', 'outage', 'down', 'router', 'radius', 'latency'],
    handler({ tenantId }) {
      const nas = db.prepare(`SELECT status, COUNT(*) AS c FROM nas_devices WHERE tenant_id = ? GROUP BY status`).all(tenantId);
      const sessions = db.prepare(`SELECT COUNT(*) AS active, COALESCE(SUM(input_octets + output_octets),0) AS octets
        FROM radius_sessions WHERE tenant_id = ? AND status = 'active'`).get(tenantId);
      const sinceDate = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
      const traffic7d = db.prepare(`SELECT COALESCE(SUM(input_octets + output_octets),0) AS octets, COUNT(*) AS sessions
        FROM radius_sessions WHERE tenant_id = ? AND substr(start_time,1,10) >= ?`).get(tenantId, sinceDate);
      const events = db.prepare(`SELECT COUNT(*) AS c FROM network_events
        WHERE tenant_id = ? AND status IN ('active','scheduled')`).get(tenantId).c;
      const incidents = db.prepare(`SELECT COUNT(*) AS c FROM network_incidents
        WHERE tenant_id = ? AND status = 'open'`).get(tenantId).c;
      const offline = db.prepare(`SELECT id, name, short_name, status, last_seen_at FROM nas_devices
        WHERE tenant_id = ? AND status != 'active' LIMIT 10`).all(tenantId);
      const downTargets = db.prepare(`SELECT id, name, host, status, last_latency_ms FROM monitor_targets
        WHERE tenant_id = ? AND status = 'down' LIMIT 10`).all(tenantId);
      return {
        nas_by_status: Object.fromEntries(nas.map((r) => [r.status, r.c])),
        offline_nas: offline,
        active_sessions: sessions.active,
        active_traffic_gb: Math.round((sessions.octets / 1024 ** 3) * 100) / 100,
        traffic_7d_gb: Math.round((traffic7d.octets / 1024 ** 3) * 100) / 100,
        sessions_7d: traffic7d.sessions,
        open_events: events,
        open_incidents: incidents,
        down_targets: downTargets,
      };
    },
  },
  billing_summary: {
    description: 'Invoice, collection, overdue and top-debtor summary',
    keywords: ['billing', 'invoice', 'payment', 'overdue', 'outstanding', 'debt', 'collection', 'revenue', 'money', 'unpaid'],
    handler({ tenantId }) {
      const stats = db.prepare(`SELECT
          COALESCE(SUM(CASE WHEN status != 'void' THEN total_cents END),0) AS billed_cents,
          COALESCE(SUM(paid_cents),0) AS collected_cents,
          COALESCE(SUM(CASE WHEN status IN ('unpaid','partial') THEN total_cents - paid_cents END),0) AS outstanding_cents,
          COALESCE(SUM(CASE WHEN status IN ('unpaid','partial') AND due_date < date('now') THEN total_cents - paid_cents END),0) AS overdue_cents,
          SUM(CASE WHEN status = 'unpaid' THEN 1 ELSE 0 END) AS unpaid_count,
          SUM(CASE WHEN status = 'partial' THEN 1 ELSE 0 END) AS partial_count
        FROM invoices WHERE tenant_id = ?`).get(tenantId);
      const debtors = db.prepare(`SELECT s.id, s.account_no, s.full_name,
          CAST(SUM(i.total_cents - i.paid_cents) AS INTEGER) AS outstanding_cents
        FROM invoices i JOIN subscribers s ON s.id = i.subscriber_id
        WHERE i.tenant_id = ? AND i.status IN ('unpaid','partial') AND i.total_cents > i.paid_cents
        GROUP BY s.id ORDER BY outstanding_cents DESC LIMIT 5`).all(tenantId);
      const collections = collectionStats(tenantId);
      return { ...stats, collection_rate_pct: collections.collection_rate_pct, top_debtors: debtors };
    },
  },
  revenue_forecast: {
    description: 'Billed and collected revenue history with linear forecast',
    keywords: ['forecast', 'predict', 'next month', 'revenue', 'projection', 'growth', 'trend'],
    handler({ tenantId }) {
      return forecastRevenue(tenantId);
    },
  },
  support_overview: {
    description: 'Ticket queue breakdown, SLA risk and oldest open tickets',
    keywords: ['ticket', 'support', 'complaint', 'helpdesk', 'sla', 'customer issue', 'open tickets'],
    handler({ tenantId }) {
      const byStatus = db.prepare(`SELECT status, COUNT(*) AS c FROM tickets WHERE tenant_id = ? GROUP BY status`).all(tenantId);
      const byPriority = db.prepare(`SELECT priority, COUNT(*) AS c FROM tickets
        WHERE tenant_id = ? AND status NOT IN ('resolved','closed') GROUP BY priority`).all(tenantId);
      const oldest = db.prepare(`SELECT t.id, t.number, t.title, t.priority, t.status, t.created_at, t.due_at, s.account_no
        FROM tickets t LEFT JOIN subscribers s ON s.id = t.subscriber_id
        WHERE t.tenant_id = ? AND t.status NOT IN ('resolved','closed')
        ORDER BY t.created_at ASC LIMIT 5`).all(tenantId);
      const overdue = db.prepare(`SELECT COUNT(*) AS c FROM tickets
        WHERE tenant_id = ? AND status NOT IN ('resolved','closed') AND due_at IS NOT NULL AND due_at < ?`)
        .get(tenantId, now()).c;
      return {
        by_status: Object.fromEntries(byStatus.map((r) => [r.status, r.c])),
        open_by_priority: Object.fromEntries(byPriority.map((r) => [r.priority, r.c])),
        overdue_tickets: overdue,
        oldest_open: oldest,
      };
    },
  },
  kb_search: {
    description: 'Search published knowledge base articles by keyword',
    keywords: ['how to', 'guide', 'article', 'knowledge', 'documentation', 'fix', 'troubleshoot', 'kb'],
    handler({ tenantId, args }) {
      const q = String(args.q || '').trim().slice(0, 80);
      if (!q) {
        const recent = db.prepare(`SELECT id, title, slug, summary FROM kb_articles
          WHERE tenant_id = ? AND status = 'published' ORDER BY updated_at DESC LIMIT 5`).all(tenantId);
        return { query: '', results: recent };
      }
      const params = [tenantId];
      const stop = new Set(['the', 'a', 'an', 'to', 'of', 'and', 'or', 'for', 'is', 'are', 'my', 'me', 'show', 'how', 'guide', 'please', 'customer', 'says', 'help', 'need', 'with', 'on', 'in']);
      const terms = q.toLowerCase().split(/[\s,.;:!?]+/).filter((t) => t.length > 1 && !stop.has(t)).slice(0, 6);
      if (!terms.length) return { query: q, results: [] };
      const clauses = terms.map((term) => {
        const like = `%${term}%`;
        params.push(like, like, like, like);
        return '(title LIKE ? OR summary LIKE ? OR body LIKE ? OR tags LIKE ?)';
      });
      const results = db.prepare(`SELECT id, title, slug, summary FROM kb_articles
        WHERE tenant_id = ? AND status = 'published' AND (${clauses.join(' OR ')})
        ORDER BY views DESC, updated_at DESC LIMIT 5`).all(...params);
      return { query: q, results };
    },
  },
  inventory_status: {
    description: 'Stock levels, low-stock items, assigned equipment and stock value',
    keywords: ['inventory', 'stock', 'warehouse', 'device', 'cpe', 'ont', 'router', 'sku', 'reorder', 'equipment'],
    handler({ tenantId }) {
      const summary = db.prepare(`SELECT COUNT(*) AS sku_count, COALESCE(SUM(stock_qty),0) AS units_in_stock,
          COALESCE(SUM(stock_qty * unit_price_cents),0) AS stock_value_cents FROM inventory_items WHERE tenant_id = ?`).get(tenantId);
      const lowStock = db.prepare(`SELECT id, sku, name, category, stock_qty, min_stock FROM inventory_items
        WHERE tenant_id = ? AND stock_qty <= min_stock ORDER BY stock_qty ASC LIMIT 10`).all(tenantId);
      const assigned = db.prepare(`SELECT COUNT(*) AS c FROM asset_assignments
        WHERE tenant_id = ? AND status = 'assigned'`).get(tenantId).c;
      return { ...summary, stock_value: money(summary.stock_value_cents), low_stock_count: lowStock.length, low_stock: lowStock, assigned_assets: assigned };
    },
  },
  inventory_forecast: {
    description: 'Stock-out projections and reorder recommendations',
    keywords: ['inventory forecast', 'stockout', 'stock out', 'reorder', 'consume', 'demand', 'inventory prediction'],
    handler({ tenantId }) {
      return forecastInventory(tenantId);
    },
  },
  security_overview: {
    description: 'Failed logins, security events, locked accounts, MFA and session posture',
    keywords: ['security', 'login', 'failed', 'attack', 'lockout', '2fa', 'mfa', 'audit', 'suspicious', 'breach', 'ip'],
    handler({ tenantId }) {
      const since = new Date(Date.now() - 7 * 86400000).toISOString();
      const failedLogins = db.prepare(`SELECT COUNT(*) AS c FROM login_history
        WHERE tenant_id = ? AND status = 'failed' AND created_at >= ?`).get(tenantId, since).c;
      const events = db.prepare(`SELECT severity, COUNT(*) AS c FROM security_events
        WHERE tenant_id = ? AND created_at >= ? GROUP BY severity`).all(tenantId, since);
      const recentEvents = db.prepare(`SELECT kind, severity, ip_address, detail, created_at FROM security_events
        WHERE tenant_id = ? ORDER BY id DESC LIMIT 8`).all(tenantId);
      const locked = db.prepare(`SELECT COUNT(*) AS c FROM users
        WHERE tenant_id = ? AND locked_until IS NOT NULL AND locked_until > ?`).get(tenantId, now()).c;
      const mfa = db.prepare(`SELECT SUM(CASE WHEN two_factor_enabled = 1 THEN 1 ELSE 0 END) AS enabled, COUNT(*) AS total
        FROM users WHERE tenant_id = ? AND active = 1`).get(tenantId);
      const sessions = db.prepare(`SELECT COUNT(*) AS c FROM user_sessions
        WHERE tenant_id = ? AND revoked_at IS NULL AND expires_at > ?`).get(tenantId, now()).c;
      return {
        failed_logins_7d: failedLogins,
        active_lockouts: locked,
        mfa_enabled_users: mfa.enabled || 0,
        active_users: mfa.total || 0,
        active_sessions: sessions,
        security_events_by_severity_7d: Object.fromEntries(events.map((r) => [r.severity, r.c])),
        recent_events: recentEvents,
      };
    },
  },
  finance_overview: {
    description: 'Profit and loss, expenses by category, collections and reconciliation',
    keywords: ['finance', 'profit', 'loss', 'expense', 'margin', 'cost', 'p&l', 'cashflow', 'reconciliation'],
    handler({ tenantId }) {
      const pnl = profitAndLoss(tenantId);
      const cols = collectionStats(tenantId);
      const expenses = db.prepare(`SELECT id, category, description, amount_cents, incurred_at FROM expenses
        WHERE tenant_id = ? ORDER BY incurred_at DESC, id DESC LIMIT 5`).all(tenantId);
      return {
        revenue: money(pnl.revenue_cents), billed: money(pnl.billed_cents),
        expenses: money(pnl.expense_cents), profit: money(pnl.profit_cents),
        margin_pct: pnl.margin_pct, expenses_by_category: pnl.expenses_by_category,
        outstanding: money(cols.outstanding_cents), collection_rate_pct: cols.collection_rate_pct,
        recent_expenses: expenses,
      };
    },
  },
  kpi_overview: {
    description: 'Subscriber counts, MRR/ARPU, growth, ticket load and 7-day traffic',
    keywords: ['kpi', 'summary', 'overview', 'report', 'mrr', 'arpu', 'subscribers', 'growth', 'performance'],
    handler({ tenantId }) {
      const byStatus = db.prepare(`SELECT status, COUNT(*) AS c FROM subscribers WHERE tenant_id = ? GROUP BY status`).all(tenantId);
      const counts = Object.fromEntries(byStatus.map((r) => [r.status, r.c]));
      const active = counts.active || 0;
      const total = byStatus.reduce((a, b) => a + b.c, 0);
      const mrrCents = db.prepare(`SELECT COALESCE(SUM(p.price_cents),0) AS v FROM subscribers s
        JOIN plans p ON p.id = s.plan_id WHERE s.tenant_id = ? AND s.status = 'active'`).get(tenantId).v;
      const since = new Date(Date.now() - 30 * 86400000).toISOString();
      const newSubs30 = db.prepare(`SELECT COUNT(*) AS c FROM subscribers WHERE tenant_id = ? AND joined_at >= ?`).get(tenantId, since).c;
      const openTickets = db.prepare(`SELECT COUNT(*) AS c FROM tickets
        WHERE tenant_id = ? AND status NOT IN ('resolved','closed')`).get(tenantId).c;
      const months = lastMonthLabels(6).map((m) => ({
        month: m,
        new_subscribers: db.prepare(`SELECT COUNT(*) AS c FROM subscribers WHERE tenant_id = ? AND substr(joined_at,1,7) = ?`).get(tenantId, m).c,
      }));
      return {
        subscribers: { total, active, by_status: counts },
        mrr: money(mrrCents), arr: money(mrrCents * 12),
        arpu: active > 0 ? Math.round((mrrCents / active)) / 100 : 0,
        new_subscribers_30d: newSubs30,
        open_tickets: openTickets,
        subscriber_growth_6m: months,
      };
    },
  },
  churn_risk: {
    description: 'Subscriber churn-risk scores with contributing reasons',
    keywords: ['churn', 'retention', 'cancel', 'leaving', 'at risk', 'risk'],
    handler({ tenantId }) {
      return churnRisk(tenantId, { limit: 15 });
    },
  },
  bandwidth_forecast: {
    description: 'Daily bandwidth trend and 7-day usage forecast',
    keywords: ['bandwidth forecast', 'capacity', 'usage forecast', 'traffic forecast', 'predict usage', 'growth capacity'],
    handler({ tenantId }) {
      return forecastBandwidth(tenantId);
    },
  },
  system_status: {
    description: 'Platform migration version, tenant record counts and AI usage summary',
    keywords: ['system', 'health', 'migration', 'database', 'version', 'status', 'admin', 'errors'],
    handler({ tenantId }) {
      const st = migrationStatus();
      const counts = {};
      for (const [key, table] of Object.entries({
        users: 'users', subscribers: 'subscribers', invoices: 'invoices', tickets: 'tickets',
        nas_devices: 'nas_devices', inventory_items: 'inventory_items', ai_runs: 'ai_runs',
      })) {
        counts[key] = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE tenant_id = ?`).get(tenantId).c;
      }
      const failedRuns = db.prepare(`SELECT COUNT(*) AS c FROM ai_runs WHERE tenant_id = ? AND status = 'failed'`).get(tenantId).c;
      return {
        schema_version: st.current_version, latest_version: st.latest_version,
        counts, failed_ai_runs: failedRuns,
        degraded_ai_runs: db.prepare(`SELECT COUNT(*) AS c FROM ai_runs WHERE tenant_id = ? AND degraded = 1`).get(tenantId).c,
      };
    },
  },
};

export function selectTools(allowed, prompt) {
  const q = String(prompt || '').toLowerCase();
  return allowed.filter((name) => {
    const def = TOOLS[name];
    if (!def) return false;
    return def.keywords.some((k) => q.includes(k));
  });
}

export function executeTool(name, ctx) {
  const def = TOOLS[name];
  if (!def) throw new Error(`Unknown or disallowed tool: ${name}`);
  const started = Date.now();
  let ok = true; let summary = ''; let result = null;
  try {
    result = def.handler(ctx);
    summary = 'ok';
    return result;
  } catch (err) {
    ok = false;
    summary = String(err?.message || err).slice(0, 200);
    throw err;
  } finally {
    try {
      db.prepare(`INSERT INTO ai_tool_log (tenant_id, run_id, tool, args_json, ok, summary, duration_ms, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        ctx.tenantId, ctx.runId || null, name, JSON.stringify(ctx.args || {}), ok ? 1 : 0, summary,
        Date.now() - started, now());
    } catch { /* logging must never break a request */ }
  }
}
