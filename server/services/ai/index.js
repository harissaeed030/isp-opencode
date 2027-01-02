import { db, now, audit } from '../../db.js';
import { fail } from '../../lib/http.js';
import { AGENTS, canUseAgent, listAgents } from './agents.js';
import { TOOLS, selectTools, executeTool } from './tools.js';
import { generateWithFallback, providerHealth, providerConfig } from './providers.js';
import {
  forecastRevenue, forecastBandwidth, churnRisk, forecastInventory,
} from './forecast.js';

export { listAgents, forecastRevenue, forecastBandwidth, churnRisk, forecastInventory };

export function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

export function getUsage(tenantId, day = todayKey()) {
  const row = db.prepare('SELECT * FROM ai_usage_daily WHERE tenant_id = ? AND day = ?').get(tenantId, day)
    || { tenant_id: tenantId, day, requests: 0, tokens_in: 0, tokens_out: 0, cost_cents: 0 };
  const budget = providerHealth().budget;
  return {
    ...row,
    budget,
    remaining: {
      requests: Math.max(0, budget.daily_requests - row.requests),
      tokens: Math.max(0, budget.daily_tokens - (row.tokens_in + row.tokens_out)),
    },
  };
}

export function assertBudget(tenantId) {
  const usage = getUsage(tenantId);
  const tokensUsed = usage.tokens_in + usage.tokens_out;
  if (usage.requests >= usage.budget.daily_requests) {
    fail(429, `Daily AI request budget exceeded (${usage.budget.daily_requests}/day). Try again tomorrow.`);
  }
  if (tokensUsed >= usage.budget.daily_tokens) {
    fail(429, `Daily AI token budget exceeded (${usage.budget.daily_tokens}/day). Try again tomorrow.`);
  }
  return usage;
}

function recordUsage(tenantId, { tokensIn = 0, tokensOut = 0, costCents = 0 }) {
  db.prepare(`INSERT INTO ai_usage_daily (tenant_id, day, requests, tokens_in, tokens_out, cost_cents)
    VALUES (?, ?, 1, ?, ?, ?)
    ON CONFLICT(tenant_id, day) DO UPDATE SET
      requests = requests + 1,
      tokens_in = tokens_in + excluded.tokens_in,
      tokens_out = tokens_out + excluded.tokens_out,
      cost_cents = cost_cents + excluded.cost_cents`)
    .run(tenantId, todayKey(), tokensIn, tokensOut, costCents);
}

function stepSummary(result) {
  try {
    return JSON.stringify(result).slice(0, 240);
  } catch { return 'ok'; }
}

