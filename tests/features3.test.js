import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import dgram from 'node:dgram';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-features3-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'features3-test-secret';

const { db, now, setSetting } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');
const { RadiusServer, ATTR, RADIUS_CODES, encryptUserPassword, decodeAttributes, validateAuthenticator } =
  await import('../server/services/radius.js');

let server, base, staffToken, portalToken, radius, subscriber, events = [];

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

async function radiusAuth(username, password, secret) {
  const nas = db.prepare("SELECT * FROM nas_devices WHERE status = 'active' ORDER BY id LIMIT 1").get();
  const sock = dgram.createSocket('udp4');
  const reqAuth = crypto.randomBytes(16);
  const attrs = [
    [ATTR.USER_NAME, username],
    [ATTR.USER_PASSWORD, encryptUserPassword(password, reqAuth, secret)],
    [ATTR.NAS_IP_ADDRESS, nas.ip_address],
  ];
  const attrBuf = Buffer.from(attrs.flatMap(([t, v]) => {
    const b = Buffer.isBuffer(v) ? v
      : t === ATTR.NAS_IP_ADDRESS ? Buffer.from(nas.ip_address.split('.').map(Number))
      : Buffer.from(String(v));
    return [t, b.length + 2, ...b];
  }));
  const id = 91;
  const header = Buffer.from([RADIUS_CODES.ACCESS_REQUEST, id, (20 + attrBuf.length) >>> 8, (20 + attrBuf.length) & 0xff]);
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('RADIUS timeout')), 3000);
    sock.once('message', (msg) => {
      clearTimeout(timer);
      resolve({ code: msg[0], valid: validateAuthenticator(msg, secret, false, reqAuth),
        attrs: decodeAttributes(msg.subarray(20, msg.readUInt16BE(2))) });
    });
    sock.send(Buffer.concat([header, reqAuth, attrBuf]), 19114, '127.0.0.1');
  });
  sock.close();
  return reply;
}

before(async () => {
  seedDatabase();
  subscriber = db.prepare("SELECT * FROM subscribers WHERE status = 'active' ORDER BY id LIMIT 1").get();
  const app = createApp(events);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  staffToken = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' })).data.token;
  portalToken = (await api('POST', '/api/portal/login', {
    account_no: subscriber.account_no, password: subscriber.pppoe_password,
  })).data.token;
  setSetting('radius_bind_host', '127.0.0.1');
  setSetting('radius_auth_port', '19114');
  setSetting('radius_acct_port', '19115');
  radius = new RadiusServer({ onEvent: (e) => events.push({ ...e, at: now() }) });
  await radius.start();
});

