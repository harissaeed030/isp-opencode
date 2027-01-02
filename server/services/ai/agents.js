const pct = (n) => `${Number(n || 0).toFixed(1)}%`;
const fmtMoney = (n) => `$${(Number(n) || 0).toFixed(2)}`;

function bullets(items) {
  return items.length ? items.map((x) => `- ${x}`).join('\n') : '- No items to report.';
}

/**
 * Built-in deterministic responders. They summarize the real tool output so the platform remains
 * fully functional without any external AI provider (and serves as the fallback when one fails).
 */
export const AGENTS = {
  network_ops: {
    id: 'network_ops',
    name: 'Network Operations Agent',
    description: 'Monitors NAS health, active sessions, incidents, and bandwidth trends.',
    allowedRoles: ['admin', 'super_admin', 'technician'],
    tools: ['network_overview', 'bandwidth_forecast'],
    defaultTools: ['network_overview'],
    systemPrompt: 'You are a senior ISP network operations engineer. Analyze the tenant-scoped telemetry and give concise, prioritized operational recommendations. Never invent data that is not in the tool output.',
    compose({ prompt, results }) {
      const n = results.network_overview;
      const b = results.bandwidth_forecast;
      const lines = [
        '**Network Operations Summary**',
        `- Active RADIUS sessions: **${n.active_sessions}** (${n.active_traffic_gb} GB in flight)`,
        `- 7-day traffic: **${n.traffic_7d_gb} GB** across ${n.sessions_7d} sessions`,
        `- NAS status: ${Object.entries(n.nas_by_status).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none configured'}`,
        `- Open incidents: **${n.open_incidents}**, scheduled/active events: ${n.open_events}`,
      ];
      if (n.offline_nas.length) lines.push('', '**NAS needing attention**', bullets(n.offline_nas.map((x) => `${x.name} (${x.short_name}) — ${x.status}, last seen ${x.last_seen_at || 'never'}`)));
      if (n.down_targets.length) lines.push('', '**Down monitor targets**', bullets(n.down_targets.map((x) => `${x.name} (${x.host}) — ${x.status}, latency ${x.last_latency_ms ?? 'n/a'} ms`)));
      if (b) lines.push('', `**Bandwidth forecast (${b.method})**: trend **${b.trend}**, next 7 days avg ${((b.forecast.reduce((a, x) => a + x.total_gb, 0)) / Math.max(1, b.forecast.length)).toFixed(2)} GB/day (R² ${b.confidence.r2}).`);
      if (n.offline_nas.length || n.open_incidents > 0) lines.push('', '**Recommended**: investigate offline NAS/incidents first, then validate capacity against the forecast before peak hours.');
      else lines.push('', '**Recommended**: network is stable; keep monitoring and review upcoming maintenance windows.');
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
  billing: {
    id: 'billing',
    name: 'Billing Agent',
    description: 'Reviews receivables, collections, overdue accounts, and revenue forecasts.',
    allowedRoles: ['admin', 'super_admin', 'billing'],
    tools: ['billing_summary', 'revenue_forecast', 'churn_risk'],
    defaultTools: ['billing_summary'],
    systemPrompt: 'You are an ISP billing analyst. Use only the tenant-scoped figures provided and prioritize collection actions.',
    compose({ prompt, results }) {
      const s = results.billing_summary;
      const f = results.revenue_forecast;
      const c = results.churn_risk;
      const lines = [
        '**Billing Summary**',
        `- Billed: **${fmtMoney(s.billed_cents / 100)}**, collected **${fmtMoney(s.collected_cents / 100)}**, outstanding **${fmtMoney(s.outstanding_cents / 100)}** (overdue ${fmtMoney(s.overdue_cents / 100)})`,
        `- Collection rate: **${pct(s.collection_rate_pct)}** — ${s.unpaid_count || 0} unpaid, ${s.partial_count || 0} partial invoices`,
      ];
      if (s.top_debtors?.length) lines.push('', '**Top debtors**', bullets(s.top_debtors.map((d) => `${d.account_no} ${d.full_name} — ${fmtMoney(d.outstanding_cents / 100)}`)));
      if (f) {
        const next = f.forecast?.[0];
        if (next) lines.push('', `**Revenue forecast (${f.method})**: ${next.month} expected billed **${fmtMoney(next.billed_cents / 100)}**, collected **${fmtMoney(next.collected_cents / 100)}** (billed trend ${f.trend.billed_direction}, R² ${f.confidence.billed_r2}).`);
      }
      if (c) lines.push(`- Churn watch: ${c.high_risk} high-risk and ${c.medium_risk} medium-risk subscribers.`);
      lines.push('', '**Recommended**: prioritize dunning on overdue accounts, confirm payment arrangements, and review partial payers.');
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
  support: {
    id: 'support',
    name: 'Support Agent',
    description: 'Triages the ticket queue, surfaces SLA risks, and searches the knowledge base.',
    allowedRoles: ['admin', 'super_admin', 'support', 'billing', 'technician'],
    tools: ['support_overview', 'kb_search'],
    defaultTools: ['support_overview', 'kb_search'],
    systemPrompt: 'You are a customer support lead for an ISP. Triage the queue and point agents to relevant knowledge base articles.',
    compose({ prompt, results }) {
      const s = results.support_overview;
      const kb = results.kb_search;
      const lines = [
        '**Support Queue Summary**',
        `- Tickets by status: ${Object.entries(s.by_status).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none'}`,
        `- Open by priority: ${Object.entries(s.open_by_priority).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none'}`,
        `- Overdue against due date: **${s.overdue_tickets}**`,
      ];
      if (s.oldest_open.length) lines.push('', '**Oldest open tickets**', bullets(s.oldest_open.map((t) => `${t.number} — ${t.title} (${t.priority}, ${t.status}, ${t.account_no || 'no customer'})`)));
      if (kb?.results?.length) lines.push('', '**Knowledge base matches**', bullets(kb.results.map((a) => `${a.title} — ${a.summary || 'article #' + a.id}`)));
      lines.push('', '**Recommended**: clear overdue urgent tickets first; use linked knowledge base steps for common issues.');
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
  inventory: {
    id: 'inventory',
    name: 'Inventory Agent',
    description: 'Tracks stock levels, assigned equipment, stock-out risk, and reorder quantities.',
    allowedRoles: ['admin', 'super_admin', 'technician', 'support'],
    tools: ['inventory_status', 'inventory_forecast'],
    defaultTools: ['inventory_status', 'inventory_forecast'],
    systemPrompt: 'You are an ISP warehouse planner. Report stock risks and actionable reorder quantities using only the provided data.',
    compose({ prompt, results }) {
      const s = results.inventory_status;
      const f = results.inventory_forecast;
      const lines = [
        '**Inventory Summary**',
        `- SKUs: **${s.sku_count}**, units in stock: **${s.units_in_stock}**, stock value: **${fmtMoney(s.stock_value)}**`,
        `- Assigned equipment: ${s.assigned_assets}; low-stock SKUs: **${s.low_stock_count}**`,
      ];
      if (s.low_stock.length) lines.push('', '**Low stock**', bullets(s.low_stock.map((i) => `${i.sku} ${i.name}: ${i.stock_qty} left (min ${i.min_stock})`)));
      if (f) {
        lines.push('', `**Stock-out forecast (${f.method})**: ${f.critical} critical, ${f.warning} warning of ${f.total_items} items.`);
        const actions = f.items.filter((i) => i.risk_level !== 'ok').slice(0, 8);
        if (actions.length) lines.push(bullets(actions.map((i) => `${i.sku} — ${i.risk_level}, ${i.days_to_stockout === null ? 'no recent usage' : `~${i.days_to_stockout} days left`}, reorder ${i.suggested_reorder_qty}`)));
      }
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
  security: {
    id: 'security',
    name: 'Security Agent',
    description: 'Reviews authentication failures, security events, lockouts, and MFA coverage.',
    allowedRoles: ['admin', 'super_admin'],
    tools: ['security_overview'],
    defaultTools: ['security_overview'],
    systemPrompt: 'You are a security operations analyst. Summarize tenant-scoped security telemetry and recommend containment steps without exposing secrets.',
    compose({ prompt, results }) {
      const s = results.security_overview;
      const lines = [
        '**Security Posture Summary**',
        `- Failed logins (7d): **${s.failed_logins_7d}**; active lockouts: **${s.active_lockouts}**`,
        `- MFA enabled: **${s.mfa_enabled_users}/${s.active_users}** active users; active sessions: ${s.active_sessions}`,
        `- Security events (7d): ${Object.entries(s.security_events_by_severity_7d).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none'}`,
      ];
      if (s.recent_events.length) lines.push('', '**Recent events**', bullets(s.recent_events.slice(0, 5).map((e) => `[${e.severity}] ${e.kind} from ${e.ip_address || 'unknown IP'} — ${e.detail || ''}`)));
      const recs = [];
      if (s.failed_logins_7d > 10) recs.push('Investigate repeated failed logins and consider IP allowlisting for admins.');
      if (s.mfa_enabled_users < s.active_users) recs.push('Enable 2FA for remaining staff accounts.');
      if (s.active_lockouts > 0) recs.push('Review locked accounts for legitimate user lockouts vs. brute-force attempts.');
      if (!recs.length) recs.push('No immediate action required; continue monitoring.');
      lines.push('', '**Recommended**', bullets(recs));
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
  finance: {
    id: 'finance',
    name: 'Finance Agent',
    description: 'Analyzes profit and loss, margins, expenses, and collections.',
    allowedRoles: ['admin', 'super_admin', 'billing'],
    tools: ['finance_overview', 'revenue_forecast', 'billing_summary'],
    defaultTools: ['finance_overview'],
    systemPrompt: 'You are an ISP finance controller. Summarize profitability, expenses, and collections with concrete figures.',
    compose({ prompt, results }) {
      const f = results.finance_overview;
      const r = results.revenue_forecast;
      const lines = [
        '**Finance Summary**',
        `- Revenue: **${fmtMoney(f.revenue)}**; expenses: **${fmtMoney(f.expenses)}**; profit: **${fmtMoney(f.profit)}** (margin ${pct(f.margin_pct)})`,
        `- Outstanding receivables: **${fmtMoney(f.outstanding)}**; collection rate ${pct(f.collection_rate_pct)}`,
      ];
      if (f.recent_expenses.length) lines.push('', '**Recent expenses**', bullets(f.recent_expenses.map((e) => `${e.category}: ${e.description} — ${fmtMoney(e.amount_cents / 100)} (${e.incurred_at})`)));
      if (r?.forecast?.[0]) lines.push('', `**Forecast (linear trend ${r.trend.billed_direction})**: ${r.forecast[0].month} projected billed ${fmtMoney(r.forecast[0].billed_cents / 100)}.`);
      lines.push('', '**Recommended**: review largest expense categories and tighten collection on aged receivables.');
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
  reporting: {
    id: 'reporting',
    name: 'Reporting Agent',
    description: 'Builds KPI briefings, growth trends, churn risk, and capacity outlook.',
    allowedRoles: ['admin', 'super_admin', 'billing', 'support', 'technician'],
    tools: ['kpi_overview', 'revenue_forecast', 'churn_risk', 'bandwidth_forecast'],
    defaultTools: ['kpi_overview'],
    systemPrompt: 'You are a management reporting analyst. Produce a crisp KPI briefing from real data.',
    compose({ prompt, results }) {
      const k = results.kpi_overview;
      const r = results.revenue_forecast;
      const c = results.churn_risk;
      const b = results.bandwidth_forecast;
      const lines = [
        `**Executive KPI Briefing**`,
        `- Subscribers: **${k.subscribers.total}** total, **${k.subscribers.active}** active, +${k.new_subscribers_30d} in last 30 days`,
        `- MRR: **${fmtMoney(k.mrr)}** (ARR ${fmtMoney(k.arr)}), ARPU ${fmtMoney(k.arpu)}`,
        `- Open tickets: **${k.open_tickets}**`,
      ];
      if (c) lines.push(`- Churn risk: ${c.high_risk} high / ${c.medium_risk} medium of ${c.total_subscribers} subscribers`);
      if (r?.forecast?.[0]) lines.push(`- Revenue forecast ${r.forecast[0].month}: billed ${fmtMoney(r.forecast[0].billed_cents / 100)}, collected ${fmtMoney(r.forecast[0].collected_cents / 100)} (R² ${r.confidence.billed_r2})`);
      if (b) lines.push(`- Bandwidth trend: **${b.trend}**, projected next 7d avg ${(b.forecast.reduce((a, x) => a + x.total_gb, 0) / Math.max(1, b.forecast.length)).toFixed(2)} GB/day`);
      const recent = k.subscriber_growth_6m.slice(-3).map((m) => `${m.month}: +${m.new_subscribers}`).join(', ');
      lines.push(`- Recent monthly subscriber additions: ${recent || 'n/a'}`);
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
  system_admin: {
    id: 'system_admin',
    name: 'System Admin Agent',
    description: 'Checks platform health, schema version, record counts, and AI run reliability.',
    allowedRoles: ['admin', 'super_admin'],
    tools: ['system_status', 'security_overview'],
    defaultTools: ['system_status'],
    systemPrompt: 'You are a platform reliability engineer. Report system health and operational risks from the provided telemetry.',
    compose({ prompt, results }) {
      const s = results.system_status;
      const sec = results.security_overview;
      const lines = [
        '**System Health Summary**',
        `- Schema version: **${s.schema_version}** (latest ${s.latest_version})`,
        `- Records: ${Object.entries(s.counts).map(([k, v]) => `${k}: ${v}`).join(', ')}`,
        `- AI runs: ${s.failed_ai_runs} failed, ${s.degraded_ai_runs} degraded (fallback used)`,
      ];
      if (sec) lines.push(`- Active sessions: ${sec.active_sessions}; active lockouts: ${sec.active_lockouts}; MFA coverage: ${sec.mfa_enabled_users}/${sec.active_users}`);
      if (s.schema_version < s.latest_version) lines.push('', '**Action required**: migrations are pending — restart the service to apply them.');
      else lines.push('', '**Status**: schema is current and the database is reachable. Review failed AI runs if the count is increasing.');
      if (prompt) lines.push('', `_Request: ${String(prompt).slice(0, 200)}_`);
      return lines.join('\n');
    },
  },
};

export function listAgents() {
  return Object.values(AGENTS).map((a) => ({
    id: a.id, name: a.name, description: a.description,
    allowed_roles: a.allowedRoles, tools: a.tools,
  }));
}

export function canUseAgent(agent, user) {
  if (!agent || !user) return false;
  if (user.role === 'admin' || user.role === 'super_admin') return true;
  return agent.allowedRoles.includes(user.role);
}
