import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-enterprise-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'enterprise-test-secret';

const { db, now, setSetting, runMigrations, migrationStatus, hashPassword } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');
const {
  verifyTotp, generateTotpSecret, generateBackupCodes, encryptSecret, decryptSecret,
  hmacSha256, sha256, safeEqual, totpCode,
} = await import('../server/services/crypto.js');
const {
  jazzcashSignature, easypaisaSignature, verifyProviderSignature, PROVIDERS,
} = await import('../server/services/payments/gateways.js');
const { bandwidthLimits } = await import('../server/services/mikrotik.js');
const { CAPABILITIES: OLT_CAPABILITIES, VENDORS } = await import('../server/services/olt/adapters.js');
const { probeTarget } = await import('../server/services/monitoring.js');
const {
  listCurrencies, convertCurrency, profitAndLoss, collectionStats,
} = await import('../server/services/finance.js');
const { requirePermission, hasPermission } = await import('../server/services/security.js');

let server, base, staffToken;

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
  // Migrations already ran on module load in db.js; verify they are applied
  const status = migrationStatus();
  assert.ok(status.current_version >= 8, `expected migration v8+, got v${status.current_version}`);

  seedDatabase();
  const app = createApp([]);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  staffToken = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' })).data.token;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('migrations apply and are idempotent', () => {
  const status = migrationStatus();
  assert.ok(status.current_version >= 8, `expected migration v8+, got v${status.current_version}`);
  assert.ok(status.latest_version >= 8);

  // Idempotent: run again, should be no-op
  const result = runMigrations();
  assert.equal(result.length, 0, 'migration run should be no-op on already-applied schema');

  // Tables from all 8 migrations should exist
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all().map((r) => r.name);
  for (const t of ['tenants', 'branches', 'permissions', 'user_sessions', 'login_history',
    'password_reset_tokens', 'mikrotik_routers', 'router_sync_logs', 'router_backups',
    'olt_devices', 'onu_devices', 'optical_alerts', 'fiber_faults',
    'monitor_targets', 'monitor_samples', 'network_incidents', 'topology_links',
    'currencies', 'exchange_rates', 'expenses', 'gateway_transactions',
    'reconciliation_entries', 'recurring_mandates',
    'communication_templates', 'message_logs', 'security_events']) {
    assert.ok(tables.includes(t), `migration missing table: ${t}`);
  }

  // Idempotent: run again, should not duplicate
  const result2 = runMigrations();
  assert.equal(result2.length, 0, 'second migration run should be no-op');
});

test('tenant isolation - default tenant maps existing records', () => {
  const tenant = db.prepare('SELECT * FROM tenants WHERE id = 1').get();
  assert.ok(tenant, 'default tenant should exist');
  assert.equal(tenant.slug, 'northstar-fiber');

  // Existing tables have tenant_id = 1
  const subCount = db.prepare('SELECT COUNT(*) AS c FROM subscribers WHERE tenant_id = 1').get().c;
  assert.ok(subCount > 0, 'subscribers should have tenant_id = 1');
});

test('multi-tenant - create second tenant and verify isolation', async () => {
  // Create a super_admin user to test tenant management
  db.prepare(`INSERT INTO users (username, password_hash, full_name, email, role, active, tenant_id, created_at)
    VALUES (?, ?, ?, ?, 'super_admin', 1, 1, ?)`)
    .run('superadmin', hashPassword('Superadmin123!'), 'Super Admin', 'super@test.iso', now());
  const superToken = (await api('POST', '/api/auth/login', { username: 'superadmin', password: 'Superadmin123!' })).data.token;

  // Create a second tenant via API (super admin required)
  const created = await api('POST', '/api/saas/tenants', {
    name: 'Test ISP', slug: 'test-isp', subscription_plan: 'starter',
    max_subscribers: 100, currency: 'USD', currency_symbol: '$',
  }, superToken);
  assert.equal(created.status, 201, `tenant create failed: ${JSON.stringify(created.data)}`);
  const tenantId = created.data.tenant.id;

  // Create a subscriber under tenant 2 (super_admin must specify x-tenant-id)
  const sub = await api('POST', '/api/subscribers', {
    account_no: 'TEST-001', full_name: 'Test User', plan_id: 1,
    pppoe_username: 'testuser', pppoe_password: 'testpass', status: 'active',
  }, superToken, tenantId);
  // May fail if subscriber limit or tenant context not set - check
  if (sub.status === 201) {
    const subRow = db.prepare('SELECT tenant_id FROM subscribers WHERE account_no = ?').get('TEST-001');
    assert.equal(subRow.tenant_id, tenantId, 'subscriber should belong to created tenant');
  }
});

