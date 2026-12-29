import { db, now, getSettings, audit } from '../db.js';
import { fail } from '../lib/http.js';
import { encryptSecret, decryptSecret } from './crypto.js';
import { createOltAdapter, CAPABILITIES, VENDORS } from './olt/adapters.js';
import { createNotification } from './notifications.js';

export { CAPABILITIES as OLT_CAPABILITIES, VENDORS as OLT_VENDORS };

export function publicOlt(d) {
  if (!d) return null;
  const { secret_enc, ...rest } = d;
  return { ...rest, has_secret: Boolean(secret_enc),
    capabilities: CAPABILITIES[String(d.vendor).toLowerCase()] || null };
}

export function getOlt(id, tenantId) {
  const d = db.prepare('SELECT * FROM olt_devices WHERE id = ? AND tenant_id = ?').get(id, tenantId);
  if (!d) fail(404, 'OLT device not found');
  return d;
}

export function getOnu(id, tenantId) {
  const o = db.prepare(`SELECT o.*, d.name AS olt_name, d.vendor AS olt_vendor,
    s.account_no, s.full_name AS subscriber_name FROM onu_devices o
    JOIN olt_devices d ON d.id = o.olt_id LEFT JOIN subscribers s ON s.id = o.subscriber_id
    WHERE o.id = ? AND o.tenant_id = ?`).get(id, tenantId);
  if (!o) fail(404, 'ONU not found');
  return o;
}

export function adapterFor(device, transport = null) {
  return createOltAdapter({ ...device, password: decryptSecret(device.secret_enc) }, transport);
}

function thresholds() {
  const s = getSettings();
  return {
    warn: Number(s.optical_warn_dbm) || -25,
    critical: Number(s.optical_critical_dbm) || -28,
  };
}

