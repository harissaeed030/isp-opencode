import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-ai-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'ai-test-secret';
process.env.ISP_AI_PROVIDER = 'local';
process.env.ISP_LOG_SILENT = '1';

const { db } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');
const { linearRegression, project, forecastRevenue, forecastBandwidth, churnRisk, forecastInventory } = await import('../server/services/ai/forecast.js');

let server, base, adminToken, techToken, billingToken;

async function api(method, url, body, token) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

before(async () => {
  seedDatabase();
  const app = createApp([]);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' })).data.token;
  techToken = (await api('POST', '/api/auth/login', { username: 'tech', password: 'tech123' })).data.token;
  billingToken = (await api('POST', '/api/auth/login', { username: 'billing', password: 'billing123' })).data.token;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('forecast utilities produce bounded regression projections', () => {
  const reg = linearRegression([10, 20, 30, 40]);
  assert.ok(Math.abs(reg.slope - 10) < 1e-9);
  assert.ok(reg.r2 > 0.99);
  const p = project([10, 20, 30, 40], 2);
  assert.ok(Math.abs(p.forecast[0] - 50) < 1e-6);
  assert.ok(Math.abs(p.forecast[1] - 60) < 1e-6);
  const down = project([50, 40, 30], 4);
  assert.ok(down.forecast.every((v) => v >= 0), 'projection must never go negative');
  const empty = project([], 2);
  assert.deepEqual(empty.forecast, [0, 0]);
});

test('migration v13 tables exist and are idempotent', async () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['ai_runs', 'ai_tool_log', 'ai_usage_daily', 'ai_insights', 'kb_categories', 'kb_articles']) {
    assert.ok(tables.includes(t), `${t} table should exist`);
  }
  const { runMigrations, migrationStatus } = await import('../server/db.js');
  assert.ok(migrationStatus().current_version >= 13);
  assert.equal(runMigrations().length, 0);
});

test('AI agents list contains all eight agents and provider health reports budgets', async () => {
  const agents = await api('GET', '/api/ai/agents', undefined, adminToken);
  assert.equal(agents.status, 200);
  const ids = agents.data.data.map((a) => a.id).sort();
  assert.deepEqual(ids, ['billing', 'finance', 'inventory', 'network_ops', 'reporting', 'security', 'support', 'system_admin']);

  const health = await api('GET', '/api/ai/health', undefined, adminToken);
  assert.equal(health.status, 200);
  assert.equal(health.data.provider.preferred, 'local');
  assert.equal(health.data.provider.fallback, 'local');
  assert.ok(health.data.usage.budget.daily_requests > 0);
  assert.ok(health.data.tools >= 10);
});

test('each of the eight agents runs with safe tools, logs and budget accounting', async () => {
  const prompts = {
    network_ops: 'Summarize network health and bandwidth',
    billing: 'Review overdue invoices and revenue forecast',
    support: 'Triage open tickets and find help articles',
    inventory: 'Check stockouts and reorder needs',
    security: 'Review failed logins and 2FA coverage',
    finance: 'Show profit and expenses overview',
    reporting: 'Give me the KPI briefing',
    system_admin: 'Check system health and migrations',
  };
  for (const [agentId, prompt] of Object.entries(prompts)) {
    const res = await api('POST', `/api/ai/agents/${agentId}/run`, { prompt }, adminToken);
    assert.equal(res.status, 201, `${agentId}: ${JSON.stringify(res.data)}`);
    const run = res.data.run;
    assert.equal(run.agent, agentId);
    assert.equal(run.status, 'completed');
    assert.ok(run.reply && run.reply.length > 20, `${agentId} reply should not be empty`);
    assert.equal(run.provider, 'local');
    assert.ok(Array.isArray(run.steps) && run.steps.length >= 1, `${agentId} should log steps`);
    assert.ok(run.steps.every((s) => s.ok), `${agentId} steps should succeed`);
    assert.ok(Array.isArray(run.tools_used) && run.tools_used.length >= 1);
    assert.equal(run.degraded, false);
  }
  // Budget accounting
  const usage = await api('GET', '/api/ai/budget', undefined, adminToken);
  assert.equal(usage.data.requests, 8);
  assert.ok(usage.data.remaining.requests > 0);
  // Tool + audit logging
  const logs = await api('GET', '/api/ai/tool-logs?limit=100', undefined, adminToken);
  assert.equal(logs.status, 200);
  assert.ok(logs.data.data.length >= 8);
  assert.ok(logs.data.data.every((l) => l.tool && l.ok === 1));
  const auditCount = db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'ai.agent.run' AND tenant_id = 1").get().c;
  assert.equal(auditCount, 8);
});

test('AI run history and detail are tenant scoped', async () => {
  const runs = await api('GET', '/api/ai/runs?limit=50', undefined, adminToken);
  assert.equal(runs.status, 200);
  assert.equal(runs.data.total, 8);
  const first = runs.data.data[0];
  const detail = await api('GET', `/api/ai/runs/${first.id}`, undefined, adminToken);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.run.id, first.id);

  // Simulate another tenant's run and confirm it is invisible
  db.prepare(`INSERT OR IGNORE INTO tenants (id, name, slug, created_at, updated_at)
    VALUES (999, 'Other Tenant', 'other-tenant', datetime('now'), datetime('now'))`).run();
  db.prepare(`INSERT INTO ai_runs (tenant_id, agent, user_id, prompt, status, provider, reply, created_at)
    VALUES (999, 'billing', 1, 'other tenant', 'completed', 'local', 'secret other tenant reply', datetime('now'))`).run();
  const otherId = Number(db.prepare("SELECT id FROM ai_runs WHERE tenant_id = 999 ORDER BY id DESC LIMIT 1").get().id);
  const still = await api('GET', '/api/ai/runs?limit=100', undefined, adminToken);
  assert.ok(!still.data.data.some((r) => r.id === otherId));
  assert.equal((await api('GET', `/api/ai/runs/${otherId}`, undefined, adminToken)).status, 404);
});

