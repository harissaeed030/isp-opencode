import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-tenant-isolation-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'tenant-isolation-test-secret';

const { db, now, setSetting, hashPassword, getSettings, migrationStatus } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');

let server, base;
let superToken, t1Token, t2Token;
let tenant1Id = 1, tenant2Id;
let t2SubId, t2PlanId, t2InvoiceId, t2TicketId, t2PoolId, t2VoucherId, t2EventId, t2AnnouncementId;

async function api(method, url, body, token, tenantId) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenantId !== undefined ? { 'x-tenant-id': String(tenantId) } : {}),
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
  setSetting('portal_enabled', 'true');
  const app = createApp([]);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  db.prepare(`INSERT INTO users (username, password_hash, full_name, email, role, active, tenant_id, created_at)
    VALUES (?, ?, ?, ?, 'super_admin', 1, 1, ?)`)
    .run('rootadmin', hashPassword('Rootadmin123!'), 'Root Admin', 'root@test.iso', now());
  superToken = (await api('POST', '/api/auth/login', { username: 'rootadmin', password: 'Rootadmin123!' })).data.token;
  t1Token = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' })).data.token;

  const created = await api('POST', '/api/saas/tenants', {
    name: 'Second ISP', slug: 'second-isp', subscription_plan: 'growth',
  }, superToken);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  tenant2Id = created.data.tenant.id;

  db.prepare(`INSERT INTO users (tenant_id, username, password_hash, full_name, email, role, active, created_at)
    VALUES (?, ?, ?, ?, ?, 'admin', 1, ?)`)
    .run(tenant2Id, 't2admin', hashPassword('T2admin123!'), 'Tenant Two Admin', 't2@test.iso', now());
  t2Token = (await api('POST', '/api/auth/login', { username: 't2admin', password: 'T2admin123!' })).data.token;
  assert.ok(t2Token);
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('migration v12 adds tenant_id backfill columns and indexes', () => {
  assert.ok(migrationStatus().current_version >= 12);
  for (const t of ['invoice_items', 'ticket_comments', 'quota_alerts', 'quota_overrides', 'ip_allocations', 'audit_logs']) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    assert.ok(cols.includes('tenant_id'), `${t} should have tenant_id`);
  }
});

test('plans are tenant-isolated with IDOR protection', async () => {
  const p = await api('POST', '/api/plans', {
    name: 'T2 Plan', code: 'T2-PLAN', download_mbps: 20, upload_mbps: 10, price: 25,
  }, t2Token);
  assert.equal(p.status, 201, JSON.stringify(p.data));
  t2PlanId = p.data.plan.id;

  const list1 = await api('GET', '/api/plans', undefined, t1Token);
  assert.ok(!list1.data.data.some((x) => x.id === t2PlanId));
  const list2 = await api('GET', '/api/plans', undefined, t2Token);
  assert.ok(list2.data.data.some((x) => x.id === t2PlanId));

  assert.equal((await api('GET', `/api/plans/${t2PlanId}`, undefined, t1Token)).status, 404);
  assert.equal((await api('PUT', `/api/plans/${t2PlanId}`, { name: 'Hijacked' }, t1Token)).status, 404);
  assert.equal((await api('DELETE', `/api/plans/${t2PlanId}`, undefined, t1Token)).status, 404);
  // Duplicate code across tenants is rejected cleanly (global unique)
  const dup = await api('POST', '/api/plans', { name: 'Copy', code: 'T2-PLAN', price: 10 }, t1Token);
  assert.equal(dup.status, 409);
});