export async function runAgent({ agentId, prompt = '', user, tenantId, ip = '' }) {
  const agent = AGENTS[agentId];
  if (!agent) fail(404, 'AI agent not found');
  if (!canUseAgent(agent, user)) fail(403, 'Your role is not allowed to use this AI agent');
  const cleanPrompt = String(prompt || '').trim().slice(0, 4000);
  const usage = assertBudget(tenantId);

  const ts = now();
  const runRes = db.prepare(`INSERT INTO ai_runs (tenant_id, agent, user_id, prompt, status, provider, model, created_at)
    VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`)
    .run(tenantId, agent.id, user.id, cleanPrompt, providerConfig().preferred, '', ts);
  const runId = Number(runRes.lastInsertRowid);
  const started = Date.now();

  // Tool selection: always include default read-only tools, add prompt-matched ones (max 4).
  const selected = [...new Set([...agent.defaultTools, ...selectTools(agent.tools, cleanPrompt)])]
    .filter((name) => agent.tools.includes(name)).slice(0, 4);

  const steps = [];
  const results = {};
  const toolsUsed = [];
  for (const toolName of selected) {
    const t0 = Date.now();
    try {
      const args = toolName === 'kb_search' ? { q: cleanPrompt.slice(0, 80) } : {};
      const out = executeTool(toolName, { tenantId, runId, args, userId: user.id });
      results[toolName] = out;
      toolsUsed.push(toolName);
      steps.push({ type: 'tool', tool: toolName, ok: true, ms: Date.now() - t0, summary: stepSummary(out) });
    } catch (err) {
      steps.push({ type: 'tool', tool: toolName, ok: false, ms: Date.now() - t0, error: String(err?.message || err).slice(0, 200) });
    }
  }

  let reply;
  try {
    reply = agent.compose({ prompt: cleanPrompt, results, tenantId });
  } catch (err) {
    reply = `I could not synthesize a full answer because one or more data sources failed (${String(err?.message || err).slice(0, 120)}). Please retry or check the underlying module.`;
  }

  // Optional external provider; falls back to the deterministic reply on any failure.
  let provider = 'local';
  let model = 'deterministic-v1';
  let degraded = 0;
  let providerError = null;
  let tokensIn = 0;
  let tokensOut = 0;
  const cfg = providerConfig();
  if (cfg.preferred !== 'local' && cfg.configured) {
    const promptForLlm = [
      `Organization tenant id: ${tenantId}`,
      cleanPrompt ? `Staff request: ${cleanPrompt}` : 'Staff request: give an operational briefing.',
      `Tool data (JSON): ${JSON.stringify(results).slice(0, 12000)}`,
      'Respond in concise Markdown using only the data above.',
    ].join('\n\n');
    const gen = await generateWithFallback({
      system: agent.systemPrompt,
      prompt: promptForLlm,
    });
    tokensIn = Number(gen.usage?.input_tokens) || 0;
    tokensOut = Number(gen.usage?.output_tokens) || 0;
    if (gen.text) {
      reply = gen.text;
      provider = gen.provider;
      model = gen.model;
      degraded = gen.degraded ? 1 : 0;
      providerError = gen.provider_error;
    } else {
      provider = 'local';
      model = 'deterministic-v1';
      degraded = 1;
      providerError = gen.provider_error || 'provider_unavailable';
    }
  } else if (cfg.preferred !== 'local' && !cfg.configured) {
    degraded = 1;
    providerError = 'provider_not_configured';
  }

  const latency = Date.now() - started;
  // Cost estimate in cents (rough public list prices; local mode costs 0).
  const costCents = provider === 'local' ? 0 : Number(((tokensIn / 1000) * 0.015 + (tokensOut / 1000) * 0.06).toFixed(4));
  const finished = now();
  db.prepare(`UPDATE ai_runs SET status = 'completed', provider = ?, model = ?, reply = ?, steps_json = ?,
      tools_used = ?, tokens_in = ?, tokens_out = ?, cost_cents = ?, latency_ms = ?, degraded = ?, error = ?, finished_at = ?
    WHERE id = ?`)
    .run(provider, model, reply, JSON.stringify(steps), JSON.stringify(toolsUsed), tokensIn, tokensOut, costCents, latency, degraded, providerError || '', finished, runId);
  recordUsage(tenantId, { tokensIn, tokensOut, costCents });
  audit(user.id, 'ai.agent.run', 'ai_run', runId, { agent: agent.id, provider, degraded, tools: toolsUsed }, ip, tenantId);

  return getRun(tenantId, runId);
}

export function getRun(tenantId, id) {
  const row = db.prepare('SELECT * FROM ai_runs WHERE id = ? AND tenant_id = ?').get(id, tenantId);
  if (!row) return null;
  let steps = []; let tools = [];
  try { steps = JSON.parse(row.steps_json || '[]'); } catch { /* ignore */ }
  try { tools = JSON.parse(row.tools_used || '[]'); } catch { /* ignore */ }
  const { steps_json, tools_used, ...rest } = row;
  return { ...rest, degraded: Boolean(row.degraded), steps, tools_used: tools };
}

