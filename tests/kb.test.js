import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-kb-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'kb-test-secret';
process.env.ISP_LOG_SILENT = '1';

const { db, now, hashPassword, setSetting } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');

let server, base, adminToken, billingToken, techToken, t2Token, t2Id;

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
  setSetting('portal_enabled', 'true');
  const app = createApp([]);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = (await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' })).data.token;
  billingToken = (await api('POST', '/api/auth/login', { username: 'billing', password: 'billing123' })).data.token;
  techToken = (await api('POST', '/api/auth/login', { username: 'tech', password: 'tech123' })).data.token;

  // Second tenant + admin + subscriber for isolation and portal tests
  db.prepare(`INSERT INTO tenants (name, slug, created_at, updated_at) VALUES ('KB Tenant Two', 'kb-tenant-two', ?, ?)`)
    .run(now(), now());
  t2Id = db.prepare("SELECT id FROM tenants WHERE slug = 'kb-tenant-two'").get().id;
  db.prepare(`INSERT INTO users (tenant_id, username, password_hash, full_name, email, role, active, created_at)
    VALUES (?, 'kbadmin2', ?, 'KB Admin Two', 'kb2@test.iso', 'admin', 1, ?)`)
    .run(t2Id, hashPassword('Kbadmin123!'), now());
  t2Token = (await api('POST', '/api/auth/login', { username: 'kbadmin2', password: 'Kbadmin123!' })).data.token;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('seeded knowledge base is available with categories and search', async () => {
  const cats = await api('GET', '/api/kb/categories', undefined, adminToken);
  assert.equal(cats.status, 200);
  assert.equal(cats.data.data.length, 3);
  const arts = await api('GET', '/api/kb/articles?status=published', undefined, adminToken);
  assert.equal(arts.status, 200);
  assert.equal(arts.data.total, 3);
  assert.ok(arts.data.data.every((a) => a.tenant_id === 1 && a.category_name));

  const search = await api('GET', '/api/kb/search?q=internet%20down', undefined, adminToken);
  assert.equal(search.status, 200);
  assert.ok(search.data.data.some((a) => a.slug === 'internet-down-first-checks'));

  const one = await api('GET', `/api/kb/articles/${arts.data.data[0].id}`, undefined, adminToken);
  assert.equal(one.status, 200);
  assert.ok(one.data.article.body.length > 20);
});

test('article and category CRUD with validation and RBAC', async () => {
  const forbidden = await api('POST', '/api/kb/articles', { title: 'Nope', body: 'x' }, techToken);
  assert.equal(forbidden.status, 403);
  const readOk = await api('GET', '/api/kb/articles', undefined, techToken);
  assert.equal(readOk.status, 200);

  const cat = await api('POST', '/api/kb/categories', { name: 'Installation', description: 'New installs' }, billingToken);
  assert.equal(cat.status, 201, JSON.stringify(cat.data));
  const catId = cat.data.category.id;
  const dupCat = await api('POST', '/api/kb/categories', { name: 'Installation' }, billingToken);
  assert.equal(dupCat.status, 409);
  const updCat = await api('PUT', `/api/kb/categories/${catId}`, { name: 'Installation Guides' }, billingToken);
  assert.equal(updCat.status, 200);
  assert.equal(updCat.data.category.name, 'Installation Guides');

  const art = await api('POST', '/api/kb/articles', {
    title: 'New Fiber Installation Checklist', category_id: catId,
    summary: 'Steps for a clean installation', body: 'Confirm fiber signal, mount ONT, configure PPPoE, test speed.',
    tags: ['fiber', 'install'], status: 'published',
  }, billingToken);
  assert.equal(art.status, 201, JSON.stringify(art.data));
  const artId = art.data.article.id;
  assert.equal(art.data.article.slug, 'new-fiber-installation-checklist');
  const dupSlug = await api('POST', '/api/kb/articles', {
    title: 'Other', body: 'x', slug: 'new-fiber-installation-checklist',
  }, billingToken);
  assert.equal(dupSlug.status, 409);

  const upd = await api('PUT', `/api/kb/articles/${artId}`, { summary: 'Updated summary', status: 'draft' }, billingToken);
  assert.equal(upd.status, 200);
  assert.equal(upd.data.article.summary, 'Updated summary');
  assert.equal(upd.data.article.status, 'draft');

  // Draft is hidden from public search
  const searchDraft = await api('GET', '/api/kb/search?q=Installation%20Checklist', undefined, adminToken);
  assert.ok(!searchDraft.data.data.some((a) => a.id === artId));
  // Publishing restores visibility
  await api('PUT', `/api/kb/articles/${artId}`, { status: 'published' }, billingToken);
  const searchLive = await api('GET', '/api/kb/search?q=Installation%20Checklist', undefined, adminToken);
  assert.ok(searchLive.data.data.some((a) => a.id === artId));

  const fb = await api('POST', `/api/kb/articles/${artId}/feedback`, { helpful: true }, billingToken);
  assert.equal(fb.status, 200);
  assert.equal(fb.data.helpful_count, 1);
  const fb2 = await api('POST', `/api/kb/articles/${artId}/feedback`, { helpful: false }, billingToken);
  assert.equal(fb2.data.not_helpful_count, 1);

  const delCat = await api('DELETE', `/api/kb/categories/${catId}`, undefined, billingToken);
  assert.equal(delCat.status, 200);
  const afterCat = await api('GET', `/api/kb/articles/${artId}`, undefined, adminToken);
  assert.equal(afterCat.data.article.category_id, null);

  const del = await api('DELETE', `/api/kb/articles/${artId}`, undefined, billingToken);
  assert.equal(del.status, 200);
  assert.equal((await api('GET', `/api/kb/articles/${artId}`, undefined, adminToken)).status, 404);
});

test('knowledge base is tenant-isolated for staff and portal users', async () => {
  // Tenant 2 sees no tenant 1 articles/categories
  const t2Cats = await api('GET', '/api/kb/categories', undefined, t2Token);
  assert.equal(t2Cats.data.data.length, 0);
  const t2Arts = await api('GET', '/api/kb/articles', undefined, t2Token);
  assert.equal(t2Arts.data.total, 0);
  const t1Art = db.prepare('SELECT id FROM kb_articles WHERE tenant_id = 1 LIMIT 1').get();
  assert.equal((await api('GET', `/api/kb/articles/${t1Art.id}`, undefined, t2Token)).status, 404);
  assert.equal((await api('PUT', `/api/kb/articles/${t1Art.id}`, { title: 'Hijacked' }, t2Token)).status, 404);
  assert.equal((await api('DELETE', `/api/kb/articles/${t1Art.id}`, undefined, t2Token)).status, 404);
  assert.equal((await api('POST', `/api/kb/articles/${t1Art.id}/feedback`, { helpful: true }, t2Token)).status, 404);

  // Tenant 2 creates its own article
  const t2Art = await api('POST', '/api/kb/articles', { title: 'Tenant Two Guide', body: 'Only for tenant two customers' }, t2Token);
  assert.equal(t2Art.status, 201, JSON.stringify(t2Art.data));
  assert.equal(t2Art.data.article.tenant_id, t2Id);
  const t1Search = await api('GET', '/api/kb/search?q=Tenant%20Two', undefined, adminToken);
  assert.equal(t1Search.data.data.length, 0);

  // Create a subscriber in tenant 2 and log into portal
  const sub = await api('POST', '/api/subscribers', {
    account_no: 'KB-T2-1', full_name: 'KB Customer Two', pppoe_username: 'kbcust2', pppoe_password: 'pass1234',
  }, t2Token);
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  const login = await api('POST', '/api/portal/login', { account_no: 'KB-T2-1', password: 'pass1234' });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const ptoken = login.data.token;

  const portalKb = await api('GET', '/api/portal/kb', undefined, ptoken);
  assert.equal(portalKb.status, 200);
  assert.equal(portalKb.data.data.length, 1);
  assert.equal(portalKb.data.data[0].title, 'Tenant Two Guide');
  // Cannot fetch tenant 1 article through portal
  assert.equal((await api('GET', `/api/portal/kb/${t1Art.id}`, undefined, ptoken)).status, 404);
  // View + feedback on own tenant article
  const view = await api('GET', `/api/portal/kb/${t2Art.data.article.id}`, undefined, ptoken);
  assert.equal(view.status, 200);
  assert.equal(view.data.article.views, 1);
  const pfb = await api('POST', `/api/portal/kb/${t2Art.data.article.id}/feedback`, { helpful: true }, ptoken);
  assert.equal(pfb.status, 200);
  assert.equal(pfb.data.helpful_count, 1);
});

test('support AI agent surfaces knowledge base articles and tool logs', async () => {
  const run = await api('POST', '/api/ai/agents/support/run', {
    prompt: 'Customer says internet down, show troubleshooting guide',
  }, adminToken);
  assert.equal(run.status, 201, JSON.stringify(run.data));
  assert.ok(run.data.run.tools_used.includes('kb_search'));
  assert.ok(run.data.run.reply.includes('Knowledge base matches'));
  assert.ok(run.data.run.reply.includes('Internet connection is down'));
});

test('global search is tenant-scoped across modules', async () => {
  const res = await api('GET', '/api/search?q=NS-1001', undefined, adminToken);
  assert.equal(res.status, 200);
  assert.ok(res.data.total >= 1);
  const subs = res.data.groups.find((g) => g.type === 'subscribers');
  assert.ok(subs && subs.items.some((i) => i.route.startsWith('subscriber:')));

  const kbRes = await api('GET', '/api/search?q=internet%20down', undefined, adminToken);
  assert.ok(kbRes.data.groups.some((g) => g.type === 'kb' && g.items.some((i) => i.title.includes('Internet connection is down'))));

  // Tenant 2 must not see tenant 1's subscriber
  const t2 = await api('GET', '/api/search?q=NS-1001', undefined, t2Token);
  assert.equal(t2.status, 200);
  assert.equal(t2.data.total, 0);
  // Require at least 2 characters
  const short = await api('GET', '/api/search?q=N', undefined, adminToken);
  assert.equal(short.data.total, 0);
});
