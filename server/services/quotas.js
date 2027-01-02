import { db, now, getSettings, audit } from '../db.js';
import { createNotification, NOTIFICATION_TEMPLATES } from './notifications.js';
import { dispatchEvent } from './communications.js';

export const currentPeriod = () => new Date().toISOString().slice(0, 7);

/** Aggregate RADIUS accounting octets per subscriber for a YYYY-MM billing period. */
export function periodUsage(period = currentPeriod(), tenantId = null) {
  const rows = tenantId
    ? db.prepare(`SELECT subscriber_id, COALESCE(SUM(input_octets + output_octets), 0) AS octets,
        COALESCE(SUM(output_octets), 0) AS down_octets, COALESCE(SUM(input_octets), 0) AS up_octets,
        COUNT(*) AS session_count
      FROM radius_sessions WHERE tenant_id = ? AND start_time LIKE ? GROUP BY subscriber_id`).all(tenantId, `${period}-%`)
    : db.prepare(`SELECT subscriber_id, COALESCE(SUM(input_octets + output_octets), 0) AS octets,
        COALESCE(SUM(output_octets), 0) AS down_octets, COALESCE(SUM(input_octets), 0) AS up_octets,
        COUNT(*) AS session_count
      FROM radius_sessions WHERE start_time LIKE ? GROUP BY subscriber_id`).all(`${period}-%`);
  return new Map(rows.map((r) => [r.subscriber_id, r]));
}

export function effectiveCap(sub, period = currentPeriod()) {
  const override = db.prepare('SELECT * FROM quota_overrides WHERE subscriber_id = ?').get(sub.id);
  const planCap = Number(sub.data_cap_gb) || 0;
  const cap = override?.cap_gb != null ? Number(override.cap_gb) : planCap;
  const throttled = Boolean(override?.throttled);
  return { cap, throttled, override };
}

/** True when an active FUP throttle alert exists for this subscriber in the period. */
export function isThrottled(subscriberId, period = currentPeriod()) {
  const override = db.prepare('SELECT throttled FROM quota_overrides WHERE subscriber_id = ?').get(subscriberId);
  if (override?.throttled) return true;
  return Boolean(db.prepare(
    "SELECT id FROM quota_alerts WHERE subscriber_id = ? AND period = ? AND kind = 'quota_exceeded' LIMIT 1"
  ).get(subscriberId, period));
}

