import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { execFile } from 'node:child_process';
import { db, now, getSettings, audit } from '../db.js';
import { fail } from '../lib/http.js';

function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const start = performance.now();
    const sock = net.connect({ host, port });
    let done = false;
    const finish = (ok, error = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolve({ ok, latency_ms: Number((performance.now() - start).toFixed(2)), error });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('error', (err) => finish(false, err.code || err.message));
  });
}

function httpProbe(host, port, timeoutMs, secure = false) {
  return new Promise((resolve) => {
    const start = performance.now();
    const url = `${secure ? 'https' : 'http'}://${host.includes(':') ? `[${host}]` : host}:${port}/`;
    const client = secure ? https : http;
    const req = client.get(url, { timeout: timeoutMs, rejectUnauthorized: process.env.MONITOR_TLS_INSECURE !== '1' }, (res) => {
      res.resume();
      const ok = res.statusCode >= 200 && res.statusCode < 500;
      resolve({ ok, latency_ms: Number((performance.now() - start).toFixed(2)), error: ok ? '' : `HTTP ${res.statusCode}` });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', (err) => resolve({ ok: false, latency_ms: Number((performance.now() - start).toFixed(2)), error: err.code || err.message }));
  });
}

function icmpProbe(host, timeoutMs) {
  return new Promise((resolve) => {
    const start = performance.now();
    execFile('ping', ['-n', '-c', '2', '-W', String(Math.max(1, Math.ceil(timeoutMs / 1000))), host],
      { timeout: timeoutMs + 1000 }, (err, stdout) => {
        const lossMatch = String(stdout).match(/(\d+(?:\.\d+)?)%\s+packet loss/);
        const rttMatch = String(stdout).match(/rtt min\/avg\/max[^=]*=\s*[\d.]+\/([\d.]+)/);
        const ok = !err && /2 received|1 received/.test(String(stdout));
        resolve({
          ok,
          latency_ms: rttMatch ? Number(rttMatch[1]) : Number((performance.now() - start).toFixed(2)),
          loss_pct: lossMatch ? Number(lossMatch[1]) : (ok ? 0 : 100),
          error: ok ? '' : (err?.message || 'ICMP unavailable'),
        });
      });
  });
}

export function validateProbeHost(host) {
  const value = String(host || '').trim();
  if (!value || value.length > 253 || value.startsWith('-')) fail(400, 'Invalid probe host');
  if (net.isIP(value)) return value;
  if (!/^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(value)) {
    fail(400, 'Invalid probe host');
  }
  return value;
}

export async function probeTarget(target) {
  const probeHost = validateProbeHost(target.host);
  target = { ...target, host: probeHost };
  const attempts = 3;
  const timeoutMs = Math.min(10000, Number(target.timeout_ms) || 1500);
  const results = [];
  for (let i = 0; i < attempts; i++) {
    const checkType = target.check_type || 'tcp';
    if (checkType === 'http' || checkType === 'https') {
      results.push(await httpProbe(target.host, Number(target.check_port) || (checkType === 'https' ? 443 : 80), timeoutMs, checkType === 'https'));
    } else if (checkType === 'icmp') {
      const r = await icmpProbe(target.host, timeoutMs);
      results.push(r);
      if (r.loss_pct !== undefined) break;
    } else {
      results.push(await tcpProbe(target.host, Number(target.check_port) || 80, timeoutMs));
    }
  }
  const okCount = results.filter((r) => r.ok).length;
  const latencies = results.filter((r) => r.ok && Number.isFinite(r.latency_ms)).map((r) => r.latency_ms);
  const latency = latencies.length ? Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2)) : null;
  const lossPct = results[0]?.loss_pct !== undefined ? results[0].loss_pct : Number((((attempts - okCount) / attempts) * 100).toFixed(1));
  return { ok: okCount > 0, latency_ms: latency, loss_pct: lossPct,
    error: okCount === attempts ? '' : (results.find((r) => r.error)?.error || 'packet loss') };
}