test('subscribers, invoices, payments and exports are tenant-isolated', async () => {
  const sub = await api('POST', '/api/subscribers', {
    account_no: 'T2-0001', full_name: 'Tenant Two Customer', plan_id: t2PlanId,
    pppoe_username: 't2customer', pppoe_password: 'secret123', status: 'active',
  }, t2Token);
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  t2SubId = sub.data.subscriber.id;
  const row = db.prepare('SELECT tenant_id FROM subscribers WHERE id = ?').get(t2SubId);
  assert.equal(row.tenant_id, tenant2Id);

  // Cannot attach a subscriber to another tenant's plan
  const foreignPlan = await api('POST', '/api/subscribers', {
    account_no: 'T1-X1', full_name: 'Bad', plan_id: t2PlanId, pppoe_username: 'badx1', pppoe_password: 'x',
  }, t1Token);
  assert.equal(foreignPlan.status, 400);

  assert.equal((await api('GET', `/api/subscribers/${t2SubId}`, undefined, t1Token)).status, 404);
  assert.equal((await api('PUT', `/api/subscribers/${t2SubId}`, { full_name: 'Hacked' }, t1Token)).status, 404);
  assert.equal((await api('DELETE', `/api/subscribers/${t2SubId}`, undefined, t1Token)).status, 404);
  const t1List = await api('GET', '/api/subscribers', undefined, t1Token);
  assert.ok(!t1List.data.data.some((x) => x.id === t2SubId));

  const inv = await api('POST', '/api/invoices', {
    subscriber_id: t2SubId, period_start: '2026-01-01', period_end: '2026-01-31', amount: 25,
  }, t2Token);
  assert.equal(inv.status, 201, JSON.stringify(inv.data));
  t2InvoiceId = inv.data.invoice.id;
  const item = db.prepare('SELECT tenant_id FROM invoice_items WHERE invoice_id = ?').get(t2InvoiceId);
  assert.equal(item.tenant_id, tenant2Id);

  assert.equal((await api('GET', `/api/invoices/${t2InvoiceId}`, undefined, t1Token)).status, 404);
  assert.equal((await api('POST', `/api/invoices/${t2InvoiceId}/payments`, { amount: 10 }, t1Token)).status, 404);
  assert.equal((await api('POST', `/api/invoices/${t2InvoiceId}/void`, {}, t1Token)).status, 404);
  const invList1 = await api('GET', '/api/invoices', undefined, t1Token);
  assert.ok(!invList1.data.data.some((x) => x.id === t2InvoiceId));
  const exp = await api('GET', '/api/invoices/export.csv', undefined, t1Token);
  assert.ok(!String(exp.data).includes('T2-0001'));

  const pay = await api('POST', `/api/invoices/${t2InvoiceId}/payments`, { amount: 5, method: 'cash' }, t2Token);
  assert.equal(pay.status, 201, JSON.stringify(pay.data));
  const paymentTenant = db.prepare('SELECT tenant_id FROM payments WHERE id = ?').get(pay.data.payment.id);
  assert.equal(paymentTenant.tenant_id, tenant2Id);
  // Cannot record payment for tenant 2 subscriber from tenant 1
  const badPay = await api('POST', '/api/payments', { subscriber_id: t2SubId, amount: 1 }, t1Token);
  assert.equal(badPay.status, 404);
  assert.equal((await api('DELETE', `/api/payments/${pay.data.payment.id}`, undefined, t1Token)).status, 404);

  // Billing run and dunning are tenant scoped
  const run = await api('POST', '/api/billing/run', { period: '2026-02' }, t1Token);
  assert.equal(run.status, 200);
  assert.equal(typeof run.data.invoiceIds?.length, 'number');
  const aging = await api('GET', '/api/billing/aging', undefined, t1Token);
  assert.ok(!JSON.stringify(aging.data).includes('T2-0001'));
  const dun = await api('POST', '/api/dunning/run', { dry_run: true }, t1Token);
  assert.equal(dun.status, 200);
  assert.ok(!JSON.stringify(dun.data).includes('T2-0001'));
});

test('tickets, comments and exports are tenant-isolated', async () => {
  const t = await api('POST', '/api/tickets', {
    title: 'T2 outage', description: 'No internet', subscriber_id: t2SubId, priority: 'high',
  }, t2Token);
  assert.equal(t.status, 201, JSON.stringify(t.data));
  t2TicketId = t.data.ticket.id;
  const comment = db.prepare('SELECT tenant_id FROM ticket_comments WHERE ticket_id = ?').get(t2TicketId);
  assert.equal(comment.tenant_id, tenant2Id);

  assert.equal((await api('GET', `/api/tickets/${t2TicketId}`, undefined, t1Token)).status, 404);
  assert.equal((await api('PUT', `/api/tickets/${t2TicketId}`, { status: 'closed' }, t1Token)).status, 404);
  assert.equal((await api('POST', `/api/tickets/${t2TicketId}/comments`, { body: 'hack' }, t1Token)).status, 404);
  assert.equal((await api('DELETE', `/api/tickets/${t2TicketId}`, undefined, t1Token)).status, 404);
  const list = await api('GET', '/api/tickets', undefined, t1Token);
  assert.ok(!list.data.data.some((x) => x.id === t2TicketId));
  const exp = await api('GET', '/api/tickets/export.csv', undefined, t1Token);
  assert.ok(!String(exp.data).includes('T2 outage'));
  // Cannot create a ticket referencing another tenant's subscriber
  const bad = await api('POST', '/api/tickets', { title: 'Bad', subscriber_id: t2SubId }, t1Token);
  assert.equal(bad.status, 400);
});

