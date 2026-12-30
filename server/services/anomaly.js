import { db, now, audit, getSettings } from '../db.js';
import { fail } from '../lib/http.js';
import { tenantWhere } from './tenancy.js';

/**
 * AI/ML Anomaly Detection for ISP bandwidth usage.
 *
 * Uses statistical anomaly detection (z-score based) on subscriber
 * RADIUS accounting octets to flag unusual usage patterns that may
 * indicate fraud, compromised credentials, or faulty equipment.
 *
 * No external ML dependencies — pure Node.js statistics.
 */

function mean(values) {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdDev(values, m = null) {
  const mu = m ?? mean(values);
  if (values.length <= 1) return 0;
  const sq = values.reduce((a, v) => a + Math.pow(v - mu, 2), 0);
  return Math.sqrt(sq / (values.length - 1));
}

function zScore(value, m, sd) {
  if (sd === 0) return 0;
  return (value - m) / sd;
}

export function getAnomalyScores(tenantId, period = null) {
  const periodLabel = period || new Date().toISOString().slice(0, 7);
  const since = `${periodLabel}-01`;
  const nextMonth = new Date(since + 'T00:00:00Z');
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const until = nextMonth.toISOString().slice(0, 10);

  const rows = db.prepare(`
    SELECT s.id, s.account_no, s.full_name, s.plan_id, p.name AS plan_name,
           p.data_cap_gb,
           COALESCE(SUM(rs.input_octets + rs.output_octets), 0) AS total_octets
    FROM subscribers s
    LEFT JOIN plans p ON p.id = s.plan_id
    LEFT JOIN radius_sessions rs ON rs.subscriber_id = s.id
      AND rs.checked_at >= ? AND rs.checked_at < ?
    WHERE s.tenant_id = ? AND s.status = 'active'
    GROUP BY s.id, s.account_no, s.full_name, s.plan_id, p.name, p.data_cap_gb
  `).all(since, until, tenantId);

  if (rows.length === 0) return { period: periodLabel, scanned: 0, anomalies: [] };

  const octets = rows.map((r) => r.total_octets);
  const mu = mean(octets);
  const sd = stdDev(octets, mu);

  const capMultiplier = Number(getSettings().anomaly_cap_multiplier || 3);
  const zThreshold = Number(getSettings().anomaly_z_threshold || 2.5);

  const anomalies = [];
  for (const r of rows) {
    const z = zScore(r.total_octets, mu, sd);
    const capBytes = r.data_cap_gb ? r.data_cap_gb * 1024 * 1024 * 1024 : null;
    const pctCap = capBytes ? (r.total_octets / capBytes) * 100 : null;

    let severity = 'normal';
    let reason = '';
    if (z >= zThreshold && r.total_octets > mu * capMultiplier) {
      severity = 'critical';
      reason = `Usage ${z.toFixed(1)}σ above mean (${(r.total_octets / 1e9).toFixed(2)} GB)`;
    } else if (z >= 1.5 && r.total_octets > mu * 2) {
      severity = 'warning';
      reason = `Usage elevated ${z.toFixed(1)}σ above mean`;
    } else if (pctCap !== null && pctCap > 120) {
      severity = 'warning';
      reason = `Exceeds plan cap by ${(pctCap - 100).toFixed(0)}%`;
    }

    if (severity !== 'normal') {
      anomalies.push({
        subscriber_id: r.id,
        account_no: r.account_no,
        full_name: r.full_name,
        plan_name: r.plan_name,
        used_gb: Number((r.total_octets / 1e9).toFixed(2)),
        cap_gb: r.data_cap_gb || 0,
        pct_cap: pctCap ? Number(pctCap.toFixed(1)) : 0,
        z_score: Number(z.toFixed(2)),
        severity,
        reason,
        mean_gb: Number((mu / 1e9).toFixed(2)),
        std_dev_gb: Number((sd / 1e9).toFixed(2)),
      });
    }
  }

  anomalies.sort((a, b) => b.z_score - a.z_score);

  return {
    period: periodLabel,
    scanned: rows.length,
    mean_gb: Number((mu / 1e9).toFixed(2)),
    std_dev_gb: Number((sd / 1e9).toFixed(2)),
    z_threshold: zThreshold,
    anomalies,
    anomaly_count: anomalies.length,
  };
}

export function recordAnomalyEvent({ tenantId, subscriberId, severity, reason = '', zScore = 0, usedGb = 0 }) {
  const r = db.prepare(`INSERT INTO anomaly_events
    (tenant_id, subscriber_id, severity, reason, z_score, used_gb, acknowledged, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)`)
    .run(tenantId, subscriberId, severity, reason, zScore, usedGb, now());
  audit(null, 'anomaly.detected', 'subscriber', String(subscriberId), { severity, reason, z_score: zScore, used_gb: usedGb }, '');
  return db.prepare('SELECT * FROM anomaly_events WHERE id = ?').get(Number(r.lastInsertRowid));
}

export function listAnomalyEvents(tenantId, { limit = 50, offset = 0, severity } = {}) {
  const conds = [tenantWhere(tenantId, 'a')];
  const params = [tenantId];
  if (severity) {
    conds.push('a.severity = ?');
    params.push(severity);
  }
  const where = `WHERE ${conds.join(' AND ')}`;
  const rows = db.prepare(`
    SELECT a.*, s.account_no, s.full_name FROM anomaly_events a
    LEFT JOIN subscribers s ON s.id = a.subscriber_id
    ${where} ORDER BY a.created_at DESC LIMIT ? OFFSET ?
  `).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM anomaly_events a ${where}`).get(...params).c;
  return { data: rows, total, limit, offset };
}

export function acknowledgeAnomaly(tenantId, eventId, userId) {
  const row = db.prepare(`SELECT * FROM anomaly_events WHERE id = ? AND ${tenantWhere(tenantId, 'a')}`)
    .get(eventId, tenantId);
  if (!row) fail(404, 'Anomaly event not found');
  db.prepare('UPDATE anomaly_events SET acknowledged = 1, acknowledged_at = ?, acknowledged_by = ? WHERE id = ?')
    .run(now(), userId, eventId);
  audit(userId, 'anomaly.acknowledge', 'anomaly_event', String(eventId), {}, '');
  return { ok: true, id: eventId };
}

export function getAnomalySettings() {
  const s = getSettings();
  return {
    anomaly_enabled: s.anomaly_enabled === 'true',
    anomaly_z_threshold: Number(s.anomaly_z_threshold || 2.5),
    anomaly_cap_multiplier: Number(s.anomaly_cap_multiplier || 3),
    anomaly_auto_throttle: s.anomaly_auto_throttle === 'true',
  };
}

export function setAnomalySettings(updates) {
  const allowed = ['anomaly_enabled', 'anomaly_z_threshold', 'anomaly_cap_multiplier', 'anomaly_auto_throttle'];
  for (const [key, value] of Object.entries(updates)) {
    if (allowed.includes(key)) {
      db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value));
    }
  }
  return getAnomalySettings();
}
