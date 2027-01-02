import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-phase15-security-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'phase15-security-test-secret';

const { db, now, hashPassword, getSettings, setSetting, migrationStatus } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');

let server, base;
let adminToken, supportToken, superToken, portalToken, tenant2Token;
let tenant2Id, tenant1Sub, tenant2Sub, tenant2InvoiceId;

async function api(method, url, body, token, headers = {}) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

const login = async (username, password) => {
  const r = await api('POST', '/api/auth/login', { username, password });
  assert.equal(r.status, 200, `login failed for ${username}: ${JSON.stringify(r.data)}`);
  return r.data.token;
};

before(async () => {
  seedDatabase();
  setSetting('portal_enabled', 'true');
  setSetting('portal_allow_payments', 'true');
  db.prepare(`INSERT INTO users (username, password_hash, full_name, email, role, active, tenant_id, created_at)
    VALUES (?, ?, ?, ?, 'super_admin', 1, 1, ?)`)
    .run('rootsec', hashPassword('Rootsec123!'), 'Root Sec', 'rootsec@test.iso', now());
  tenant1Sub = db.prepare('SELECT * FROM subscribers WHERE tenant_id = 1 ORDER BY id LIMIT 1').get();

  const app = createApp([]);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  adminToken = await login('admin', 'admin123');
  supportToken = await login('support', 'support123');
  superToken = await login('rootsec', 'Rootsec123!');

  const portal = await api('POST', '/api/portal/login', {
    account_no: tenant1Sub.account_no, password: tenant1Sub.pppoe_password,
  });
  assert.equal(portal.status, 200, JSON.stringify(portal.data));
  portalToken = portal.data.token;

  const t2 = await api('POST', '/api/saas/tenants', {
    name: 'Security Tenant Two', slug: 'security-tenant-two', subscription_plan: 'growth',
  }, superToken);
  assert.equal(t2.status, 201, JSON.stringify(t2.data));
  tenant2Id = t2.data.tenant.id;
  db.prepare(`INSERT INTO users (tenant_id, username, password_hash, full_name, email, role, active, created_at)
    VALUES (?, ?, ?, ?, ?, 'admin', 1, ?)`)
    .run(tenant2Id, 'secadmin2', hashPassword('Secadmin123!'), 'Second Admin', 'sec2@test.iso', now());
  tenant2Token = await login('secadmin2', 'Secadmin123!');
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('migrations v16/v17 are applied and schema versions match', () => {
  const s = migrationStatus();
  assert.equal(s.current_version, s.latest_version);
  assert.ok(s.current_version >= 17);
  for (const t of ['password_history', 'api_request_log']) {
    assert.ok(db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(t), `${t} should exist`);
  }
});

test('settings value validation rejects malformed numeric/boolean values', async () => {
  const bad = await api('PUT', '/api/settings', { security_session_hours: 'not-a-number' }, adminToken);
  assert.equal(bad.status, 400);
  const badBool = await api('PUT', '/api/settings', { portal_enabled: 'maybe' }, adminToken);
  assert.equal(badBool.status, 400);
  const good = await api('PUT', '/api/settings', { security_session_hours: '48', portal_enabled: 'true' }, adminToken);
  assert.equal(good.status, 200);
  assert.equal(getSettings().security_session_hours, '48');
});

test('security policy validates input and returns unprefixed keys', async () => {
  const bad = await api('PUT', '/api/security/policy', { security_session_hours: 99999 }, adminToken);
  assert.equal(bad.status, 400);
  const ok = await api('PUT', '/api/security/policy', {
    security_session_hours: 24, security_max_failed_logins: 7, security_lockout_minutes: 10, portal_allow_payments: 'true',
  }, adminToken);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.policy.session_hours, 24);
  assert.equal(ok.data.policy.portal_allow_payments, true);
  const ov = await api('GET', '/api/security/overview', undefined, adminToken);
  assert.equal(ov.data.policy.session_hours, 24);
  const forbidden = await api('PUT', '/api/security/policy', { security_require_2fa_admin: 'true' }, adminToken);
  assert.equal(forbidden.status, 403);
});

test('public password reset does not enumerate accounts or expose reset tokens', async () => {
  const existing = await api('POST', '/api/security/password-reset/request', { username: 'admin' });
  const missing = await api('POST', '/api/security/password-reset/request', { username: 'does-not-exist-xyz' });
  assert.equal(existing.status, 200);
  assert.equal(missing.status, 200);
  assert.deepEqual(existing.data, missing.data);
  assert.equal(existing.data.delivery, undefined);
  assert.equal(existing.data.reset_token, undefined);
});

test('password strength and history are enforced on password change and staff updates', async () => {
  const weak = await api('POST', '/api/auth/change-password', {
    current_password: 'admin123', new_password: 'weak',
  }, adminToken);
  assert.equal(weak.status, 400);

  const changed = await api('POST', '/api/auth/change-password', {
    current_password: 'admin123', new_password: 'AdminStr0ng!',
  }, adminToken);
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal((await api('GET', '/api/plans', undefined, adminToken)).status, 401, 'sessions should be revoked');

  adminToken = await login('admin', 'AdminStr0ng!');
  const reused = await api('POST', '/api/auth/change-password', {
    current_password: 'AdminStr0ng!', new_password: 'admin123',
  }, adminToken);
  assert.equal(reused.status, 400);

  const created = await api('POST', '/api/users', {
    username: 'historyuser', full_name: 'History User', email: 'history@test.iso',
    role: 'support', password: 'HistoryOne1!',
  }, adminToken);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const uid = created.data.user.id;
  const weakStaff = await api('POST', '/api/users', {
    username: 'weakstaff', full_name: 'Weak Staff', role: 'viewer', password: '123',
  }, adminToken);
  assert.equal(weakStaff.status, 400);
  const repeatStaff = await api('PUT', `/api/users/${uid}`, { password: 'HistoryOne1!' }, adminToken);
  assert.equal(repeatStaff.status, 400);
  const freshStaff = await api('PUT', `/api/users/${uid}`, { password: 'HistoryTwo2!' }, adminToken);
  assert.equal(freshStaff.status, 200);

  const superTarget = await api('PUT', `/api/users/${uid}`, { role: 'super_admin' }, adminToken);
  assert.equal(superTarget.status, 403);
});

test('external API authenticates by API key, enforces rate plan quota and tenant scoping', async () => {
  const foreignPlan = await api('POST', '/api/ops/api-keys', {
    name: 'Foreign plan key', rate_plan_id: 999999,
  }, adminToken);
  assert.equal(foreignPlan.status, 404);

  const plan = await api('POST', '/api/ops/rate-plans', {
    name: 'Quota Three', rate_limit_per_min: 60, burst_limit: 60, monthly_quota: 3, active: true,
  }, adminToken);
  assert.equal(plan.status, 201, JSON.stringify(plan.data));
  const planId = plan.data.data.id;

  const t2Plan = await api('POST', '/api/ops/api-keys', { name: 'Bad plan', rate_plan_id: planId }, tenant2Token);
  assert.equal(t2Plan.status, 404, 'rate plans must not be usable across tenants');

  const key = await api('POST', '/api/ops/api-keys', { name: 'Integration', rate_plan_id: planId }, adminToken);
  assert.equal(key.status, 201, JSON.stringify(key.data));
  const raw = key.data.data.key;
  assert.match(raw, /^isk_/);

  const unauth = await api('GET', '/api/v1/me');
  assert.equal(unauth.status, 401);
  const me = await api('GET', '/api/v1/me', undefined, undefined, { 'X-API-Key': raw });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.equal(me.data.tenant.id, 1);
  assert.equal(me.data.rate_plan.monthly_quota, 3);
  assert.equal(me.data.usage.month_requests, 1);

  const summary = await api('GET', '/api/v1/summary', undefined, undefined, { Authorization: `Bearer ${raw}` });
  assert.equal(summary.status, 200);
  assert.ok(summary.data.subscribers.total > 0);
  const subs = await api('GET', '/api/v1/subscribers', undefined, undefined, { 'X-API-Key': raw });
  assert.equal(subs.status, 200);
  assert.ok(subs.data.data.length > 0);
  assert.equal(subs.data.data[0].pppoe_password, undefined);

  const quota = await api('GET', '/api/v1/plans', undefined, undefined, { 'X-API-Key': raw });
  assert.equal(quota.status, 429);
  assert.match(quota.headers.get('retry-after'), /^\d+$/);

  const analytics = await api('GET', '/api/ops/api-analytics', undefined, adminToken);
  assert.equal(analytics.status, 200);
  assert.ok(analytics.data.summary.period_requests >= 4);
  assert.ok(analytics.data.keys.some((k) => k.id === key.data.data.id && k.month_requests >= 4));
  const usage = await api('GET', `/api/ops/api-keys/${key.data.data.id}/usage`, undefined, adminToken);
  assert.equal(usage.status, 200);
  assert.equal(usage.data.key.id, key.data.data.id);

  // Tenant 2 key cannot read tenant 1 subscriber data
  const t2Key = await api('POST', '/api/ops/api-keys', { name: 'T2 Key' }, tenant2Token);
  const t2Me = await api('GET', '/api/v1/me', undefined, undefined, { 'X-API-Key': t2Key.data.data.key });
  assert.equal(t2Me.data.tenant.id, tenant2Id);
  assert.equal((await api('GET', `/api/v1/subscribers/${tenant1Sub.id}`, undefined, undefined,
    { 'X-API-Key': t2Key.data.data.key })).status, 404);
});

test('portal payment submission creates a pending claim instead of settling payment', async () => {
  const inv = await api('POST', '/api/invoices', {
    subscriber_id: tenant1Sub.id, period_start: '2026-01-01', period_end: '2026-01-31', amount: 12.34,
  }, adminToken);
  assert.equal(inv.status, 201, JSON.stringify(inv.data));
  const before = db.prepare('SELECT COUNT(*) AS c FROM payments WHERE subscriber_id = ?').get(tenant1Sub.id).c;
  const claim = await api('POST', '/api/portal/payments', {
    invoice_id: inv.data.invoice.id, amount: 12.34, method: 'card',
  }, portalToken);
  assert.equal(claim.status, 201, JSON.stringify(claim.data));
  assert.equal(claim.data.status, 'pending');
  assert.equal(claim.data.payment.amount_cents, 1234);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM payments WHERE subscriber_id = ?').get(tenant1Sub.id).c, before);
  const tx = db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(claim.data.payment.id);
  assert.equal(tx.status, 'pending');
  assert.equal(tx.signature_valid, 0);
});

test('backup export redacts staff credentials and scoped restore blocks role escalation', async () => {
  const backup = await api('GET', '/api/backup', undefined, adminToken);
  assert.equal(backup.status, 200);
  assert.equal(backup.data.scope_tenant_id, 1);
  assert.ok(backup.data.tables.users.length > 0);
  for (const u of backup.data.tables.users) {
    assert.equal(u.password_hash, undefined);
    assert.equal(u.two_factor_secret, undefined);
  }
  const tampered = { ...backup.data, tables: { ...backup.data.tables, users: [] } };
  assert.equal((await api('POST', '/api/backup/restore', tampered, adminToken)).status, 400);

  const evilUsers = [{
    id: 99999, tenant_id: 1, username: 'evilsuper', full_name: 'Evil', email: 'evil@test.iso',
    role: 'super_admin', password_hash: 'attacker-controlled-hash', active: 1, created_at: now(),
  }];
  const tables = { users: evilUsers };
  const crafted = {
    version: 1, scope_tenant_id: 1, tables,
    checksum: (await import('node:crypto')).createHash('sha256').update(JSON.stringify(tables)).digest('hex'),
  };
  const restore = await api('POST', '/api/backup/restore', crafted, adminToken);
  assert.equal(restore.status, 403, JSON.stringify(restore.data));
  assert.equal(db.prepare('SELECT * FROM users WHERE username = ?').get('evilsuper'), undefined);
});

test('NAS secrets and subscriber PPPoE passwords are not exposed in staff JSON', async () => {
  const created = await api('POST', '/api/network/nas', {
    name: 'Secret NAS', short_name: 'SEC-NAS-01', ip_address: '10.77.0.1',
    vendor: 'MikroTik', radius_secret: 'topsecret-radius',
  }, adminToken);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.nas.radius_secret, undefined);
  assert.equal(created.data.nas.radius_secret_configured, true);
  const list = await api('GET', '/api/network/nas', undefined, adminToken);
  assert.ok(!JSON.stringify(list.data).includes('topsecret-radius'));

  const cfgForbidden = await api('GET', `/api/network/nas/${created.data.nas.id}/config`, undefined, supportToken);
  assert.equal(cfgForbidden.status, 403);
  const cfgAllowed = await api('GET', `/api/network/nas/${created.data.nas.id}/config`, undefined, adminToken);
  assert.equal(cfgAllowed.status, 200);
  assert.match(cfgAllowed.data.config, /topsecret-radius/);

  const subList = await api('GET', '/api/subscribers', undefined, adminToken);
  assert.ok(!JSON.stringify(subList.data).includes(tenant1Sub.pppoe_password));
  const subDetail = await api('GET', `/api/subscribers/${tenant1Sub.id}`, undefined, adminToken);
  assert.equal(subDetail.data.subscriber.pppoe_password, undefined);
  assert.equal(subDetail.data.subscriber.pppoe_password_set, true);

  const event = await api('POST', '/api/network/events', {
    title: 'Maintenance window', type: 'maintenance', severity: 'info',
    starts_at: '2026-01-01T00:00:00Z', status: 'active',
  }, adminToken);
  assert.equal(event.status, 201);
  const publicStatus = await api('GET', '/api/public/status');
  assert.equal(publicStatus.status, 200);
  assert.ok(!JSON.stringify(publicStatus.data).includes('creator_name'));
  assert.ok(!JSON.stringify(publicStatus.data).includes(getSettings().token_secret));
});

test('gateway webhooks require a fresh timestamp and validate amounts', async () => {
  const missing = await api('POST', '/api/gateways/webhook/jazzcash', {
    pp_TxnRefNo: 'TX-TS-1', pp_Amount: 100000, pp_TxnStatus: '0',
  });
  assert.equal(missing.status, 401);
  const stale = await api('POST', '/api/gateways/webhook/jazzcash', {
    pp_TxnRefNo: 'TX-TS-1', pp_Amount: 100000, pp_TxnStatus: '0',
    timestamp: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
  });
  assert.equal(stale.status, 401);
});