export function listRuns(tenantId, { limit = 25, offset = 0, agent = '' } = {}) {
  const conds = ['tenant_id = ?']; const params = [tenantId];
  if (agent) { conds.push('agent = ?'); params.push(agent); }
  const where = `WHERE ${conds.join(' AND ')}`;
  const total = db.prepare(`SELECT COUNT(*) AS c FROM ai_runs ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT * FROM ai_runs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset).map((row) => {
      let steps = []; let tools = [];
      try { steps = JSON.parse(row.steps_json || '[]'); } catch { /* ignore */ }
      try { tools = JSON.parse(row.tools_used || '[]'); } catch { /* ignore */ }
      const { steps_json, tools_used, ...rest } = row;
      return { ...rest, degraded: Boolean(row.degraded), steps, tools_used: tools };
    });
  return { data: rows, total };
}

export function listToolLogs(tenantId, { limit = 50 } = {}) {
  return db.prepare('SELECT * FROM ai_tool_log WHERE tenant_id = ? ORDER BY id DESC LIMIT ?').all(tenantId, limit);
}

export function listInsights(tenantId, { kind = '', limit = 50 } = {}) {
  const conds = ['tenant_id = ?']; const params = [tenantId];
  if (kind) { conds.push('kind = ?'); params.push(kind); }
  return db.prepare(`SELECT * FROM ai_insights WHERE ${conds.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .all(...params, limit).map((r) => {
      let data = {};
      try { data = JSON.parse(r.data_json || '{}'); } catch { /* ignore */ }
      const { data_json, ...rest } = r;
      return { ...rest, data };
    });
}

/** Deterministic analytics: computes forecasts and stores actionable insights. */
export function refreshInsights(tenantId) {
  const ts = now();
  const revenue = forecastRevenue(tenantId, { horizon: 3 });
  const bandwidth = forecastBandwidth(tenantId, { horizon: 7 });
  const inventory = forecastInventory(tenantId);
  const churn = churnRisk(tenantId, { limit: 10 });
  const out = [];

  const nextRev = revenue.forecast[0];
  if (nextRev) {
    const down = revenue.trend.billed_direction === 'down';
    out.push({
      kind: 'revenue_forecast', severity: down ? 'warning' : 'info', subject_type: 'tenant', subject_id: String(tenantId),
      title: `Revenue forecast ${nextRev.month}: $${(nextRev.billed_cents / 100).toFixed(2)} billed`,
      body: `Linear regression over ${revenue.history.length} months projects $${(nextRev.collected_cents / 100).toFixed(2)} collected next month (billed trend: ${revenue.trend.billed_direction}, R² ${revenue.confidence.billed_r2}).`,
      data: { forecast: revenue.forecast, confidence: revenue.confidence, trend: revenue.trend },
    });
  }

  const nextBw = bandwidth.forecast[0];
  if (nextBw) {
    const avg = bandwidth.forecast.reduce((a, x) => a + x.total_gb, 0) / bandwidth.forecast.length;
    out.push({
      kind: 'bandwidth_forecast', severity: bandwidth.trend === 'up' ? 'info' : 'info', subject_type: 'tenant', subject_id: String(tenantId),
      title: `Bandwidth forecast: ~${avg.toFixed(2)} GB/day over next 7 days`,
      body: `Based on ${bandwidth.history.length} days of RADIUS accounting, usage trend is ${bandwidth.trend} (R² ${bandwidth.confidence.r2}).`,
      data: { forecast: bandwidth.forecast, history: bandwidth.history },
    });
  }

  for (const item of inventory.items.filter((x) => x.risk_level !== 'ok').slice(0, 8)) {
    out.push({
      kind: 'inventory_forecast', severity: item.risk_level === 'critical' ? 'critical' : 'warning',
      subject_type: 'inventory_item', subject_id: String(item.id),
      title: `${item.risk_level === 'critical' ? 'Critical stock risk' : 'Low stock warning'}: ${item.sku} ${item.name}`,
      body: item.days_to_stockout === null
        ? `Stock is ${item.stock_qty} (min ${item.min_stock}) with no recent assignments; suggested reorder ${item.suggested_reorder_qty}.`
        : `At current consumption (~${item.monthly_usage}/30d) stock runs out in ~${item.days_to_stockout} days; suggested reorder ${item.suggested_reorder_qty}.`,
      data: item,
    });
  }

  if (churn.high_risk > 0) {
    out.push({
      kind: 'churn_risk', severity: churn.high_risk >= 5 ? 'warning' : 'info', subject_type: 'tenant', subject_id: String(tenantId),
      title: `${churn.high_risk} subscriber(s) at high churn risk`,
      body: `${churn.medium_risk} more are medium risk. Top drivers include overdue invoices, account status, and no recent RADIUS activity.`,
      data: { high_risk: churn.high_risk, medium_risk: churn.medium_risk, sample: churn.subscribers.slice(0, 5) },
    });
  }

  const insert = db.prepare(`INSERT INTO ai_insights (tenant_id, kind, severity, subject_type, subject_id, title, body, data_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const ins of out) {
    insert.run(tenantId, ins.kind, ins.severity, ins.subject_type, ins.subject_id, ins.title, ins.body, JSON.stringify(ins.data), ts);
  }
  return { generated: out.length, insights: listInsights(tenantId, { limit: Math.max(out.length, 1) }) };
}

export function aiHealth(tenantId) {
  return {
    provider: providerHealth(),
    usage: getUsage(tenantId),
    agents: listAgents().length,
    tools: Object.keys(TOOLS).length,
  };
}