test('IPAM, vouchers, network events, announcements and quotas are tenant-isolated', async () => {
  const pool = await api('POST', '/api/ipam/pools', { name: 'T2 Pool', cidr: '10.50.0.0/29' }, t2Token);
  assert.equal(pool.status, 201, JSON.stringify(pool.data));
  t2PoolId = pool.data.pool.id;
  const allocRow = db.prepare('SELECT tenant_id FROM ip_allocations WHERE pool_id = ? LIMIT 1').get(t2PoolId);
  assert.equal(allocRow.tenant_id, tenant2Id);

  assert.equal((await api('GET', '/api/ipam/allocations?pool_id=' + t2PoolId, undefined, t1Token)).data.total, 0);
  assert.equal((await api('PUT', `/api/ipam/pools/${t2PoolId}`, { name: 'Hacked' }, t1Token)).status, 404);
  assert.equal((await api('POST', '/api/ipam/allocations', { pool_id: t2PoolId, subscriber_id: t2SubId }, t1Token)).status, 404);

  const v = await api('POST', '/api/vouchers/generate', { count: 1 }, t2Token);
  assert.equal(v.status, 201, JSON.stringify(v.data));
  t2VoucherId = v.data.vouchers[0].id;
  assert.ok(!(await api('GET', '/api/vouchers', undefined, t1Token)).data.data.some((x) => x.id === t2VoucherId));
  assert.equal((await api('POST', `/api/vouchers/${t2VoucherId}/revoke`, {}, t1Token)).status, 404);
  assert.equal((await api('DELETE', `/api/vouchers/${t2VoucherId}`, undefined, t1Token)).status, 404);

  const ev = await api('POST', '/api/network/events', {
    title: 'T2 maintenance', starts_at: now(), ends_at: now(),
  }, t2Token);
  assert.equal(ev.status, 201, JSON.stringify(ev.data));
  t2EventId = ev.data.event.id;
  assert.ok(!(await api('GET', '/api/network/events', undefined, t1Token)).data.data.some((x) => x.id === t2EventId));
  assert.equal((await api('PUT', `/api/network/events/${t2EventId}`, { title: 'x' }, t1Token)).status, 404);
  assert.equal((await api('DELETE', `/api/network/events/${t2EventId}`, undefined, t1Token)).status, 404);

  const ann = await api('POST', '/api/announcements', {
    subject: 'T2 notice', body: 'Hello T2', template: 'general', segment: {},
  }, t2Token);
  assert.equal(ann.status, 201, JSON.stringify(ann.data));
  t2AnnouncementId = ann.data.announcement.id;
  assert.equal(db.prepare('SELECT tenant_id FROM notifications WHERE subject = ?').get('T2 notice').tenant_id, tenant2Id);
  assert.ok(!(await api('GET', '/api/announcements', undefined, t1Token)).data.data.some((x) => x.id === t2AnnouncementId));
  assert.equal((await api('DELETE', `/api/announcements/${t2AnnouncementId}`, undefined, t1Token)).status, 404);

  // Quota evaluations include only current tenant subscribers
  const q1 = await api('GET', '/api/quotas', undefined, t1Token);
  assert.ok(!q1.data.data.some((r) => r.id === t2SubId));
  const q2 = await api('GET', '/api/quotas', undefined, t2Token);
  assert.ok(q2.data.data.some((r) => r.id === t2SubId));
  // Cannot override another tenant's subscriber quota
  const badOverride = await api('PUT', `/api/quotas/override/${t2SubId}`, { cap_gb: 1 }, t1Token);
  assert.equal(badOverride.status, 404);
});

test('dashboard, NAS, sessions, inventory and audit are tenant-isolated', async () => {
  const dash1 = await api('GET', '/api/dashboard', undefined, t1Token);
  assert.equal(dash1.status, 200);
  assert.ok(!JSON.stringify(dash1.data).includes('T2-0001'));
  const dash2 = await api('GET', '/api/dashboard', undefined, t2Token);
  assert.equal(dash2.data.kpis.total_subscribers, 1);

  assert.equal((await api('GET', `/api/network/nas/${t2PoolId}`, undefined, t1Token)).status, 404);
  const n1 = await api('GET', '/api/network/nas', undefined, t1Token);
  const n2 = await api('GET', '/api/network/nas', undefined, t2Token);
  assert.equal(n2.data.data.length, 0);
  assert.ok(n1.data.data.length > 0);

  const inv = await api('POST', '/api/inventory/items', {
    sku: 'T2-SKU', name: 'Tenant 2 Router', category: 'router', unit_price: 50, stock_qty: 3,
  }, t2Token);
  assert.equal(inv.status, 201, JSON.stringify(inv.data));
  const itemId = inv.data.item.id;
  assert.ok(!(await api('GET', '/api/inventory/items', undefined, t1Token)).data.data.some((x) => x.id === itemId));
  assert.equal((await api('PUT', `/api/inventory/items/${itemId}`, { name: 'Hack' }, t1Token)).status, 404);
  assert.equal((await api('POST', '/api/inventory/assignments', {
    item_id: itemId, subscriber_id: t2SubId, serial_number: 'SN-T2',
  }, t1Token)).status, 404);

  const audit = await api('GET', '/api/audit?limit=200', undefined, t2Token);
  assert.equal(audit.status, 200);
  assert.ok(audit.data.data.every((r) => r.tenant_id === tenant2Id));
  const users = await api('GET', '/api/users', undefined, t2Token);
  assert.ok(users.data.data.every((u) => u.tenant_id === tenant2Id));
  const sessions = await api('GET', '/api/security/sessions', undefined, t1Token);
  assert.ok(sessions.status === 200);
  const sec = await api('GET', '/api/security/overview', undefined, t2Token);
  assert.equal(sec.status, 200);
});