export function getQuotaRows({ period = currentPeriod(), status = '', search = '', tenantId = null } = {}) {
  const use = periodUsage(period, tenantId);
  const settings = getSettings();
  const warnPct = Number(settings.fup_warning_pct) || 80;
  const conds = []; const params = [];
  if (tenantId) { conds.push('s.tenant_id = ?'); params.push(tenantId); }
  if (search) {
    conds.push('(s.full_name LIKE ? OR s.account_no LIKE ? OR s.pppoe_username LIKE ?)');
    const q = `%${search}%`; params.push(q, q, q);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const subs = db.prepare(`SELECT s.id, s.tenant_id, s.account_no, s.full_name, s.phone, s.email, s.status, s.pppoe_username, s.static_ip,
      p.name AS plan_name, p.code AS plan_code, p.download_mbps, p.data_cap_gb AS plan_cap_gb
    FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id ${where} ORDER BY s.id`).all(...params);
  const alerts = tenantId
    ? db.prepare('SELECT * FROM quota_alerts WHERE tenant_id = ? AND period = ? ORDER BY id DESC').all(tenantId, period)
    : db.prepare('SELECT * FROM quota_alerts WHERE period = ? ORDER BY id DESC').all(period);
  const overrides = new Map((tenantId
    ? db.prepare('SELECT * FROM quota_overrides WHERE tenant_id = ?').all(tenantId)
    : db.prepare('SELECT * FROM quota_overrides').all()).map((r) => [r.subscriber_id, r]));

  const rows = subs.map((s) => {
    const usage = use.get(s.id);
    const o = overrides.get(s.id);
    const cap = o?.cap_gb != null ? Number(o.cap_gb) : Number(s.plan_cap_gb) || 0;
    const downGb = Number(usage?.down_octets || 0) / 1024 ** 3;
    const upGb = Number(usage?.up_octets || 0) / 1024 ** 3;
    const usedGb = (downGb + upGb);
    const pct = cap > 0 ? (usedGb / cap) * 100 : 0;
    const throttled = Boolean(o?.throttled) || alerts.some((a) => a.subscriber_id === s.id && a.kind === 'quota_exceeded');
    const state = throttled || (cap > 0 && pct >= 100) ? 'exceeded'
      : cap > 0 && pct >= warnPct ? 'warning' : 'ok';
    return {
      ...s, subscriber_id: s.id, cap_gb: cap, used_gb: Number(usedGb.toFixed(2)), down_gb: Number(downGb.toFixed(2)),
      up_gb: Number(upGb.toFixed(2)), pct: Number(pct.toFixed(1)), session_count: usage?.session_count || 0,
      state, throttled, override_cap: o?.cap_gb ?? null, override_reason: o?.reason || '',
    };
  });
  const filtered = status ? rows.filter((r) => r.state === status) : rows;
  const summary = {
    total: rows.length,
    capped: rows.filter((r) => r.cap_gb > 0).length,
    warnings: rows.filter((r) => r.state === 'warning').length,
    exceeded: rows.filter((r) => r.state === 'exceeded').length,
    total_gb: Number(rows.reduce((a, r) => a + r.used_gb, 0).toFixed(2)),
    period, warn_pct: warnPct, throttle_mbps: Number(settings.fup_throttle_mbps) || 2,
    fup_enabled: settings.fup_enabled === 'true',
  };
  return { rows: filtered, summary, alerts };
}

/**
 * Evaluate all capped subscribers for a period, issuing warning / throttle notifications
 * and persisting quota_alerts so actions are not duplicated.
 */
export function evaluateQuotas({ period = currentPeriod(), apply = false, userId = null, tenantId = null } = {}) {
  const { rows } = getQuotaRows({ period, tenantId });
  const settings = getSettings();
  const warnPct = Number(settings.fup_warning_pct) || 80;
  const throttleMbps = Number(settings.fup_throttle_mbps) || 2;
  const org = settings.org_name || 'ISP Suite';
  const result = { period, scanned: 0, warnings: 0, throttles: 0, actions: [], dryRun: !apply };

  for (const r of rows) {
    if (r.cap_gb <= 0) continue;
    result.scanned++;
    const already = (kind) => db.prepare(
      'SELECT id FROM quota_alerts WHERE subscriber_id = ? AND period = ? AND kind = ? LIMIT 1'
    ).get(r.subscriber_id, period, kind);
    const throttle = r.pct >= 100;
    const warn = !throttle && r.pct >= warnPct;

    if (throttle && !already('quota_exceeded')) {
      result.throttles++;
      result.actions.push({ subscriber_id: r.subscriber_id, account_no: r.account_no, kind: 'quota_exceeded', used_gb: r.used_gb, cap_gb: r.cap_gb });
      if (!apply) continue;
      db.prepare('INSERT INTO quota_alerts (tenant_id, subscriber_id, period, kind, used_gb, cap_gb, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.tenant_id || 1, r.subscriber_id, period, 'quota_exceeded', r.used_gb, r.cap_gb, now());
      createNotification({
        subscriberId: r.subscriber_id,
        template: 'quota_exceeded',
        subject: `Fair usage limit reached — ${r.cap_gb} GB`,
        body: `Hello ${r.full_name}, you have used ${r.used_gb} GB of your ${r.cap_gb} GB monthly allowance for ${period}. Your speed is now limited to ${throttleMbps} Mbps until the next billing cycle. — ${org}`,
      });
      void dispatchEvent('quota_exceeded', {
        tenantId: r.tenant_id || 1, subscriberId: r.subscriber_id, phone: r.phone, email: r.email,
        name: r.full_name, plan: r.plan, reason: `${r.used_gb} GB of ${r.cap_gb} GB`,
      });
      audit(userId, 'fup.throttle', 'subscriber', r.subscriber_id, { period, used_gb: r.used_gb, cap_gb: r.cap_gb });
    } else if (warn && !already('quota_warning')) {
      result.warnings++;
      result.actions.push({ subscriber_id: r.subscriber_id, account_no: r.account_no, kind: 'quota_warning', used_gb: r.used_gb, cap_gb: r.cap_gb });
      if (!apply) continue;
      db.prepare('INSERT INTO quota_alerts (tenant_id, subscriber_id, period, kind, used_gb, cap_gb, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.tenant_id || 1, r.subscriber_id, period, 'quota_warning', r.used_gb, r.cap_gb, now());
      createNotification({
        subscriberId: r.subscriber_id,
        template: 'quota_warning',
        subject: `${Math.round(r.pct)}% of monthly data used`,
        body: `Hello ${r.full_name}, you have used ${r.used_gb} GB of your ${r.cap_gb} GB allowance for ${period}. Speeds will reduce to ${throttleMbps} Mbps after ${r.cap_gb} GB. — ${org}`,
      });
      void dispatchEvent('quota_warning', {
        tenantId: r.tenant_id || 1, subscriberId: r.subscriber_id, phone: r.phone, email: r.email,
        name: r.full_name, plan: r.plan, reason: `${r.used_gb} GB of ${r.cap_gb} GB`,
      });
      audit(userId, 'fup.warn', 'subscriber', r.subscriber_id, { period, used_gb: r.used_gb, cap_gb: r.cap_gb });
    }
  }
  return result;
}

export function setQuotaOverride({ subscriberId, capGb = null, throttled = false, reason = '', userId = null, tenantId = null }) {
  const tenant = Number(tenantId) || Number(db.prepare('SELECT tenant_id FROM subscribers WHERE id = ?').get(subscriberId)?.tenant_id) || 1;
  db.prepare(`INSERT INTO quota_overrides (tenant_id, subscriber_id, cap_gb, throttled, reason, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(subscriber_id) DO UPDATE SET tenant_id = excluded.tenant_id, cap_gb = excluded.cap_gb, throttled = excluded.throttled,
      reason = excluded.reason, updated_at = excluded.updated_at`)
    .run(tenant, subscriberId, capGb, throttled ? 1 : 0, reason, now());
  audit(userId, 'fup.override', 'subscriber', subscriberId, { cap_gb: capGb, throttled });
}
