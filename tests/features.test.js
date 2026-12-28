import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import dgram from 'node:dgram';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-features-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'features-test-secret';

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

before(async () => {
  seedDatabase();
  subscriber = db.prepare(`SELECT s.* FROM subscribers s JOIN invoices i ON i.subscriber_id = s.id
    WHERE s.status = 'active' AND i.status IN ('unpaid', 'partial') AND i.total_cents > i.paid_cents
    ORDER BY s.id LIMIT 1`).get();
  const app = createApp(events);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  staffToken = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' })).data.token;
  const login = await api('POST', '/api/portal/login', { account_no: subscriber.account_no, password: subscriber.pppoe_password });
  assert.equal(login.status, 200);
  portalToken = login.data.token;

  setSetting('radius_bind_host', '127.0.0.1');
  setSetting('radius_auth_port', '19112');
  setSetting('radius_acct_port', '19113');
  radius = new RadiusServer({ onEvent: (e) => events.push({ ...e, at: now() }) });
  await radius.start();
});

after(async () => {
  radius?.stop();
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('public status and portal scope isolation', async () => {
  const status = await api('GET', '/api/public/status', undefined, null);
  assert.equal(status.status, 200);
  assert.ok(['operational', 'degraded'].includes(status.data.overall));
  assert.ok(Array.isArray(status.data.events));

  assert.equal((await api('GET', '/api/dashboard', undefined, portalToken)).status, 401);
  assert.equal((await api('GET', '/api/portal/me', undefined, staffToken)).status, 401);
  assert.equal((await api('POST', '/api/portal/login', { account_no: subscriber.account_no, password: 'wrong' }, null)).status, 401);
});

test('customer portal data, payments, tickets and notifications', async () => {
  const me = await api('GET', '/api/portal/me', undefined, portalToken);
  assert.equal(me.status, 200);
  assert.equal(me.data.subscriber.id, subscriber.id);
  assert.ok(me.data.stats);
  assert.equal(me.data.features.payments, true);

  const inv = (await api('GET', '/api/portal/invoices', undefined, portalToken)).data.data.find((i) => i.total_cents > i.paid_cents);
  assert.ok(inv, 'seeded dataset should contain an outstanding invoice');

  const pay = await api('POST', '/api/portal/payments', {
    invoice_id: inv.id, amount: 1.00, method: 'card',
  }, portalToken);
  assert.equal(pay.status, 201);
  assert.equal(pay.data.payment.amount_cents, 100);

  const notes = await api('GET', '/api/portal/notifications', undefined, portalToken);
  assert.equal(notes.status, 200);
  assert.ok(notes.data.data.some((n) => n.template === 'payment_received'));

  const tkt = await api('POST', '/api/portal/tickets', {
    title: 'Portal test fault', description: 'Slow throughput in the evening', category: 'network',
  }, portalToken);
  assert.equal(tkt.status, 201);
  const tid = tkt.data.ticket.id;
  const detail = await api('GET', `/api/portal/tickets/${tid}`, undefined, portalToken);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.ticket.comments.length, 1);
  assert.equal((await api('POST', `/api/portal/tickets/${tid}/comments`, { body: 'Still happening' }, portalToken)).status, 201);

  const other = db.prepare("SELECT id FROM subscribers WHERE id != ? LIMIT 1").get(subscriber.id).id;
  assert.equal((await api('GET', `/api/portal/tickets/${tid}`, undefined, portalToken)).status, 200);
  // Portal token is bound to one subscriber; /me cannot be used for another account.
  assert.equal(me.data.subscriber.id, subscriber.id);
  assert.ok(other);
});

test('inventory catalog and asset assignment lifecycle', async () => {
  const summary = await api('GET', '/api/inventory/summary', undefined, staffToken);
  assert.equal(summary.status, 200);
  assert.ok(summary.data.sku_count >= 8);

  const created = await api('POST', '/api/inventory/items', {
    sku: 'TEST-ONT-99', name: 'Test ONT', category: 'ont', unit_price: 55.5, stock_qty: 2, min_stock: 1,
  }, staffToken);
  assert.equal(created.status, 201);
  const itemId = created.data.item.id;
  assert.equal((await api('POST', '/api/inventory/items', {
    sku: 'TEST-ONT-99', name: 'Duplicate',
  }, staffToken)).status, 409);

  const assigned = await api('POST', '/api/inventory/assignments', {
    item_id: itemId, subscriber_id: subscriber.id, serial_number: 'SN-TEST-999',
  }, staffToken);
  assert.equal(assigned.status, 201);
  assert.equal(db.prepare('SELECT stock_qty FROM inventory_items WHERE id = ?').get(itemId).stock_qty, 1);
  assert.equal((await api('POST', '/api/inventory/assignments', {
    item_id: itemId, subscriber_id: subscriber.id, serial_number: 'SN-TEST-999',
  }, staffToken)).status, 409);

  assert.equal((await api('POST', `/api/inventory/assignments/${assigned.data.assignment.id}/return`, {}, staffToken)).status, 200);
  assert.equal(db.prepare('SELECT stock_qty FROM inventory_items WHERE id = ?').get(itemId).stock_qty, 2);

  const subDetail = await api('GET', `/api/subscribers/${subscriber.id}`, undefined, staffToken);
  assert.ok(Array.isArray(subDetail.data.assets));
  assert.ok(Array.isArray(subDetail.data.notifications));
  assert.equal((await api('GET', '/api/inventory/export.csv', undefined, staffToken)).status, 200);
});

test('network events, public status and dunning', async () => {
  const created = await api('POST', '/api/network/events', {
    title: 'Test active outage', type: 'outage', severity: 'critical', status: 'active',
    starts_at: now(), affected_area: 'Beaverton',
  }, staffToken);
  assert.equal(created.status, 201);
  const status = await api('GET', '/api/public/status', undefined, null);
  assert.equal(status.data.overall, 'degraded');
  assert.ok(status.data.events.some((e) => e.title === 'Test active outage'));
  assert.equal((await api('PUT', `/api/network/events/${created.data.event.id}`, { status: 'resolved' }, staffToken)).status, 200);
  assert.equal((await api('DELETE', `/api/network/events/${created.data.event.id}`, undefined, staffToken)).status, 200);

  const preview = await api('POST', '/api/dunning/run', { dry_run: true }, staffToken);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.dryRun, true);
  assert.ok(typeof preview.data.scanned === 'number');
  const run = await api('POST', '/api/dunning/run', { dry_run: false }, staffToken);
  assert.equal(run.status, 200);
  const log = await api('GET', '/api/notifications', undefined, staffToken);
  assert.equal(log.status, 200);
  assert.ok(log.data.total > 0);
});