after(async () => {
  radius?.stop();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('FUP usage quotas, evaluation, overrides and RADIUS throttling', async () => {
  const list = await api('GET', '/api/quotas', undefined, staffToken);
  assert.equal(list.status, 200);
  assert.equal(list.data.period, new Date().toISOString().slice(0, 7));
  assert.ok(list.data.summary.capped >= 20);
  assert.ok(list.data.data.some((r) => r.cap_gb === 100));
  assert.equal((await api('GET', '/api/quotas/export.csv', undefined, staffToken)).status, 200);

  const preview = await api('POST', '/api/quotas/evaluate', { apply: false }, staffToken);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.dryRun, true);
  assert.ok(preview.data.scanned > 0);

  const applied = await api('POST', '/api/quotas/evaluate', { apply: true }, staffToken);
  assert.equal(applied.status, 200);
  assert.equal(applied.data.dryRun, false);
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM quota_alerts').get().c > 0);
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE template IN ('quota_warning','quota_exceeded')").get().c > 0);

  const portalQuota = await api('GET', '/api/portal/quota', undefined, portalToken);
  assert.equal(portalQuota.status, 200);
  assert.equal(portalQuota.data.quota.subscriber_id, subscriber.id);
  assert.equal(typeof portalQuota.data.quota.used_gb, 'number');

  const detail = await api('GET', `/api/subscribers/${subscriber.id}`, undefined, staffToken);
  assert.ok(detail.data.quota);

  // Force a throttle override and verify RADIUS Filter-Id downgrade
  const secret = db.prepare("SELECT value FROM settings WHERE key = 'radius_secret'").get().value;
  const forced = await api('PUT', `/api/quotas/override/${subscriber.id}`, {
    cap_gb: 10, throttled: true, reason: 'Test throttle',
  }, staffToken);
  assert.equal(forced.status, 200);
  const reply = await radiusAuth(subscriber.pppoe_username, subscriber.pppoe_password, secret);
  assert.equal(reply.code, RADIUS_CODES.ACCESS_ACCEPT);
  const filterId = String(reply.attrs.get(ATTR.FILTER_ID)?.[0] || '');
  assert.ok(filterId.startsWith('FUP-'), `expected FUP Filter-Id, got ${filterId}`);
  assert.ok(filterId.includes('2M/2M'));

  assert.equal((await api('DELETE', `/api/quotas/override/${subscriber.id}`, undefined, staffToken)).status, 200);
  const bizPlan = db.prepare('SELECT * FROM plans WHERE data_cap_gb = 0 ORDER BY id LIMIT 1').get();
  const created = await api('POST', '/api/subscribers', {
    account_no: 'NS-UNCAPPED-1', full_name: 'Uncapped Test', plan_id: bizPlan.id,
    pppoe_username: 'uncappedtest', pppoe_password: 'uncappedpass', status: 'active',
  }, staffToken);
  assert.equal(created.status, 201);
  const normal = await radiusAuth('uncappedtest', 'uncappedpass', secret);
  assert.equal(normal.code, RADIUS_CODES.ACCESS_ACCEPT);
  assert.ok(String(normal.attrs.get(ATTR.FILTER_ID)?.[0]).startsWith(`${bizPlan.code}-`));
});

test('IPAM pools, allocations, static IP sync and release', async () => {
  const summary = await api('GET', '/api/ipam/summary', undefined, staffToken);
  assert.equal(summary.status, 200);
  assert.equal(summary.data.totals.pools, 3);

  const created = await api('POST', '/api/ipam/pools', {
    name: 'Test Pool', cidr: '100.64.99.0/29', gateway: '100.64.99.1', area: 'Test',
  }, staffToken);
  assert.equal(created.status, 201);
  const poolId = created.data.pool.id;
  assert.equal(created.data.pool.total, 5); // /29 = 8 addresses - network - broadcast - gateway

  assert.equal((await api('POST', '/api/ipam/pools', { name: 'Overlap Pool', cidr: '100.64.99.0/29' }, staffToken)).status, 409);

  const alloc = await api('POST', '/api/ipam/allocations', {
    pool_id: poolId, subscriber_id: subscriber.id, reassign: true, note: 'Test allocation',
  }, staffToken);
  assert.equal(alloc.status, 201);
  const ip = alloc.data.allocation.ip_address;
  assert.equal(db.prepare('SELECT static_ip FROM subscribers WHERE id = ?').get(subscriber.id).static_ip, ip);

  assert.equal((await api('POST', '/api/ipam/allocations', { pool_id: poolId, ip_address: ip }, staffToken)).status, 409);
  assert.equal((await api('POST', '/api/ipam/allocations', {
    pool_id: poolId, subscriber_id: subscriber.id,
  }, staffToken)).status, 409);

  const nas = db.prepare("SELECT * FROM nas_devices WHERE status = 'active' ORDER BY id LIMIT 1").get();
  const reply = await radiusAuth(subscriber.pppoe_username, subscriber.pppoe_password, nas.radius_secret);
  assert.equal(reply.code, RADIUS_CODES.ACCESS_ACCEPT);
  const framedIp = reply.attrs.get(ATTR.FRAMED_IP_ADDRESS)?.[0];
  assert.equal(framedIp, ip);

  assert.equal((await api('POST', `/api/ipam/allocations/${alloc.data.allocation.id}/release`, {}, staffToken)).status, 200);
  assert.equal(db.prepare('SELECT static_ip FROM subscribers WHERE id = ?').get(subscriber.id).static_ip, null);
  assert.equal((await api('GET', '/api/ipam/export.csv', undefined, staffToken)).status, 200);
  assert.equal((await api('DELETE', `/api/ipam/pools/${poolId}`, undefined, staffToken)).status, 200);
});

test('segmented bulk announcements deliver customer notifications', async () => {
  const activeCount = db.prepare("SELECT COUNT(*) AS c FROM subscribers WHERE status = 'active'").get().c;
  const preview = await api('POST', '/api/announcements/preview', { segment: { status: 'active' } }, staffToken);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.recipient_count, activeCount);

  const beforeCount = db.prepare('SELECT COUNT(*) AS c FROM notifications').get().c;
  const sent = await api('POST', '/api/announcements', {
    subject: 'Service update', body: 'All active accounts are upgraded.', template: 'announcement',
    segment: { status: 'active' },
  }, staffToken);
  assert.equal(sent.status, 201);
  assert.equal(sent.data.recipient_count, activeCount);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notifications').get().c - beforeCount, activeCount);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE template = 'announcement' AND subject = 'Service update'").get().c, activeCount);

  const portalNotes = await api('GET', '/api/portal/notifications', undefined, portalToken);
  assert.ok(portalNotes.data.data.some((n) => n.subject === 'Service update'));

  const history = await api('GET', '/api/announcements', undefined, staffToken);
  assert.equal(history.status, 200);
  assert.ok(history.data.data.length >= 4);
  assert.equal((await api('DELETE', `/api/announcements/${sent.data.announcement.id}`, undefined, staffToken)).status, 200);
});

test('backup includes new tables and RBAC restricts privileged actions', async () => {
  const backup = await api('GET', '/api/backup', undefined, staffToken);
  assert.equal(backup.status, 200);
  for (const t of ['quota_alerts', 'quota_overrides', 'ip_pools', 'ip_allocations', 'announcements']) {
    assert.ok(Array.isArray(backup.data.tables[t]), `backup missing ${t}`);
  }
  const supportToken = (await api('POST', '/api/auth/login', { username: 'support', password: 'support123' })).data.token;
  assert.equal((await api('PUT', `/api/quotas/override/${subscriber.id}`, { cap_gb: 5 }, supportToken)).status, 403);
  assert.equal((await api('POST', '/api/ipam/pools', { name: 'Nope', cidr: '100.65.0.0/24' }, supportToken)).status, 403);
  const techToken = (await api('POST', '/api/auth/login', { username: 'tech', password: 'tech123' })).data.token;
  assert.equal((await api('POST', '/api/announcements', {
    subject: 'Nope', body: 'Nope', segment: {},
  }, techToken)).status, 403);
});