test('agent access is role-restricted', async () => {
  // Technician can use network ops, not security or system admin
  const netRun = await api('POST', '/api/ai/agents/network_ops/run', { prompt: 'network status' }, techToken);
  assert.equal(netRun.status, 201, JSON.stringify(netRun.data));
  assert.equal((await api('POST', '/api/ai/agents/security/run', { prompt: 'security' }, techToken)).status, 403);
  assert.equal((await api('POST', '/api/ai/agents/system_admin/run', { prompt: 'system' }, techToken)).status, 403);
  assert.equal((await api('GET', '/api/ai/tool-logs', undefined, techToken)).status, 403);

  // Billing can use billing/finance, not security
  assert.equal((await api('POST', '/api/ai/agents/billing/run', { prompt: 'overdue' }, billingToken)).status, 201);
  assert.equal((await api('POST', '/api/ai/agents/finance/run', { prompt: 'profit' }, billingToken)).status, 201);
  assert.equal((await api('POST', '/api/ai/agents/security/run', { prompt: 'security' }, billingToken)).status, 403);
});

test('forecast endpoints return real tenant analytics', async () => {
  const rev = await api('GET', '/api/ai/forecast/revenue', undefined, adminToken);
  assert.equal(rev.status, 200);
  assert.equal(rev.data.history.length, 6);
  assert.equal(rev.data.forecast.length, 3);
  assert.ok(rev.data.history.some((h) => h.billed_cents > 0), 'seeded invoices should produce revenue history');

  const bw = await api('GET', '/api/ai/forecast/bandwidth', undefined, adminToken);
  assert.equal(bw.status, 200);
  assert.equal(bw.data.history.length, 14);
  assert.equal(bw.data.forecast.length, 7);
  assert.ok(bw.data.history.some((h) => h.total_gb > 0), 'seeded radius sessions should produce usage');

  const inv = await api('GET', '/api/ai/forecast/inventory', undefined, adminToken);
  assert.equal(inv.status, 200);
  assert.equal(inv.data.items.length, db.prepare('SELECT COUNT(*) AS c FROM inventory_items WHERE tenant_id = 1').get().c);
  assert.ok(inv.data.items.every((i) => ['ok', 'warning', 'critical'].includes(i.risk_level)));

  const churn = await api('GET', '/api/ai/churn', undefined, adminToken);
  assert.equal(churn.status, 200);
  assert.ok(churn.data.total_subscribers > 0);
  assert.ok(churn.data.subscribers.every((s) => s.risk_score >= 0 && s.risk_score <= 100));
  assert.ok(Array.isArray(churn.data.subscribers[0]?.reasons));
});

test('insight refresh computes and stores forecasts without duplicates per refresh call', async () => {
  const res = await api('POST', '/api/ai/insights/refresh', {}, adminToken);
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.ok(res.data.generated >= 1);
  const insights = await api('GET', '/api/ai/insights', undefined, adminToken);
  assert.equal(insights.status, 200);
  assert.ok(insights.data.data.length >= 1);
  assert.ok(insights.data.data.some((i) => i.kind === 'revenue_forecast'));
  assert.ok(insights.data.data.every((i) => i.tenant_id === 1));
});

test('budget exhaustion returns 429 without running tools; provider failure falls back to local', async () => {
  const prevLimit = process.env.ISP_AI_DAILY_REQUEST_LIMIT;
  process.env.ISP_AI_DAILY_REQUEST_LIMIT = '1';
  try {
    const res = await api('POST', '/api/ai/agents/reporting/run', { prompt: 'kpi' }, adminToken);
    assert.equal(res.status, 429);
    assert.match(res.data.error, /budget/i);
  } finally {
    if (prevLimit === undefined) delete process.env.ISP_AI_DAILY_REQUEST_LIMIT;
    else process.env.ISP_AI_DAILY_REQUEST_LIMIT = prevLimit;
  }

  // Configure an unreachable external provider and verify fallback works.
  process.env.ISP_AI_PROVIDER = 'openai';
  process.env.ISP_AI_API_KEY = 'test-key-invalid';
  process.env.ISP_AI_BASE_URL = 'http://127.0.0.1:1';
  process.env.ISP_AI_TIMEOUT_MS = '300';
  try {
    const res = await api('POST', '/api/ai/agents/reporting/run', { prompt: 'kpi briefing' }, adminToken);
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.run.provider, 'local');
    assert.equal(res.data.run.degraded, true);
    assert.ok(res.data.run.reply.length > 20);
    assert.ok(res.data.run.error && res.data.run.error.length > 0);
  } finally {
    process.env.ISP_AI_PROVIDER = 'local';
    delete process.env.ISP_AI_API_KEY;
    delete process.env.ISP_AI_BASE_URL;
    delete process.env.ISP_AI_TIMEOUT_MS;
  }
});