export async function checkTarget(target, userId = null) {
  const probe = await probeTarget(target);
  const ts = now();
  db.prepare('INSERT INTO monitor_samples (target_id, ok, latency_ms, checked_at) VALUES (?, ?, ?, ?)')
    .run(target.id, probe.ok ? 1 : 0, probe.latency_ms, ts);
  const recent = db.prepare('SELECT ok, latency_ms FROM monitor_samples WHERE target_id = ? ORDER BY id DESC LIMIT 10').all(target.id);
  const loss = Number(((recent.filter((r) => !r.ok).length / recent.length) * 100).toFixed(1));
  const avgLatency = recent.some((r) => r.ok) ? Number((recent.filter((r) => r.ok).reduce((a, r) => a + r.latency_ms, 0) / recent.filter((r) => r.ok).length).toFixed(2)) : null;
  let status = 'up';
  if (!probe.ok || loss >= 90) status = 'down';
  else if (loss >= (Number(target.loss_warn_pct) || 10) || (avgLatency !== null && avgLatency > (Number(target.latency_warn_ms) || 150))) status = 'degraded';
  db.prepare(`UPDATE monitor_targets SET status=?, last_latency_ms=?, last_loss_pct=?, last_checked_at=? WHERE id=?`)
    .run(status, probe.latency_ms, loss, ts, target.id);

  const openIncident = db.prepare("SELECT * FROM network_incidents WHERE target_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(target.id);
  if (status === 'down' && !openIncident) {
    db.prepare(`INSERT INTO network_incidents (tenant_id, target_id, title, severity, status, cause, started_at)
      VALUES (?, ?, ?, 'critical', 'open', ?, ?)`)
      .run(target.tenant_id, target.id, `Outage detected: ${target.name}`, probe.error, ts);
    audit(userId, 'monitor.outage', 'monitor_target', target.id, { error: probe.error });
  } else if (status !== 'down' && openIncident) {
    db.prepare("UPDATE network_incidents SET status='resolved', resolved_at=? WHERE id=?").run(ts, openIncident.id);
    audit(userId, 'monitor.recovery', 'network_incident', openIncident.id, {});
  }
  return { target_id: target.id, status, ...probe, rolling_loss_pct: loss, rolling_avg_latency_ms: avgLatency };
}

export async function runMonitoringCycle(tenantId = null, userId = null) {
  const targets = tenantId
    ? db.prepare('SELECT * FROM monitor_targets WHERE active = 1 AND tenant_id = ?').all(tenantId)
    : db.prepare('SELECT * FROM monitor_targets WHERE active = 1').all();
  const results = [];
  for (const t of targets) results.push(await checkTarget(t, userId));
  return { checked: results.length, down: results.filter((r) => r.status === 'down').length, results };
}

export function getTopology(tenantId) {
  const nodes = [];
  const targets = db.prepare(`SELECT id, name, host, kind, status, parent_id, nas_id, router_id, last_latency_ms
    FROM monitor_targets WHERE tenant_id = ? AND active = 1`).all(tenantId);
  for (const t of targets) nodes.push({ id: `target:${t.id}`, label: t.name, type: t.kind,
    host: t.host, status: t.status, latency_ms: t.last_latency_ms, parent_id: t.parent_id ? `target:${t.parent_id}` : null });
  const nas = db.prepare('SELECT id, name, short_name, ip_address, status FROM nas_devices WHERE tenant_id = ?').all(tenantId);
  for (const n of nas) nodes.push({ id: `nas:${n.id}`, label: n.name, type: 'nas', host: n.ip_address, status: n.status });
  const routers = db.prepare('SELECT id, name, host, status FROM mikrotik_routers WHERE tenant_id = ?').all(tenantId);
  for (const r of routers) nodes.push({ id: `router:${r.id}`, label: r.name, type: 'mikrotik', host: r.host, status: r.status });
  const olts = db.prepare('SELECT id, name, host, vendor, status FROM olt_devices WHERE tenant_id = ?').all(tenantId);
  for (const o of olts) nodes.push({ id: `olt:${o.id}`, label: o.name, type: `olt-${o.vendor}`, host: o.host, status: o.status });

  const links = db.prepare('SELECT * FROM topology_links WHERE tenant_id = ?').all(tenantId)
    .map((l) => ({ id: l.id, from: `${l.from_type}:${l.from_id}`, to: `${l.to_type}:${l.to_id}`,
      link_type: l.link_type, capacity_mbps: l.capacity_mbps, status: l.status }));
  for (const t of targets) if (t.parent_id) links.push({ from: `target:${t.parent_id}`, to: `target:${t.id}`, link_type: 'parent', status: t.status === 'down' ? 'down' : 'up' });
  for (const t of targets) {
    if (t.nas_id) links.push({ from: `nas:${t.nas_id}`, to: `target:${t.id}`, link_type: 'uplink', status: t.status === 'down' ? 'down' : 'up' });
    if (t.router_id) links.push({ from: `router:${t.router_id}`, to: `target:${t.id}`, link_type: 'uplink', status: t.status === 'down' ? 'down' : 'up' });
  }
  return { nodes, links };
}

let loopTimer = null;
export function startMonitorLoop() {
  if (loopTimer) return;
  const sec = Math.max(15, Number(getSettings().monitor_interval_sec) || 60);
  loopTimer = setInterval(() => {
    const tenants = db.prepare('SELECT id FROM tenants WHERE status = \'active\'').all();
    for (const t of tenants) {
      runMonitoringCycle(t.id).catch(() => {});
    }
  }, sec * 1000);
  loopTimer.unref?.();
}
export function stopMonitorLoop() {
  if (loopTimer) { clearInterval(loopTimer); loopTimer = null; }
}