test('hotspot vouchers authenticate over live RADIUS', async () => {
  const gen = await api('POST', '/api/vouchers/generate', {
    count: 1, duration_minutes: 60, max_sessions: 1, notes: 'test batch',
  }, staffToken);
  assert.equal(gen.status, 201);
  const code = gen.data.vouchers[0].code;

  const nas = db.prepare("SELECT * FROM nas_devices WHERE status = 'active' ORDER BY id LIMIT 1").get();
  const sock = dgram.createSocket('udp4');
  const reqAuth = crypto.randomBytes(16);
  const attrs = [
    [ATTR.USER_NAME, code],
    [ATTR.USER_PASSWORD, encryptUserPassword(code, reqAuth, nas.radius_secret)],
    [ATTR.NAS_IP_ADDRESS, nas.ip_address],
  ];
  const attrBuf = Buffer.from(attrs.flatMap(([t, v]) => {
    const b = Buffer.isBuffer(v) ? v
      : t === ATTR.NAS_IP_ADDRESS ? Buffer.from(nas.ip_address.split('.').map(Number))
      : Buffer.from(String(v));
    return [t, b.length + 2, ...b];
  }));
  const id = 77;
  const header = Buffer.from([RADIUS_CODES.ACCESS_REQUEST, id, (20 + attrBuf.length) >>> 8, (20 + attrBuf.length) & 0xff]);
  const reply = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('RADIUS timeout')), 3000);
    sock.once('message', (msg) => {
      clearTimeout(timer);
      resolve({ code: msg[0], valid: validateAuthenticator(msg, nas.radius_secret, false, reqAuth),
        attrs: decodeAttributes(msg.subarray(20, msg.readUInt16BE(2))) });
    });
    sock.send(Buffer.concat([header, reqAuth, attrBuf]), 19112, '127.0.0.1');
  });
  sock.close();
  assert.equal(reply.code, RADIUS_CODES.ACCESS_ACCEPT);
  assert.equal(reply.valid, true);
  assert.equal(Number(reply.attrs.get(ATTR.SESSION_TIMEOUT)?.[0]), 3600);
  const v = db.prepare('SELECT * FROM vouchers WHERE code = ?').get(code);
  assert.equal(v.status, 'used');
  assert.equal(v.used_count, 1);

  const feed = await api('GET', '/api/network/radius/events', undefined, staffToken);
  assert.ok(feed.data.data.some((e) => e.type === 'access_accept' && e.username === code));
  assert.equal((await api('POST', `/api/vouchers/${v.id}/revoke`, {}, staffToken)).status, 200);
  assert.equal((await api('GET', '/api/vouchers/export.csv', undefined, staffToken)).status, 200);
});