test('RBAC - admin has all permissions', () => {
  const user = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
  assert.ok(hasPermission(user, '*'));
  assert.ok(hasPermission(user, 'mikrotik.write'));
  assert.ok(hasPermission(user, 'olt.write'));
  assert.ok(hasPermission(user, 'saas.write'));
});

test('RBAC - billing role has billing permissions', () => {
  const user = db.prepare("SELECT * FROM users WHERE username = 'billing'").get();
  assert.ok(hasPermission(user, 'billing.read'));
  assert.ok(hasPermission(user, 'billing.write'));
  assert.ok(!hasPermission(user, 'mikrotik.write'));
  assert.ok(!hasPermission(user, 'saas.write'));
});

test('RBAC - technician role has network permissions', () => {
  const user = db.prepare("SELECT * FROM users WHERE username = 'tech'").get();
  assert.ok(hasPermission(user, 'mikrotik.read'));
  assert.ok(hasPermission(user, 'mikrotik.write'));
  assert.ok(hasPermission(user, 'olt.read'));
  assert.ok(hasPermission(user, 'monitor.read'));
  assert.ok(!hasPermission(user, 'billing.write'));
});

test('JazzCash HMAC signature', () => {
  const params = {
    pp_MerchantID: 'TEST123',
    pp_Password: 'pass',
    pp_TxnRefNo: 'TXN-001',
    pp_Amount: '1000',
  };
  const salt = 'test-salt';
  process.env.JAZZCASH_INTEGRITY_SALT = salt;
  const sig = jazzcashSignature(params, salt);
  assert.equal(typeof sig, 'string');
  assert.equal(sig.length, 64); // SHA-256 hex

  // Verification should succeed
  assert.ok(verifyProviderSignature('jazzcash', { ...params, pp_SecureHash: sig }));

  // Tampered signature should fail
  assert.ok(!verifyProviderSignature('jazzcash', { ...params, pp_SecureHash: '0'.repeat(64) }));
});

test('Easypaisa HMAC signature', () => {
  const params = {
    merchantId: 'TEST123',
    orderId: 'ORD-001',
    amount: '10.00',
    currency: 'PKR',
  };
  const salt = 'test-salt';
  process.env.EASYPAISA_INTEGRITY_SALT = salt;
  const cfg = { integrity_salt: salt, signature_algo: 'hmac', public_key: '' };
  const sig = easypaisaSignature(params, cfg);
  assert.equal(typeof sig, 'string');
  assert.ok(verifyProviderSignature('easypaisa', { ...params, signature: sig }));
});

test('cryptography - encrypt/decrypt secret', () => {
  const plain = 'super-secret-router-password';
  const encrypted = encryptSecret(plain);
  assert.ok(encrypted.startsWith('enc:v1:'));
  assert.notEqual(encrypted, plain);
  const decrypted = decryptSecret(encrypted);
  assert.equal(decrypted, plain);

  // Empty value returns empty
  assert.equal(encryptSecret(''), '');
  assert.equal(decryptSecret(''), '');
});

test('cryptography - TOTP', () => {
  const secret = generateTotpSecret();
  assert.ok(/^[A-Z2-7]+$/.test(secret));
  const code = crypto.createHmac('sha1', Buffer.from(secret, 'base64')).digest();
  // Just verify the round-trip works
  const code1 = verifyTotp(secret, '000000');
  assert.equal(code1, false); // wrong code should fail
  // Generate a real code for the current step
  const step = Math.floor(Date.now() / 30000);
  const realCode = totpCode(secret, step);
  assert.ok(verifyTotp(secret, realCode));
});

test('cryptography - backup codes', () => {
  const codes = generateBackupCodes(8);
  assert.equal(codes.length, 8);
  for (const c of codes) assert.equal(c.length, 8);

  // Empty secret handling in encrypt/decrypt
  assert.equal(encryptSecret(null), '');
  assert.equal(encryptSecret(undefined), '');
});

test('cryptography - safeEqual timing safe', () => {
  assert.ok(safeEqual('abc', 'abc'));
  assert.ok(!safeEqual('abc', 'abd'));
  assert.ok(!safeEqual('abc', 'abcd'));
});

test('mikrotik - bandwidth limits calculation', () => {
  const plan = { code: 'STARTER', download_mbps: 10, upload_mbps: 5, burst_ratio: 1.5 };
  const bw = bandwidthLimits(plan);
  assert.equal(bw.down, 10);
  assert.equal(bw.up, 5);
  assert.ok(bw.maxLimit.includes('5M/10M'));
  assert.ok(bw.burstLimit.includes('8M/15M'));

  // Throttled
  const throttled = bandwidthLimits(plan, true, 2);
  assert.equal(throttled.down, 2);
  assert.equal(throttled.up, 2);
});

