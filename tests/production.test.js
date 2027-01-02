import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-production-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'production-test-secret';
process.env.ISP_LOG_SILENT = '1';

const { db } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');
const { redact } = await import('../server/lib/logger.js');

let server, base;

before(async () => {
  seedDatabase();
  const app = createApp([]);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('liveness and readiness health endpoints report dependency checks', async () => {
  const live = await fetch(`${base}/api/health/live`);
  assert.equal(live.status, 200);
  const liveBody = await live.json();
  assert.equal(liveBody.ok, true);
  assert.equal(liveBody.status, 'live');

  const ready = await fetch(`${base}/api/health/ready`);
  assert.equal(ready.status, 200);
  const body = await ready.json();
  assert.equal(body.ok, true);
  assert.equal(body.checks.database, 'ok');
  assert.equal(body.checks.migrations, 'ok');
  assert.equal(body.checks.storage, 'ok');
  assert.ok(body.version);
});

test('request ids are echoed/generated and errors return JSON with request id', async () => {
  const res = await fetch(`${base}/api/health/live`, { headers: { 'x-request-id': 'req-smoke-123' } });
  assert.equal(res.headers.get('x-request-id'), 'req-smoke-123');

  const generated = await fetch(`${base}/api/health/live`);
  assert.ok(generated.headers.get('x-request-id'));

  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  });
  const { token } = await login.json();
  const authed = await fetch(`${base}/api/dashboard`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(authed.status, 200);
  assert.ok(authed.headers.get('x-request-id'));

  const missing = await fetch(`${base}/api/does-not-exist`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(missing.status, 404);
  const missingBody = await missing.json();
  assert.equal(missingBody.error, 'API endpoint not found');
});

test('logger redacts secrets recursively', () => {
  const out = redact({
    username: 'alice',
    password: 'p@ss',
    nested: { token_secret: 'abc', radius_secret: 'xyz', api_key: 'k', Authorization: 'Bearer t', ok: 1 },
    list: [{ password: 'x', name: 'y' }],
  });
  assert.equal(out.username, 'alice');
  assert.equal(out.password, '[redacted]');
  assert.equal(out.nested.token_secret, '[redacted]');
  assert.equal(out.nested.radius_secret, '[redacted]');
  assert.equal(out.nested.api_key, '[redacted]');
  assert.equal(out.nested.Authorization, '[redacted]');
  assert.equal(out.nested.ok, 1);
  assert.equal(out.list[0].password, '[redacted]');
  assert.equal(out.list[0].name, 'y');
});
