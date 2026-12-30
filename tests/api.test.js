import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-suite-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'test-secret-key';

const { db, getSettings } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');
const {
  encryptUserPassword, decryptUserPassword, encodeAttributes, decodeAttributes,
  ATTR, RADIUS_CODES,
} = await import('../server/services/radius.js');

let server, base, token;

async function api(method, url, body, authToken = token) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, data: json, headers: res.headers };
}

before(async () => {
  seedDatabase();
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' }, null);
  assert.equal(login.status, 200);
  token = login.data.token;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('health and authentication', async () => {
  const health = await api('GET', '/api/health', undefined, null);
  assert.equal(health.status, 200);
  assert.equal(health.data.ok, true);

  const noAuth = await api('GET', '/api/dashboard', undefined, null);
  assert.equal(noAuth.status, 401);

  const bad = await api('POST', '/api/auth/login', { username: 'admin', password: 'nope' }, null);
  assert.equal(bad.status, 401);

  const me = await api('GET', '/api/auth/me');
  assert.equal(me.data.user.username, 'admin');
});

test('dashboard and reports', async () => {
  const d = await api('GET', '/api/dashboard');
  assert.equal(d.status, 200);
  assert.ok(d.data.kpis.active_subscribers > 0);
  assert.equal(d.data.revenue.length, 6);
  const r = await api('GET', '/api/reports/revenue');
  assert.equal(r.status, 200);
  assert.ok(r.data.series.length >= 3);
  const b = await api('GET', '/api/reports/bandwidth');
  assert.equal(b.data.series.length, 14);
});

test('plans CRUD', async () => {
  const created = await api('POST', '/api/plans', {
    name: 'Test 300', code: 'TEST-300', download_mbps: 300, upload_mbps: 100, price: 129,
  });
  assert.equal(created.status, 201);
  const id = created.data.plan.id;
  assert.equal(created.data.plan.price_cents, 12900);

  const updated = await api('PUT', `/api/plans/${id}`, { price: 139, active: 1 });
  assert.equal(updated.data.plan.price_cents, 13900);
  assert.equal((await api('DELETE', `/api/plans/${id}`)).status, 200);
});

test('subscribers CRUD and search', async () => {
  const list = await api('GET', '/api/subscribers?status=active&limit=5');
  assert.equal(list.status, 200);
  assert.ok(list.data.total > 0);

  const created = await api('POST', '/api/subscribers', {
    full_name: 'Test Customer', pppoe_username: 'testcust99', pppoe_password: 'Secret123!', plan_id: 1,
    email: 'test@example.com', phone: '555-0100',
  });
  assert.equal(created.status, 201);
  const id = created.data.subscriber.id;
  assert.match(created.data.subscriber.account_no, /^NS-/);

  const detail = await api('GET', `/api/subscribers/${id}`);
  assert.equal(detail.data.subscriber.full_name, 'Test Customer');

  const dup = await api('POST', '/api/subscribers', {
    full_name: 'Dup', pppoe_username: 'testcust99', pppoe_password: 'Secret123!',
  });
  assert.equal(dup.status, 409);

  assert.equal((await api('PUT', `/api/subscribers/${id}`, { status: 'suspended', company: 'Acme' })).status, 200);
  const creds = await api('POST', `/api/subscribers/${id}/credentials`, {});
  assert.ok(creds.data.pppoe_password.length > 6);
  assert.equal((await api('DELETE', `/api/subscribers/${id}`)).status, 200);
});

test('billing cycle, invoices, payments and aging', async () => {
  const run = await api('POST', '/api/billing/run', { period: '2020-01' });
  assert.equal(run.status, 200);
  assert.ok(run.data.created > 0);
  const invId = run.data.invoiceIds[0];
  const invoice = await api('GET', `/api/invoices/${invId}`);
  assert.equal(invoice.status, 200);
  assert.ok(invoice.data.invoice.items.length >= 1);

  const pay = await api('POST', `/api/invoices/${invId}/payments`, { amount: 10, method: 'card' });
  assert.equal(pay.status, 201);
  const afterPay = await api('GET', `/api/invoices/${invId}`);
  assert.equal(afterPay.data.invoice.paid_cents, 1000);
  assert.ok(['paid', 'partial'].includes(afterPay.data.invoice.status));

  const listing = await api('GET', '/api/invoices?limit=5');
  assert.equal(listing.status, 200);
  assert.ok(listing.data.summary.billed > 0);
  const aging = await api('GET', '/api/billing/aging');
  assert.equal(aging.status, 200);
  assert.ok('current' in aging.data.buckets);
  const csv = await api('GET', '/api/invoices/export.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.data, /Invoice,Account/);
});

test('NAS, sessions and RADIUS config', async () => {
  const nas = await api('GET', '/api/network/nas');
  assert.ok(nas.data.data.length > 0);
  const created = await api('POST', '/api/network/nas', {
    name: 'Test NAS', short_name: 'TST-NAS-01', ip_address: '10.99.0.1',
    vendor: 'MikroTik', radius_secret: 'testsecret',
  });
  assert.equal(created.status, 201);
  const cfg = await api('GET', `/api/network/nas/${created.data.nas.id}/config`);
  assert.match(cfg.data.config, /10\.99\.0\.1/);
  assert.equal((await api('DELETE', `/api/network/nas/${created.data.nas.id}`)).status, 200);

  const sessions = await api('GET', '/api/network/sessions?status=active');
  assert.equal(sessions.status, 200);
  const clients = await api('GET', '/api/network/radius/config/clients.conf');
  assert.match(clients.data, /client /);
});

test('tickets and comments', async () => {
  const created = await api('POST', '/api/tickets', {
    title: 'Test outage', description: 'No connectivity', priority: 'urgent', category: 'network',
  });
  assert.equal(created.status, 201);
  const id = created.data.ticket.id;
  assert.equal(created.data.ticket.comments.length, 1);
  const commented = await api('POST', `/api/tickets/${id}/comments`, { body: 'Technician dispatched' });
  assert.equal(commented.data.ticket.comments.length, 2);
  const updated = await api('PUT', `/api/tickets/${id}`, { status: 'resolved' });
  assert.equal(updated.data.ticket.status, 'resolved');
  assert.ok(updated.data.ticket.resolved_at);
  assert.equal((await api('DELETE', `/api/tickets/${id}`)).status, 200);
});

test('RBAC, settings, users, audit and backup', async () => {
  const billingLogin = await api('POST', '/api/auth/login', { username: 'billing', password: 'billing123' }, null);
  assert.equal(billingLogin.status, 200);
  const denied = await api('PUT', '/api/settings', { org_name: 'Hacked' }, billingLogin.data.token);
  assert.equal(denied.status, 403);

  const s = await api('PUT', '/api/settings', { org_name: 'Test ISP', tax_rate: '5' });
  assert.equal(s.status, 200);
  assert.equal(getSettings().org_name, 'Test ISP');

  const newUser = await api('POST', '/api/users', {
    username: 'viewer', full_name: 'View Only', password: 'Viewer123!', role: 'support',
  });
  assert.equal(newUser.status, 201);
  assert.equal((await api('DELETE', `/api/users/${newUser.data.user.id}`)).status, 200);

  const audit = await api('GET', '/api/audit?limit=10');
  assert.equal(audit.status, 200);
  assert.ok(audit.data.data.length > 0);

  const backup = await api('GET', '/api/backup');
  assert.equal(backup.status, 200);
  assert.ok(backup.data.tables.subscribers.length > 0);
  assert.equal((await api('POST', '/api/backup/restore', backup.data)).status, 200);
});

test('RADIUS packet encoding and PAP password helpers', () => {
  const requestAuth = crypto.randomBytes(16);
  const secret = 'test-secret';
  const password = 'myP@ssw0rd!42';
  const cipher = encryptUserPassword(password, requestAuth, secret);
  assert.equal(decryptUserPassword(cipher, requestAuth, secret), password);
  const attrs = encodeAttributes([[ATTR.USER_NAME, 'user1'], [ATTR.NAS_PORT, 7], [ATTR.NAS_IP_ADDRESS, '10.0.0.1']]);
  const decoded = decodeAttributes(attrs);
  assert.equal(decoded.get(ATTR.USER_NAME)[0], 'user1');
  assert.equal(decoded.get(ATTR.NAS_PORT)[0], 7);
  assert.equal(decoded.get(ATTR.NAS_IP_ADDRESS)[0], '10.0.0.1');
  assert.equal(RADIUS_CODES.ACCESS_ACCEPT, 2);
});