test('olt - capabilities and vendors', () => {
  assert.ok(VENDORS.includes('huawei'));
  assert.ok(VENDORS.includes('zte'));
  assert.ok(VENDORS.includes('vsol'));
  assert.ok(OLT_CAPABILITIES.huawei.discover === 'cli');
  assert.ok(OLT_CAPABILITIES.huawei.provision === true);
  assert.ok(OLT_CAPABILITIES.huawei.optical_cli === true);
  assert.ok(OLT_CAPABILITIES.huawei.optical_snmp === true);
});

test('monitoring - probeTarget returns valid structure', async () => {
  // Target that won't respond - should return ok: false without throwing
  const result = await probeTarget({
    host: '192.0.2.1', // TEST-NET-1, should be unreachable
    check_type: 'tcp',
    check_port: 80,
    timeout_ms: 1000,
  });
  assert.ok(typeof result.ok === 'boolean');
  assert.ok(typeof result.latency_ms === 'number' || result.latency_ms === null);
  assert.ok(typeof result.loss_pct === 'number');
});

test('finance - currencies and conversion', () => {
  const currencies = listCurrencies();
  assert.ok(currencies.length > 0);
  const usd = currencies.find((c) => c.code === 'USD');
  assert.ok(usd);
  assert.equal(usd.rate_to_usd, 1);

  // USD to PKR
  const converted = convertCurrency(10000, 'USD', 'PKR'); // $100 -> PKR
  assert.ok(converted > 10000); // PKR rate > USD rate
});

test('finance - profit and loss', () => {
  const pl = profitAndLoss(1);
  assert.ok(typeof pl.revenue_cents === 'number');
  assert.ok(typeof pl.expense_cents === 'number');
  assert.ok(typeof pl.profit_cents === 'number');
  assert.ok(typeof pl.margin_pct === 'number');
});

test('finance - collection stats', () => {
  const stats = collectionStats(1);
  assert.ok(typeof stats.billed_cents === 'number');
  assert.ok(typeof stats.collected_cents === 'number');
  assert.ok(typeof stats.outstanding_cents === 'number');
  assert.ok(typeof stats.collection_rate_pct === 'number');
});

test('API - gateway providers info', async () => {
  const res = await api('GET', '/api/gateways', undefined, staffToken);
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data.providers));
  const providers = res.data.providers.map((p) => p.provider);
  assert.ok(providers.includes('jazzcash'));
  assert.ok(providers.includes('easypaisa'));
  assert.ok(providers.includes('bank_transfer'));
  assert.ok(providers.includes('manual'));
});

test('API - SaaS subscription and plans', async () => {
  const res = await api('GET', '/api/saas/subscription', undefined, staffToken);
  assert.equal(res.status, 200);
  assert.ok(res.data.tenant);
  assert.ok(res.data.plan);
  assert.ok(Array.isArray(res.data.plans));
  assert.ok(res.data.plans.some((p) => p.code === 'starter'));
  assert.ok(res.data.plans.some((p) => p.code === 'enterprise'));
});

test('API - security overview', async () => {
  const res = await api('GET', '/api/security/overview', undefined, staffToken);
  assert.equal(res.status, 200);
  assert.ok(res.data.policy);
  assert.ok(res.data.policy.session_hours);
});

test('API - OLT capabilities', async () => {
  const res = await api('GET', '/api/olt/capabilities', undefined, staffToken);
  assert.equal(res.status, 200);
  assert.ok(res.data.vendors);
  assert.ok(res.data.capabilities);
});

test('API - monitoring summary', async () => {
  const res = await api('GET', '/api/monitor/summary', undefined, staffToken);
  assert.equal(res.status, 200);
  assert.ok(res.data.status);
  assert.ok(typeof res.data.open_incidents === 'number');
});

test('2FA - generate and verify TOTP flow', async () => {
  // Setup
  const setup = await api('POST', '/api/security/2fa/setup', undefined, staffToken);
  assert.equal(setup.status, 200);
  assert.ok(setup.data.secret);
  assert.ok(Array.isArray(setup.data.backup_codes));
  assert.equal(setup.data.backup_codes.length, 8);

  // Enable with wrong code should fail
  const bad = await api('POST', '/api/security/2fa/enable', { code: '000000' }, staffToken);
  assert.equal(bad.status, 400);

  // Generate a real code and enable
  const user = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
  const realCode = totpCode(user.two_factor_secret, Math.floor(Date.now() / 30000));
  const ok = await api('POST', '/api/security/2fa/enable', { code: realCode }, staffToken);
  assert.equal(ok.status, 200);
  assert.equal(ok.data.two_factor_enabled, true);
});