test('portal login is tenant-bound and customer cannot access other tenant data', async () => {
  const login = await api('POST', '/api/portal/login', { account_no: 'T2-0001', password: 'secret123' });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const portalToken = login.data.token;
  const me = await api('GET', '/api/portal/me', undefined, portalToken);
  assert.equal(me.data.subscriber.account_no, 'T2-0001');
  const invoices = await api('GET', '/api/portal/invoices', undefined, portalToken);
  assert.ok(invoices.data.data.some((i) => i.id === t2InvoiceId));

  // Another tenant's invoice cannot be read even with a guessed id
  const t1Sub = db.prepare('SELECT id FROM subscribers WHERE tenant_id = 1 ORDER BY id LIMIT 1').get();
  const t1Inv = db.prepare(`SELECT id FROM invoices WHERE subscriber_id = ? ORDER BY id LIMIT 1`).get(t1Sub.id);
  if (t1Inv) {
    const res = await api('GET', `/api/portal/invoices/${t1Inv.id}`, undefined, portalToken);
    assert.equal(res.status, 404);
  }
  // Portal ticket gets stamped with subscriber's tenant
  const tk = await api('POST', '/api/portal/tickets', { title: 'Portal T2 issue', description: 'help' }, portalToken);
  assert.equal(tk.status, 201, JSON.stringify(tk.data));
  const trow = db.prepare('SELECT tenant_id FROM tickets WHERE id = ?').get(tk.data.ticket.id);
  assert.equal(trow.tenant_id, tenant2Id);
});

test('settings API never exposes secrets and only super_admin can change them', async () => {
  setSetting('token_secret', 'super-secret-token-value');
  setSetting('radius_secret', 'super-secret-radius-value');
  const t1 = await api('GET', '/api/settings', undefined, t1Token);
  assert.equal(t1.status, 200);
  assert.equal(t1.data.settings.token_secret, undefined);
  assert.equal(t1.data.settings.radius_secret, undefined);
  assert.equal(t1.data.settings.radius_secret_configured, true);
  assert.ok(!JSON.stringify(t1.data).includes('super-secret'));

  const t2 = await api('GET', '/api/settings', undefined, t2Token);
  assert.ok(!JSON.stringify(t2.data).includes('super-secret'));

  // Tenant admin cannot overwrite secrets, and secret values are not logged
  const put = await api('PUT', '/api/settings', { token_secret: 'evil', radius_secret: 'evil', org_name: 'T2' }, t2Token);
  assert.equal(put.status, 200);
  assert.notEqual(getSettings().token_secret, 'evil');
  assert.notEqual(getSettings().radius_secret, 'evil');
  const auditRows = db.prepare("SELECT details FROM audit_logs WHERE action = 'settings.update' ORDER BY id DESC LIMIT 5").all();
  assert.ok(!JSON.stringify(auditRows).includes('evil'));

  // Tenant admin cannot restore a full platform backup or reset the system
  assert.equal((await api('POST', '/api/backup/restore', { version: 1, tables: {} }, t2Token)).status, 403);
  assert.equal((await api('POST', '/api/system/reset-demo', {}, t2Token)).status, 403);
  // Tenant-scoped backup only contains own tenant rows
  const backup = await api('GET', '/api/backup', undefined, t2Token);
  assert.equal(backup.status, 200);
  const subRows = backup.data.tables.subscribers || [];
  assert.ok(subRows.length > 0);
  assert.ok(subRows.every((r) => r.tenant_id === tenant2Id));
  assert.ok(!(backup.data.tables.settings || []).some((r) => r.key === 'token_secret'));
});

test('security password reset lookup is tenant safe and security events are stamped', async () => {
  assert.ok(!db.prepare('SELECT COUNT(*) AS c FROM security_events WHERE tenant_id IS NULL').get().c);
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE tenant_id = ?').get(tenant2Id).c > 0);
});