function recordOpticalAlerts(tenantId, onu) {
  if (onu.rx_power_dbm === null || onu.rx_power_dbm === undefined) return [];
  const { warn, critical } = thresholds();
  const rx = Number(onu.rx_power_dbm);
  let kind = null, severity = 'warning';
  if (rx <= critical) { kind = 'optical_critical'; severity = 'critical'; }
  else if (rx <= warn) { kind = 'optical_low'; severity = 'warning'; }
  else kind = 'optical_ok';
  const created = [];
  const existingOpen = db.prepare("SELECT id FROM optical_alerts WHERE onu_id = ? AND kind = ? AND acknowledged_at IS NULL")
    .get(onu.id, kind);
  if (kind !== 'optical_ok' && !existingOpen) {
    const message = `ONU ${onu.serial_no} Rx optical power ${rx.toFixed(1)} dBm (${severity} threshold ${(severity === 'critical' ? critical : warn)} dBm)`;
    const r = db.prepare(`INSERT INTO optical_alerts (tenant_id, onu_id, kind, severity, value, message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(tenantId, onu.id, kind, severity, rx, message, now());
    created.push(db.prepare('SELECT * FROM optical_alerts WHERE id = ?').get(Number(r.lastInsertRowid)));
    if (onu.subscriber_id) {
      createNotification({ subscriberId: onu.subscriber_id, template: 'maintenance',
        subject: 'Fiber signal alert', body: message });
    }
    if (severity === 'critical') {
      db.prepare(`INSERT INTO fiber_faults (tenant_id, onu_id, subscriber_id, title, severity, status, details, reported_at)
        VALUES (?, ?, ?, ?, 'critical', 'open', ?, ?)`)
        .run(tenantId, onu.id, onu.subscriber_id, `Low optical power on ${onu.serial_no}`, message, now());
    }
  }
  return created;
}

function upsertOnu(device, row) {
  const ts = now();
  const existing = db.prepare('SELECT * FROM onu_devices WHERE olt_id = ? AND serial_no = ?')
    .get(device.id, row.serial_no);
  if (existing) {
    db.prepare(`UPDATE onu_devices SET pon_slot=?, pon_port=?, ont_id=?, status=?,
      rx_power_dbm=COALESCE(?, rx_power_dbm), tx_power_dbm=COALESCE(?, tx_power_dbm),
      last_seen_at=?, updated_at=? WHERE id=?`)
      .run(row.pon_slot ?? existing.pon_slot, row.pon_port ?? existing.pon_port,
        row.ont_id ?? existing.ont_id, row.status || existing.status,
        row.rx_power_dbm ?? existing.rx_power_dbm, row.tx_power_dbm ?? existing.tx_power_dbm, ts, ts, existing.id);
    return db.prepare('SELECT * FROM onu_devices WHERE id = ?').get(existing.id);
  }
  const r = db.prepare(`INSERT INTO onu_devices
    (tenant_id, olt_id, serial_no, pon_slot, pon_port, ont_id, status, rx_power_dbm, tx_power_dbm, last_seen_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(device.tenant_id, device.id, row.serial_no, row.pon_slot || 0, row.pon_port || 0,
      row.ont_id || 0, row.status || 'discovered', row.rx_power_dbm ?? null, row.tx_power_dbm ?? null, ts, ts, ts);
  return db.prepare('SELECT * FROM onu_devices WHERE id = ?').get(Number(r.lastInsertRowid));
}

export async function discoverOnus(device, userId = null, transport = null) {
  const adapter = adapterFor(device, transport);
  try {
    const rows = await adapter.discover();
    const alerts = [];
    for (const row of rows) {
      const onu = upsertOnu(device, row);
      alerts.push(...recordOpticalAlerts(device.tenant_id, onu));
    }
    db.prepare("UPDATE olt_devices SET status='online', last_seen_at=?, last_error='', updated_at=? WHERE id=?")
      .run(now(), now(), device.id);
    audit(userId, 'olt.discover', 'olt_device', device.id, { count: rows.length });
    return { discovered: rows.length, alerts: alerts.length };
  } catch (err) {
    db.prepare("UPDATE olt_devices SET status='offline', last_error=?, updated_at=? WHERE id=?")
      .run(err.message, now(), device.id);
    throw err;
  } finally { adapter.close(); }
}

export async function pollOptical(device, userId = null, transport = null) {
  const adapter = adapterFor(device, transport);
  try {
    const onus = db.prepare('SELECT * FROM onu_devices WHERE olt_id = ?').all(device.id);
    let alerts = 0;
    for (const onu of onus) {
      const values = await adapter.optical(onu);
      if (values.rx_power_dbm === null || values.rx_power_dbm === undefined) continue;
      db.prepare('UPDATE onu_devices SET rx_power_dbm=?, tx_power_dbm=COALESCE(?, tx_power_dbm), last_seen_at=?, updated_at=? WHERE id=?')
        .run(values.rx_power_dbm, values.tx_power_dbm ?? null, now(), now(), onu.id);
      alerts += recordOpticalAlerts(device.tenant_id, { ...onu, ...values }).length;
    }
    db.prepare("UPDATE olt_devices SET status='online', last_seen_at=?, updated_at=? WHERE id=?")
      .run(now(), now(), device.id);
    return { polled: onus.length, alerts };
  } finally { adapter.close(); }
}

export async function provisionOnu(onu, subscriberId = null, userId = null, transport = null) {
  const device = getOlt(onu.olt_id, onu.tenant_id);
  const adapter = adapterFor(device, transport);
  const subscriber = subscriberId ? db.prepare('SELECT * FROM subscribers WHERE id = ? AND tenant_id = ?')
    .get(subscriberId, onu.tenant_id) : null;
  if (subscriberId && !subscriber) fail(404, 'Subscriber not found');
  try {
    const response = await adapter.provision(onu, subscriber);
    db.prepare('UPDATE onu_devices SET subscriber_id=?, status=?, updated_at=? WHERE id=?')
      .run(subscriber?.id ?? onu.subscriber_id, 'provisioned', now(), onu.id);
    audit(userId, 'olt.onu_provision', 'onu', onu.id, { subscriber_id: subscriber?.id, olt_id: device.id });
    return { ok: true, response: String(response).slice(-500), subscriber_id: subscriber?.id ?? onu.subscriber_id };
  } finally { adapter.close(); }
}

export async function deactivateOnu(onu, userId = null, transport = null) {
  const device = getOlt(onu.olt_id, onu.tenant_id);
  const adapter = adapterFor(device, transport);
  try {
    const response = await adapter.deactivate(onu);
    db.prepare("UPDATE onu_devices SET status='deactivated', updated_at=? WHERE id=?").run(now(), onu.id);
    audit(userId, 'olt.onu_deactivate', 'onu', onu.id, { olt_id: device.id });
    return { ok: true, response: String(response).slice(-500) };
  } finally { adapter.close(); }
}

export function createEncryptedOlt(tenantId, body) {
  return {
    tenant_id: tenantId,
    name: String(body.name).trim(),
    vendor: String(body.vendor).toLowerCase(),
    model: String(body.model || '').trim(),
    host: String(body.host).trim(),
    port: Number(body.port) || 23,
    protocol: String(body.protocol || 'telnet'),
    username: String(body.username).trim(),
    secret_enc: encryptSecret(String(body.password || '')),
    snmp_community: String(body.snmp_community || ''),
    snmp_port: Number(body.snmp_port) || 161,
    optical_oid_template: String(body.optical_oid_template || ''),
    optical_scale: Number(body.optical_scale) || 1,
  };
}
