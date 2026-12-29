import { db, now, audit } from '../db.js';
import { fail } from '../lib/http.js';
import { encryptSecret, decryptSecret } from './crypto.js';
import { RouterOSClient } from './routeros.js';

export function publicRouter(r) {
  if (!r) return null;
  const { secret_enc, ...rest } = r;
  return { ...rest, has_secret: Boolean(secret_enc) };
}

export function getRouter(id, tenantId) {
  const r = db.prepare('SELECT * FROM mikrotik_routers WHERE id = ? AND tenant_id = ?').get(id, tenantId);
  if (!r) fail(404, 'MikroTik router not found');
  return r;
}

export function clientFor(router) {
  return new RouterOSClient({
    host: router.host,
    port: router.api_port,
    username: router.username,
    password: decryptSecret(router.secret_enc),
    useTls: Boolean(router.use_tls),
  });
}

function logSync(tenantId, routerId, action, status, detail, subscriberId = null) {
  db.prepare(`INSERT INTO router_sync_logs (tenant_id, router_id, subscriber_id, action, status, detail, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(tenantId, routerId, subscriberId, action, status, String(detail), now());
}

function rate(mbps) {
  const m = Math.max(1, Number(mbps) || 1);
  return Number.isInteger(m) ? `${m}M` : `${m}M`;
}

export function bandwidthLimits(plan, throttled = false, throttleMbps = 2) {
  const down = throttled ? throttleMbps : (Number(plan?.download_mbps) || 10);
  const up = throttled ? throttleMbps : (Number(plan?.upload_mbps) || 10);
  const burst = Number(plan?.burst_ratio) || 1.5;
  return {
    down, up,
    maxLimit: `${rate(up)}/${rate(down)}`,
    limitAt: `${rate(up)}/${rate(down)}`,
    burstLimit: `${rate(Math.round(up * burst))}/${rate(Math.round(down * burst))}`,
  };
}

export async function testRouterConnection(router) {
  const client = clientFor(router);
  try {
    const { rows } = await client.command('/system/resource/print');
    const res = rows[0] || {};
    const uptime = parseUptime(res['uptime']);
    db.prepare(`UPDATE mikrotik_routers SET status = 'online', version = ?, cpu_load = ?, memory_used = ?,
      uptime_sec = ?, last_seen_at = ?, last_error = '', updated_at = ? WHERE id = ?`)
      .run(res.version || '', Number(res['cpu-load']) || 0, parseMemory(res['free-memory'], res['total-memory']),
        uptime, now(), now(), router.id);
    return { ok: true, version: res.version || '', cpu_load: Number(res['cpu-load']) || 0,
      uptime_sec: uptime, board: res['board-name'] || '' };
  } catch (err) {
    db.prepare("UPDATE mikrotik_routers SET status = 'offline', last_error = ?, updated_at = ? WHERE id = ?")
      .run(err.message, now(), router.id);
    return { ok: false, error: err.message };
  } finally {
    client.close();
  }
}

export function parseUptime(str) {
  if (!str) return 0;
  let sec = 0;
  const w = String(str).match(/(\d+)(w|d|h|m|s)/g) || [];
  for (const part of w) {
    const [, n, unit] = part.match(/(\d+)(w|d|h|m|s)/);
    sec += Number(n) * ({ w: 604800, d: 86400, h: 3600, m: 60, s: 1 }[unit]);
  }
  return sec;
}

export function parseMemory(free, total) {
  const f = Number(free), t = Number(total);
  return t > 0 && Number.isFinite(f) ? Math.round((1 - f / t) * 100) : null;
}

export async function syncRouter(router, userId = null) {
  const client = clientFor(router);
  try {
    const [resource, active, secrets, profiles, queues] = await Promise.all([
      client.command('/system/resource/print'),
      client.command('/ppp/active/print'),
      client.command('/ppp/secret/print'),
      client.command('/ppp/profile/print'),
      client.command('/queue/simple/print'),
    ]);
    const res = resource.rows[0] || {};
    db.prepare(`UPDATE mikrotik_routers SET status = 'online', version = ?, cpu_load = ?, memory_used = ?,
      uptime_sec = ?, last_seen_at = ?, last_error = '', updated_at = ? WHERE id = ?`)
      .run(res.version || '', Number(res['cpu-load']) || 0,
        parseMemory(res['free-memory'], res['total-memory']), parseUptime(res['uptime']), now(), now(), router.id);
    const summary = {
      version: res.version || '', cpu_load: Number(res['cpu-load']) || 0,
      uptime_sec: parseUptime(res['uptime']), active_sessions: active.rows.length,
      ppp_secrets: secrets.rows.length, profiles: profiles.rows.length, queues: queues.rows.length,
    };
    logSync(router.tenant_id, router.id, 'sync', 'ok', JSON.stringify(summary));
    audit(userId, 'mikrotik.sync', 'mikrotik_router', router.id, summary);
    return summary;
  } catch (err) {
    db.prepare("UPDATE mikrotik_routers SET status = 'offline', last_error = ?, updated_at = ? WHERE id = ?")
      .run(err.message, now(), router.id);
    logSync(router.tenant_id, router.id, 'sync', 'error', err.message);
    throw err;
  } finally {
    client.close();
  }
}

export async function getRouterHealth(router) {
  const client = clientFor(router);
  try {
    const [res, active] = await Promise.all([
      client.command('/system/resource/print'),
      client.command('/ppp/active/print'),
    ]);
    const r = res.rows[0] || {};
    return {
      status: 'online', version: r.version || '', board: r['board-name'] || '',
      cpu_load: Number(r['cpu-load']) || 0,
      memory_used: parseMemory(r['free-memory'], r['total-memory']),
      uptime_sec: parseUptime(r['uptime']),
      active_sessions: active.rows.length,
      free_memory_bytes: Number(r['free-memory']) || 0,
      total_memory_bytes: Number(r['total-memory']) || 0,
      checked_at: now(),
    };
  } finally { client.close(); }
}

async function ensureProfile(client, plan) {
  const name = `ISP-${plan.code}`;
  const { rows } = await client.command('/ppp/profile/print', [`?name=${name}`]);
  const existing = rows[0];
  const bw = bandwidthLimits(plan);
  const words = [
    `=name=${name}`,
    `=rate-limit=${bw.maxLimit}`,
    `=burst-limit=${bw.burstLimit}`,
    `=burst-threshold=${bw.maxLimit}`,
    `=burst-time=8s/8s`,
  ];
  if (existing) await client.command('/ppp/profile/set', [`=.id=${existing['.id']}`, ...words]);
  else await client.command('/ppp/profile/add', words);
  return name;
}

async function ensureQueue(client, subscriber, plan, throttled, throttleMbps) {
  const name = `q-${subscriber.pppoe_username}`;
  const bw = bandwidthLimits(plan, throttled, throttleMbps);
  const target = subscriber.static_ip ? `${subscriber.static_ip}/32` : subscriber.pppoe_username;
  const words = [
    `=name=${name}`, `=target=${target}`,
    `=max-limit=${bw.maxLimit}`, `=limit-at=${bw.limitAt}`,
    `=burst-limit=${bw.burstLimit}`, `=burst-threshold=${bw.maxLimit}`,
    `=burst-time=8s/8s`,
  ];
  const { rows } = await client.command('/queue/simple/print', [`?name=${name}`]);
  if (rows[0]) await client.command('/queue/simple/set', [`=.id=${rows[0]['.id']}`, ...words]);
  else await client.command('/queue/simple/add', words);
  return name;
}

export async function provisionSubscriber(router, subscriber, userId = null) {
  const plan = subscriber.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(subscriber.plan_id) : null;
  if (!plan) fail(400, 'Subscriber has no service plan');
  const client = clientFor(router);
  try {
    const profile = await ensureProfile(client, plan);
    const { rows } = await client.command('/ppp/secret/print', [`?name=${subscriber.pppoe_username}`]);
    const secret = rows[0];
    const words = [
      `=name=${subscriber.pppoe_username}`,
      `=password=${subscriber.pppoe_password}`,
      `=service=pppoe`,
      `=profile=${profile}`,
      `=disabled=${subscriber.status === 'active' ? 'no' : 'yes'}`,
    ];
    if (subscriber.static_ip) words.push(`=remote-address=${subscriber.static_ip}`);
    if (subscriber.mac_address) words.push(`=caller-id=${subscriber.mac_address.toUpperCase()}`);
    if (plan.vlan_id) words.push(`=comment=VLAN:${plan.vlan_id}`);
    if (secret) await client.command('/ppp/secret/set', [`=.id=${secret['.id']}`, ...words]);
    else await client.command('/ppp/secret/add', words);

    const quota = db.prepare('SELECT * FROM quota_overrides WHERE subscriber_id = ?').get(subscriber.id);
    const throttleMbps = Number(db.prepare("SELECT value FROM settings WHERE key = 'fup_throttle_mbps'").get()?.value) || 2;
    const queue = await ensureQueue(client, subscriber, plan, Boolean(quota?.throttled), throttleMbps);
    const detail = { profile, queue, pppoe_username: subscriber.pppoe_username };
    logSync(router.tenant_id, router.id, 'provision', 'ok', JSON.stringify(detail), subscriber.id);
    audit(userId, 'mikrotik.provision', 'subscriber', subscriber.id, { router_id: router.id, ...detail });
    return detail;
  } catch (err) {
    logSync(router.tenant_id, router.id, 'provision', 'error', err.message, subscriber.id);
    throw err;
  } finally { client.close(); }
}

export async function setSubscriberState(router, subscriber, action, userId = null) {
  const client = clientFor(router);
  try {
    const { rows } = await client.command('/ppp/secret/print', [`?name=${subscriber.pppoe_username}`]);
    const secret = rows[0];
    if (!secret) fail(404, 'PPPoE secret does not exist on this router; provision the subscriber first');
    let detail;
    if (action === 'suspend' || action === 'activate') {
      await client.command('/ppp/secret/set', [`=.id=${secret['.id']}`, `=disabled=${action === 'suspend' ? 'yes' : 'no'}`]);
      if (action === 'suspend') await disconnectSubscriberOnRouter(client, subscriber.pppoe_username);
      detail = { action, disabled: action === 'suspend' };
    } else if (action === 'disconnect') {
      const removed = await disconnectSubscriberOnRouter(client, subscriber.pppoe_username);
      detail = { action, disconnected: removed };
    } else fail(400, 'Unknown subscriber action');
    logSync(router.tenant_id, router.id, action, 'ok', JSON.stringify(detail), subscriber.id);
    audit(userId, `mikrotik.${action}`, 'subscriber', subscriber.id, { router_id: router.id });
    return detail;
  } catch (err) {
    logSync(router.tenant_id, router.id, action, 'error', err.message, subscriber.id);
    throw err;
  } finally { client.close(); }
}

async function disconnectSubscriberOnRouter(client, username) {
  const { rows } = await client.command('/ppp/active/print', [`?name=${username}`]);
  for (const row of rows) await client.command('/ppp/active/remove', [`=.id=${row['.id']}`]);
  return rows.length;
}

export async function backupRouter(router, userId = null) {
  const client = clientFor(router);
  try {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const filename = `isp-backup-${stamp}.backup`;
    await client.command('/system/backup/save', [`=name=${filename}`]);
    const [resource, secrets, profiles, queues] = await Promise.all([
      client.command('/system/resource/print'),
      client.command('/ppp/secret/print'),
      client.command('/ppp/profile/print'),
      client.command('/queue/simple/print'),
    ]);
    // Passwords are intentionally redacted in the stored configuration snapshot.
    const snapshot = {
      router: router.name, filename, saved_at: now(),
      resource: resource.rows[0] || {},
      profiles: profiles.rows,
      queues: queues.rows,
      secrets: secrets.rows.map((s) => ({ ...s, password: '[REDACTED]' })),
    };
    const text = JSON.stringify(snapshot, null, 2);
    const r = db.prepare(`INSERT INTO router_backups (tenant_id, router_id, filename, size_bytes, config_text, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(router.tenant_id, router.id, filename, Buffer.byteLength(text), text, now());
    logSync(router.tenant_id, router.id, 'backup', 'ok', filename);
    audit(userId, 'mikrotik.backup', 'mikrotik_router', router.id, { filename });
    return db.prepare('SELECT id, router_id, filename, size_bytes, created_at FROM router_backups WHERE id = ?').get(Number(r.lastInsertRowid));
  } finally { client.close(); }
}
