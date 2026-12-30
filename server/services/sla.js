import { db, now, audit } from '../db.js';
import { fail } from '../lib/http.js';
import { tenantWhere } from './tenancy.js';

/**
 * SLA (Service Level Agreement) Management.
 *
 * Tracks uptime guarantees per subscriber/plan, detects SLA breaches
 * from monitor outages, calculates penalties and auto-applies service
 * credits to subscriber balances.
 */

export function createSlaPolicy(tenantId, body, userId = null) {
  const planId = body.plan_id ? intValReq(body.plan_id, 'plan_id', { min: 1 }) : null;
  const uptimeGuarantee = Number(body.uptime_guarantee || 99.9);
  if (uptimeGuarantee < 0 || uptimeGuarantee > 100) fail(400, 'uptime_guarantee must be 0-100');
  const penaltyPct = Number(body.penalty_pct || 10);
  const creditCents = moneyValReq(body.credit_cents, 'credit_cents');

  const r = db.prepare(`INSERT INTO sla_policies
    (tenant_id, plan_id, uptime_guarantee, penalty_pct, credit_cents, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(tenantId, planId, uptimeGuarantee, penaltyPct, creditCents, now(), now());
  audit(userId, 'sla.policy_create', 'sla_policy', Number(r.lastInsertRowid), {}, '');
  return db.prepare('SELECT * FROM sla_policies WHERE id = ?').get(Number(r.lastInsertRowid));
}

export function listSlaPolicies(tenantId) {
  return db.prepare(`SELECT p.*, pl.name AS plan_name FROM sla_policies p
    LEFT JOIN plans pl ON pl.id = p.plan_id
    WHERE p.tenant_id = ? ORDER BY p.id DESC`).all(tenantId);
}

export function getSlaReport(tenantId, { from, to } = {}) {
  const fromDate = from || '2000-01-01';
  const toDate = to || '2999-12-31';

  const incidents = db.prepare(`
    SELECT i.*, t.name AS target_name FROM network_incidents i
    LEFT JOIN monitor_targets t ON t.id = i.target_id
    WHERE i.tenant_id = ? AND i.started_at >= ? AND i.started_at <= ?
    ORDER BY i.started_at DESC
  `).all(tenantId, fromDate, toDate);

  const totalMinutes = (new Date(toDate).getTime() - new Date(fromDate).getTime()) / 60000;
  const downMinutes = incidents.reduce((a, inc) => {
    const end = inc.resolved_at ? new Date(inc.resolved_at).getTime() : Date.now();
    const start = new Date(inc.started_at).getTime();
    return a + Math.max(0, (end - start) / 60000);
  }, 0);

  const uptimePct = totalMinutes > 0 ? 100 - (downMinutes / totalMinutes) * 100 : 100;

  return {
    from: fromDate,
    to: toDate,
    total_minutes: Math.round(totalMinutes),
    down_minutes: Math.round(downMinutes),
    uptime_pct: Number(uptimePct.toFixed(4)),
    incident_count: incidents.length,
    incidents,
  };
}

export function calculateSlaCredits(tenantId, { from, to } = {}) {
  const report = getSlaReport(tenantId, { from, to });
  const policies = listSlaPolicies(tenantId);
  const credits = [];

  for (const policy of policies) {
    if (report.uptime_pct < policy.uptime_guarantee) {
      const breach = policy.uptime_guarantee - report.uptime_pct;
      const creditCents = Math.floor((breach / 100) * policy.credit_cents);
      credits.push({
        policy_id: policy.id,
        plan_name: policy.plan_name,
        uptime_guarantee: policy.uptime_guarantee,
        actual_uptime: report.uptime_pct,
        breach_pct: Number(breach.toFixed(4)),
        penalty_pct: policy.penalty_pct,
        credit_cents,
      });
    }
  }

  return { report, credits };
}

export function applySlaCredits(tenantId, userId = null) {
  const result = calculateSlaCredits(tenantId);
  const applied = [];

  for (const credit of result.credits) {
    if (credit.credit_cents <= 0) continue;

    // Find subscribers on this plan and apply credit to their balance
    const subs = policyPlanSubscribers(tenantId, credit.policy_id);
    for (const sub of subs) {
      db.prepare('UPDATE subscribers SET balance_cents = balance_cents + ? WHERE id = ?')
        .run(credit.credit_cents, sub.id);
      audit(userId, 'sla.credit_apply', 'subscriber', String(sub.id),
        { credit_cents: credit.credit_cents, reason: 'SLA breach' }, '');
      applied.push({ subscriber_id: sub.id, account_no: sub.account_no, credit_cents: credit.credit_cents });
    }
  }

  return { applied_count: applied.length, applied };
}

function policyPlanSubscribers(tenantId, policyId) {
  const policy = db.prepare('SELECT * FROM sla_policies WHERE id = ? AND tenant_id = ?').get(policyId, tenantId);
  if (!policy) return [];
  if (policy.plan_id) {
    return db.prepare('SELECT id, account_no FROM subscribers WHERE tenant_id = ? AND plan_id = ? AND status = ?')
      .all(tenantId, policy.plan_id, 'active');
  }
  return db.prepare('SELECT id, account_no FROM subscribers WHERE tenant_id = ? AND status = ?')
    .all(tenantId, 'active');
}

export function listSlaCredits(tenantId) {
  return db.prepare(`SELECT a.*, u.username FROM audit_logs a
    LEFT JOIN users u ON u.id = a.user_id
    WHERE a.tenant_id = ? AND a.action = 'sla.credit_apply'
    ORDER BY a.created_at DESC LIMIT 100`).all(tenantId);
}

// Helpers (local, not exported)
function intValReq(value, field, opts = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) fail(400, `${field} must be an integer`);
  if (n < (opts.min ?? -Infinity)) fail(400, `${field} must be >= ${opts.min}`);
  return n;
}
function moneyValReq(value, field) {
  const n = Math.round(Number(value) * 100);
  if (!Number.isFinite(n) || n < 0) fail(400, `${field} must be a non-negative number`);
  return n;
}
