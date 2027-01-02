import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-phase145-test-'));
process.env.ISP_DB_PATH = path.join(tmp, 'test.db');
process.env.ISP_TOKEN_SECRET = 'phase145-test-secret';

const { db, now, hashPassword, runMigrations, migrationStatus } = await import('../server/db.js');
const { createApp } = await import('../server/index.js');
const { seedDatabase } = await import('../server/seed.js');

let server, base;
const tokens = {};
let tenant2Id, tenant2Token;
let subscriberId;
const ids = {};

async function api(method, url, body, token, tenantId) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(tenantId ? { 'x-tenant-id': String(tenantId) } : {}),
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
  {
    const sub = db.prepare('SELECT id FROM subscribers WHERE tenant_id = 1 ORDER BY id LIMIT 1').get();
    subscriberId = sub.id;
  }
  // super admin user (second tenant is created through the API once the server is up)
  db.prepare(`INSERT INTO users (username, password_hash, full_name, email, role, active, tenant_id, created_at)
    VALUES (?, ?, ?, ?, 'super_admin', 1, 1, ?)`).run('superadmin145', hashPassword('Superadmin123!'), 'Super Admin', 'super145@test.iso', now());

  const app = createApp([]);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;

  const superToken = await login('superadmin145', 'Superadmin123!');
  const t2 = await api('POST', '/api/saas/tenants', { name: 'Beta Fiber', slug: 'beta-fiber', subscription_plan: 'starter' }, superToken);
  assert.equal(t2.status, 201);
  tenant2Id = t2.data.tenant.id;
  db.prepare(`INSERT INTO users (username, password_hash, full_name, email, role, active, tenant_id, created_at)
    VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)`).run('betaadmin', hashPassword('Betaadmin123!'), 'Beta Admin', 'beta@test.iso', tenant2Id, now());

  tokens.admin = await login('admin', 'admin123');
  tokens.billing = await login('billing', 'billing123');
  tokens.support = await login('support', 'support123');
  tokens.tech = await login('tech', 'tech123');
  tenant2Token = await login('betaadmin', 'Betaadmin123!');
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/* -------------------------------------------------------------------------- */

test('migration v11: schema, default warehouse backfill and idempotency', () => {
  const status = migrationStatus();
  assert.equal(status.current_version, status.latest_version);
  assert.ok(status.current_version >= 11);
  assert.ok(status.applied.some((m) => m.name === 'multi_warehouse_inventory'));
  const tables = ['warehouses', 'warehouse_users', 'inventory_categories', 'inventory_stock', 'inventory_serials',
    'inventory_movements', 'stock_transfers', 'stock_transfer_items', 'suppliers', 'purchase_orders',
    'purchase_order_items', 'goods_received_notes', 'grn_items', 'supplier_payments', 'purchase_returns',
    'purchase_return_items', 'inventory_alerts'];
  for (const t of tables) {
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t), `missing table ${t}`);
  }
  const wh = db.prepare('SELECT * FROM warehouses WHERE tenant_id = 1 AND is_default = 1').get();
  assert.ok(wh, 'default warehouse must exist');
  const seededItems = db.prepare('SELECT COUNT(*) AS c FROM inventory_items WHERE tenant_id = 1').get().c;
  assert.ok(seededItems >= 8);
  const stockRows = db.prepare('SELECT COUNT(*) AS c FROM inventory_stock WHERE tenant_id = 1 AND warehouse_id = ?').get(wh.id).c;
  assert.ok(stockRows >= seededItems, 'seeded items must have warehouse stock rows');
  const serials = db.prepare("SELECT COUNT(*) AS c FROM inventory_serials WHERE tenant_id = 1 AND status = 'assigned'").get().c;
  assert.ok(serials >= 14, 'legacy assigned serials must be registered');
  const secondRun = runMigrations();
  assert.equal(secondRun.length, 0, 'migrations must be idempotent');
});

test('warehouse CRUD, validation, RBAC and staff assignment', async () => {
  const list = await api('GET', '/api/warehouse/warehouses', undefined, tokens.admin);
  assert.equal(list.status, 200);
  assert.ok(list.data.data.length >= 1);
  ids.mainWh = list.data.data.find((w) => w.is_default).id;

  const created = await api('POST', '/api/warehouse/warehouses', {
    code: 'east', name: 'East Branch', type: 'branch', city: 'Gresham', address: '1 Main St',
  }, tokens.admin);
  assert.equal(created.status, 201);
  assert.equal(created.data.warehouse.code, 'EAST');
  ids.eastWh = created.data.warehouse.id;

  const dup = await api('POST', '/api/warehouse/warehouses', { code: 'EAST', name: 'Dup' }, tokens.admin);
  assert.equal(dup.status, 409);
  const badType = await api('POST', '/api/warehouse/warehouses', { code: 'BAD1', name: 'Bad', type: 'spaceship' }, tokens.admin);
  assert.equal(badType.status, 400);
  const badCode = await api('POST', '/api/warehouse/warehouses', { code: 'bad code!', name: 'Bad' }, tokens.admin);
  assert.equal(badCode.status, 400);

  // RBAC: technician/billing cannot create or delete warehouses; billing can read
  assert.equal((await api('POST', '/api/warehouse/warehouses', { code: 'NOPE', name: 'Nope' }, tokens.tech)).status, 403);
  assert.equal((await api('GET', '/api/warehouse/warehouses', undefined, tokens.billing)).status, 200);
  assert.equal((await api('DELETE', `/api/warehouse/warehouses/${ids.eastWh}`, undefined, tokens.tech)).status, 403);

  // Default warehouse cannot be deactivated or deleted
  const deactivateDefault = await api('PUT', `/api/warehouse/warehouses/${ids.mainWh}`, { active: false }, tokens.admin);
  assert.equal(deactivateDefault.status, 400);
  assert.equal((await api('DELETE', `/api/warehouse/warehouses/${ids.mainWh}`, undefined, tokens.admin)).status, 400);

  // Update warehouse
  const updated = await api('PUT', `/api/warehouse/warehouses/${ids.eastWh}`, { name: 'East Branch Hub', phone: '555-0100' }, tokens.admin);
  assert.equal(updated.status, 200);
  assert.equal(updated.data.warehouse.name, 'East Branch Hub');

  // Assign seeded technician to EAST only
  const techRow = db.prepare("SELECT id FROM users WHERE username = 'tech'").get();
  const assigned = await api('POST', `/api/warehouse/warehouses/${ids.eastWh}/users`, { user_id: techRow.id, role: 'staff' }, tokens.admin);
  assert.equal(assigned.status, 201);
  const roster = await api('GET', `/api/warehouse/warehouses/${ids.eastWh}/users`, undefined, tokens.admin);
  assert.equal(roster.status, 200);
  assert.equal(roster.data.data.length, 1);

  // Warehouse-scoped authorization
  const techList = await api('GET', '/api/warehouse/warehouses', undefined, tokens.tech);
  assert.equal(techList.status, 200);
  assert.deepEqual(techList.data.data.map((w) => w.id), [ids.eastWh]);
  assert.equal((await api('GET', `/api/warehouse/warehouses/${ids.mainWh}`, undefined, tokens.tech)).status, 403);
  assert.equal((await api('POST', `/api/warehouse/stock/receive`, {
    warehouse_id: ids.mainWh, item_id: 1, quantity: 1, serial_numbers: ['X'],
  }, tokens.tech)).status, 403);

  // Categories CRUD
  const cats = await api('GET', '/api/warehouse/categories', undefined, tokens.admin);
  assert.equal(cats.status, 200);
  assert.ok(cats.data.data.length >= 8);
  const cat = await api('POST', '/api/warehouse/categories', { name: 'Splitter', code: 'SPL' }, tokens.admin);
  assert.equal(cat.status, 201);
  assert.equal((await api('POST', '/api/warehouse/categories', { name: 'Splitter', code: 'SPL' }, tokens.admin)).status, 409);
  assert.equal((await api('DELETE', `/api/warehouse/categories/${cat.data.data.id}`, undefined, tokens.admin)).status, 200);
});

test('tenant isolation and IDOR protection', async () => {
  // Tenant 2 sees no tenant 1 warehouses or items
  const whs = await api('GET', '/api/warehouse/warehouses', undefined, tenant2Token);
  assert.equal(whs.status, 200);
  // New tenants get an isolated default warehouse
  assert.equal(whs.data.total, 1);
  const t2Default = whs.data.data[0];
  assert.equal(t2Default.code, 'MAIN');
  assert.equal((await api('GET', `/api/warehouse/warehouses/${ids.eastWh}`, undefined, tenant2Token)).status, 404);
  assert.equal((await api('GET', `/api/warehouse/warehouses/${t2Default.id}`, undefined, tokens.admin)).status, 404);
  assert.equal((await api('GET', `/api/warehouse/stock?warehouse_id=${ids.mainWh}`, undefined, tenant2Token)).status, 404);
  assert.equal((await api('PUT', `/api/warehouse/warehouses/${ids.eastWh}`, { name: 'Hacked' }, tenant2Token)).status, 404);
  assert.equal((await api('DELETE', `/api/warehouse/warehouses/${ids.eastWh}`, undefined, tenant2Token)).status, 404);

  const items = await api('GET', '/api/warehouse/items', undefined, tenant2Token);
  assert.equal(items.status, 200);
  assert.equal(items.data.total, 0);
  assert.equal((await api('GET', '/api/inventory/items', undefined, tenant2Token)).data.total, 0);

  // Tenant 2 creates its own warehouse and item; tenant 1 cannot see or touch them
  const wh2 = await api('POST', '/api/warehouse/warehouses', { code: 'BETA-MAIN', name: 'Beta Main', type: 'main' }, tenant2Token);
  assert.equal(wh2.status, 201);
  const item2 = await api('POST', '/api/warehouse/items', { sku: 'BETA-ONT-1', name: 'Beta ONT', category: 'ont' }, tenant2Token);
  assert.equal(item2.status, 201);
  const item2Id = item2.data.item.id;
  assert.equal((await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: wh2.data.warehouse.id, item_id: item2Id, quantity: 1,
  }, tenant2Token)).status, 201);
  // Tenant 1 admin cannot receive against tenant 2 item or warehouse (IDOR)
  const cross = await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: item2Id, quantity: 1,
  }, tokens.admin);
  assert.equal(cross.status, 404);
  // Legacy item create cannot be done for another tenant; tenant 1 list excludes tenant 2
  const t1Items = await api('GET', '/api/warehouse/items?search=BETA', undefined, tokens.admin);
  assert.equal(t1Items.data.total, 0);
  // Tenant 2 cannot access tenant 1 subscriber through assignments
  const badAssign = await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: item2Id, warehouse_id: wh2.data.warehouse.id, serial_number: 'BETA-SN-1',
  }, tenant2Token);
  assert.equal(badAssign.status, 404);
  // Tenant 2 warehouse list only includes its own
  const t2wh = await api('GET', '/api/warehouse/warehouses', undefined, tenant2Token);
  assert.deepEqual(t2wh.data.data.map((w) => w.id), [t2Default.id, wh2.data.warehouse.id]);
});

test('stock receiving, issuing, serial uniqueness, negative stock prevention and immutable ledger', async () => {
  // Serialized item
  const created = await api('POST', '/api/warehouse/items', {
    sku: 'T-ONT-1G', name: 'Test ONT', category: 'ont', is_serialized: true, min_stock: 2, cost: 10, unit_price: 15,
  }, tokens.admin);
  assert.equal(created.status, 201);
  ids.ontItem = created.data.item.id;
  assert.equal((await api('POST', '/api/warehouse/items', {
    sku: 'T-ONT-1G', name: 'Dup', is_serialized: true,
  }, tokens.admin)).status, 409);
  // Serialized items cannot take initial stock directly
  assert.equal((await api('POST', '/api/warehouse/items', {
    sku: 'T-ONT-BAD', name: 'Bad', is_serialized: true, initial_stock: 3,
  }, tokens.admin)).status, 400);

  const receive = await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.ontItem, quantity: 5,
    serial_numbers: ['S1', 'S2', 'S3', 'S4', 'S5'], unit_cost: 10, batch_no: 'B1',
  }, tokens.admin);
  assert.equal(receive.status, 201);
  assert.equal(receive.data.stock.quantity, 5);
  assert.equal(receive.data.stock.avg_cost_cents, 1000);
  assert.equal(db.prepare('SELECT stock_qty FROM inventory_items WHERE id = ?').get(ids.ontItem).stock_qty, 5);

  // Serial count mismatch rejected
  assert.equal((await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.ontItem, quantity: 2, serial_numbers: ['Z1'],
  }, tokens.admin)).status, 400);
  // Duplicate serial rollback (existing serial and duplicate within request)
  const dup = await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.ontItem, quantity: 1, serial_numbers: ['S1'],
  }, tokens.admin);
  assert.equal(dup.status, 409);
  const dup2 = await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.ontItem, quantity: 2, serial_numbers: ['S9', 'S9'],
  }, tokens.admin);
  assert.equal(dup2.status, 409);
  const stockAfterDup = db.prepare('SELECT quantity FROM inventory_stock WHERE tenant_id = 1 AND warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem);
  assert.equal(stockAfterDup.quantity, 5, 'failed receipts must not change stock');

  const issue = await api('POST', '/api/warehouse/stock/issue', {
    warehouse_id: ids.mainWh, item_id: ids.ontItem, quantity: 2, serial_numbers: ['S1', 'S2'], reference_type: 'ticket', reference_id: '42',
  }, tokens.admin);
  assert.equal(issue.status, 201);
  assert.equal(issue.data.stock.quantity, 3);
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE tenant_id = 1 AND serial_number = 'S1'").get().status, 'issued');
  // Re-issuing an already issued serial fails and does not decrement stock
  const reissue = await api('POST', '/api/warehouse/stock/issue', {
    warehouse_id: ids.mainWh, item_id: ids.ontItem, quantity: 1, serial_numbers: ['S2'],
  }, tokens.admin);
  assert.equal(reissue.status, 409);
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem).quantity, 3);

  // Non-serialized item negative stock prevention & adjustments
  const cable = await api('POST', '/api/warehouse/items', {
    sku: 'T-CABLE-1', name: 'Drop cable', category: 'cable', initial_stock: 0, min_stock: 5, cost: 2,
  }, tokens.support);
  assert.equal(cable.status, 201);
  ids.cableItem = cable.data.item.id;
  // Support created the catalog item, but stock movements require warehouse-level access
  assert.equal((await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.cableItem, quantity: 3, unit_cost: 2, notes: 'initial',
  }, tokens.support)).status, 403);
  assert.equal((await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.cableItem, quantity: 3, unit_cost: 2, notes: 'initial',
  }, tokens.admin)).status, 201);
  const overIssue = await api('POST', '/api/warehouse/stock/issue', {
    warehouse_id: ids.mainWh, item_id: ids.cableItem, quantity: 5,
  }, tokens.admin);
  assert.equal(overIssue.status, 400);
  const overAdjust = await api('POST', '/api/warehouse/stock/adjust', {
    warehouse_id: ids.mainWh, item_id: ids.cableItem, quantity_change: -4, reason: 'shrinkage',
  }, tokens.admin);
  assert.equal(overAdjust.status, 400);
  const zeroAdjust = await api('POST', '/api/warehouse/stock/adjust', {
    warehouse_id: ids.mainWh, item_id: ids.cableItem, quantity_change: 0, reason: 'noop',
  }, tokens.admin);
  assert.equal(zeroAdjust.status, 400);
  const adjust = await api('POST', '/api/warehouse/stock/adjust', {
    warehouse_id: ids.mainWh, item_id: ids.cableItem, quantity_change: -1, reason: 'damaged in storage',
  }, tokens.admin);
  assert.equal(adjust.status, 200);
  assert.equal(adjust.data.stock.quantity, 2);
  const dmg = await api('POST', '/api/warehouse/stock/damage', {
    warehouse_id: ids.mainWh, item_id: ids.cableItem, quantity: 1, reason: 'water damage',
  }, tokens.admin);
  assert.equal(dmg.status, 200);
  assert.equal(dmg.data.stock.quantity, 1);
  assert.equal(dmg.data.stock.damaged_qty, 1);

  // Movements are append-only: no update/delete routes exist
  const moves = await api('GET', `/api/warehouse/movements?item_id=${ids.ontItem}`, undefined, tokens.admin);
  assert.equal(moves.status, 200);
  assert.ok(moves.data.total >= 2);
  assert.ok(moves.data.data.every((m) => m.item_id === ids.ontItem));
  assert.equal((await api('DELETE', `/api/warehouse/movements/${moves.data.data[0].id}`, undefined, tokens.admin)).status, 404);
  assert.equal((await api('PUT', `/api/warehouse/movements/${moves.data.data[0].id}`, {}, tokens.admin)).status, 404);

  // Item PUT must not allow direct stock tampering
  assert.equal((await api('PUT', `/api/warehouse/items/${ids.ontItem}`, { stock_qty: 999 }, tokens.admin)).status, 400);

  // Serial lookup
  const serials = await api('GET', `/api/warehouse/serials?item_id=${ids.ontItem}`, undefined, tokens.admin);
  assert.equal(serials.status, 200);
  assert.equal(serials.data.total, 5);
  const serialDetail = await api('GET', `/api/warehouse/serials/${serials.data.data[0].id}`, undefined, tokens.admin);
  assert.equal(serialDetail.status, 200);
});

test('concurrent issue requests never oversell', async () => {
  const item = await api('POST', '/api/warehouse/items', { sku: 'T-CONC-1', name: 'Concurrency item', initial_stock: 0 }, tokens.admin);
  assert.equal(item.status, 201);
  const id = item.data.item.id;
  assert.equal((await api('POST', '/api/warehouse/stock/receive', { warehouse_id: ids.mainWh, item_id: id, quantity: 1 }, tokens.admin)).status, 201);
  const results = await Promise.all([
    api('POST', '/api/warehouse/stock/issue', { warehouse_id: ids.mainWh, item_id: id, quantity: 1 }, tokens.admin),
    api('POST', '/api/warehouse/stock/issue', { warehouse_id: ids.mainWh, item_id: id, quantity: 1 }, tokens.admin),
    api('POST', '/api/warehouse/stock/issue', { warehouse_id: ids.mainWh, item_id: id, quantity: 1 }, tokens.admin),
  ]);
  const ok = results.filter((r) => r.status === 201);
  const rejected = results.filter((r) => r.status === 400);
  assert.equal(ok.length, 1, `exactly one issue should succeed, got ${JSON.stringify(results.map((r) => r.status))}`);
  assert.equal(rejected.length, 2);
  const row = db.prepare('SELECT quantity FROM inventory_stock WHERE tenant_id = 1 AND warehouse_id = ? AND item_id = ?').get(ids.mainWh, id);
  assert.equal(row.quantity, 0);
});

test('transfers — approvals, partial dispatch/receive, damage, cancellation and serial movement', async () => {
  const item = await api('POST', '/api/warehouse/items', { sku: 'T-XFER-1', name: 'Transfer item', initial_stock: 0, cost: 4 }, tokens.admin);
  ids.xferItem = item.data.item.id;
  await api('POST', '/api/warehouse/stock/receive', { warehouse_id: ids.mainWh, item_id: ids.xferItem, quantity: 10, unit_cost: 4 }, tokens.admin);

  // Insufficient stock rejected at request time
  const bad = await api('POST', '/api/warehouse/transfers', {
    from_warehouse_id: ids.mainWh, to_warehouse_id: ids.eastWh, items: [{ item_id: ids.xferItem, quantity: 99 }],
  }, tokens.admin);
  assert.equal(bad.status, 400);
  const sameWh = await api('POST', '/api/warehouse/transfers', {
    from_warehouse_id: ids.mainWh, to_warehouse_id: ids.mainWh, items: [{ item_id: ids.xferItem, quantity: 1 }],
  }, tokens.admin);
  assert.equal(sameWh.status, 400);
  // Technician is only assigned to EAST, cannot create transfer from MAIN
  assert.equal((await api('POST', '/api/warehouse/transfers', {
    from_warehouse_id: ids.mainWh, to_warehouse_id: ids.eastWh, items: [{ item_id: ids.xferItem, quantity: 1 }],
  }, tokens.tech)).status, 403);

  const created = await api('POST', '/api/warehouse/transfers', {
    from_warehouse_id: ids.mainWh, to_warehouse_id: ids.eastWh,
    items: [{ item_id: ids.xferItem, quantity: 10 }], notes: 'restock east',
  }, tokens.admin);
  assert.equal(created.status, 201);
  const transferId = created.data.transfer.id;
  assert.equal(created.data.transfer.status, 'pending');

  // Dispatch before approval rejected; tech cannot approve
  assert.equal((await api('POST', `/api/warehouse/transfers/${transferId}/dispatch`, {}, tokens.admin)).status, 400);
  assert.equal((await api('POST', `/api/warehouse/transfers/${transferId}/approve`, {}, tokens.tech)).status, 403);
  const approved = await api('POST', `/api/warehouse/transfers/${transferId}/approve`, {}, tokens.admin);
  assert.equal(approved.status, 200);
  assert.equal(approved.data.transfer.status, 'approved');

  // Partial dispatch 4 units
  const d1 = await api('POST', `/api/warehouse/transfers/${transferId}/dispatch`, {
    items: [{ item_id: ids.xferItem, quantity: 4 }],
  }, tokens.admin);
  assert.equal(d1.status, 200);
  assert.equal(d1.data.transfer.status, 'in_transit');
  assert.equal(d1.data.transfer.items[0].dispatched_qty, 4);
  let mainStock = db.prepare('SELECT * FROM inventory_stock WHERE tenant_id = 1 AND warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.xferItem);
  let eastStock = db.prepare('SELECT * FROM inventory_stock WHERE tenant_id = 1 AND warehouse_id = ? AND item_id = ?').get(ids.eastWh, ids.xferItem);
  assert.equal(mainStock.quantity, 6);
  assert.equal(mainStock.in_transit_qty, 4);
  assert.equal(eastStock.in_transit_qty, 4);

  // Overship / over-receive rejected
  assert.equal((await api('POST', `/api/warehouse/transfers/${transferId}/dispatch`, {
    items: [{ item_id: ids.xferItem, quantity: 7 }],
  }, tokens.admin)).status, 400);
  assert.equal((await api('POST', `/api/warehouse/transfers/${transferId}/receive`, {
    items: [{ item_id: ids.xferItem, quantity: 5 }],
  }, tokens.tech)).status, 400);

  // Technician (assigned to EAST) receives 4 with 1 damaged
  const r1 = await api('POST', `/api/warehouse/transfers/${transferId}/receive`, {
    items: [{ item_id: ids.xferItem, quantity: 4, damaged_qty: 1 }],
  }, tokens.tech);
  assert.equal(r1.status, 200);
  assert.equal(r1.data.transfer.status, 'partially_received');
  eastStock = db.prepare('SELECT * FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.eastWh, ids.xferItem);
  mainStock = db.prepare('SELECT * FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.xferItem);
  assert.equal(eastStock.quantity, 3);
  assert.equal(eastStock.damaged_qty, 1);
  assert.equal(eastStock.in_transit_qty, 0);
  assert.equal(mainStock.in_transit_qty, 0);

  // Dispatch remaining 6, cancel should now fail, receive all
  const d2 = await api('POST', `/api/warehouse/transfers/${transferId}/dispatch`, {}, tokens.admin);
  assert.equal(d2.status, 200);
  assert.equal((await api('POST', `/api/warehouse/transfers/${transferId}/cancel`, {}, tokens.admin)).status, 400);
  const r2 = await api('POST', `/api/warehouse/transfers/${transferId}/receive`, {}, tokens.tech);
  assert.equal(r2.status, 200);
  assert.equal(r2.data.transfer.status, 'received');
  eastStock = db.prepare('SELECT * FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.eastWh, ids.xferItem);
  mainStock = db.prepare('SELECT * FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.xferItem);
  assert.equal(eastStock.quantity, 9);
  assert.equal(mainStock.quantity, 0);
  assert.equal(r2.data.transfer.items[0].received_qty, 10);

  // Cancel path for a pending transfer
  await api('POST', '/api/warehouse/stock/receive', { warehouse_id: ids.eastWh, item_id: ids.xferItem, quantity: 2 }, tokens.admin);
  const c2 = await api('POST', '/api/warehouse/transfers', {
    from_warehouse_id: ids.eastWh, to_warehouse_id: ids.mainWh, items: [{ item_id: ids.xferItem, quantity: 2 }],
  }, tokens.admin);
  assert.equal((await api('POST', `/api/warehouse/transfers/${c2.data.transfer.id}/cancel`, { reason: 'not needed' }, tokens.admin)).status, 200);
  assert.equal((await api('POST', `/api/warehouse/transfers/${c2.data.transfer.id}/approve`, {}, tokens.admin)).status, 400);

  // Serialized transfer moves serial registry rows to destination
  const sItem = await api('POST', '/api/warehouse/items', { sku: 'T-SER-1', name: 'Serialized router', category: 'router', is_serialized: true }, tokens.admin);
  ids.serItem = sItem.data.item.id;
  await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.serItem, quantity: 2, serial_numbers: ['XS1', 'XS2'], unit_cost: 30,
  }, tokens.admin);
  const st = await api('POST', '/api/warehouse/transfers', {
    from_warehouse_id: ids.mainWh, to_warehouse_id: ids.eastWh, items: [{ item_id: ids.serItem, quantity: 2 }],
  }, tokens.admin);
  await api('POST', `/api/warehouse/transfers/${st.data.transfer.id}/approve`, {}, tokens.admin);
  const sd = await api('POST', `/api/warehouse/transfers/${st.data.transfer.id}/dispatch`, {}, tokens.admin);
  assert.equal(sd.status, 200);
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE serial_number = 'XS1'").get().status, 'in_transit');
  const sr = await api('POST', `/api/warehouse/transfers/${st.data.transfer.id}/receive`, {}, tokens.tech);
  assert.equal(sr.status, 200);
  assert.equal(sr.data.transfer.status, 'received');
  const moved = db.prepare("SELECT * FROM inventory_serials WHERE serial_number = 'XS1'").get();
  assert.equal(moved.warehouse_id, ids.eastWh);
  assert.equal(moved.status, 'available');
  assert.equal(moved.transfer_id, null);
});

test('procurement — suppliers, purchase orders, GRN, duplicate serial rollback, payments, returns', async () => {
  const supplier = await api('POST', '/api/warehouse/suppliers', {
    code: 'ACME', name: 'Acme Networks', email: 'sales@acme.test', phone: '555', payment_terms_days: 30,
  }, tokens.admin);
  assert.equal(supplier.status, 201);
  ids.supplier = supplier.data.supplier.id;
  assert.equal((await api('POST', '/api/warehouse/suppliers', { name: 'No code' }, tokens.billing)).status, 403);
  assert.equal((await api('GET', `/api/warehouse/suppliers/${ids.supplier}`, undefined, tokens.billing)).status, 200);

  // PO for non-serialized item at MAIN
  const po = await api('POST', '/api/warehouse/purchase-orders', {
    supplier_id: ids.supplier, warehouse_id: ids.mainWh, expected_at: '2027-12-31',
    items: [{ item_id: ids.xferItem, quantity: 10, unit_cost: 5 }], tax_rate: 10, notes: 'Restock',
  }, tokens.admin);
  assert.equal(po.status, 201);
  ids.po = po.data.purchase_order.id;
  assert.equal(po.data.purchase_order.status, 'draft');
  assert.equal(po.data.purchase_order.subtotal_cents, 5000);
  assert.equal(po.data.purchase_order.tax_cents, 500);
  assert.equal(po.data.purchase_order.total_cents, 5500);

  // Edit draft
  const edited = await api('PUT', `/api/warehouse/purchase-orders/${ids.po}`, {
    items: [{ item_id: ids.xferItem, quantity: 12, unit_cost: 5 }], tax_rate: 10,
  }, tokens.admin);
  assert.equal(edited.status, 200);
  assert.equal(edited.data.purchase_order.total_cents, 6600);

  // Cannot receive before approval
  assert.equal((await api('POST', `/api/warehouse/purchase-orders/${ids.po}/grn`, {
    items: [{ po_item_id: po.data.purchase_order.items[0].id, quantity: 1 }],
  }, tokens.admin)).status, 400);
  // Only admin/super_admin can approve
  assert.equal((await api('POST', `/api/warehouse/purchase-orders/${ids.po}/approve`, {}, tokens.support)).status, 403);
  const approved = await api('POST', `/api/warehouse/purchase-orders/${ids.po}/approve`, {}, tokens.admin);
  assert.equal(approved.status, 200);
  assert.equal(approved.data.purchase_order.status, 'approved');
  const poLineId = approved.data.purchase_order.items[0].id;

  // Over-receipt rejected
  const over = await api('POST', `/api/warehouse/purchase-orders/${ids.po}/grn`, {
    items: [{ po_item_id: poLineId, quantity: 13 }],
  }, tokens.admin);
  assert.equal(over.status, 400);

  const beforeQty = db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.xferItem).quantity;
  // Support staff are not assigned to MAIN warehouse, so warehouse-scoped writes are denied
  assert.equal((await api('POST', `/api/warehouse/purchase-orders/${ids.po}/grn`, {
    invoice_number: 'INV-100', items: [{ po_item_id: poLineId, quantity: 5, unit_cost: 5 }],
  }, tokens.support)).status, 403);
  const grn1 = await api('POST', `/api/warehouse/purchase-orders/${ids.po}/grn`, {
    invoice_number: 'INV-100', items: [{ po_item_id: poLineId, quantity: 5, unit_cost: 5 }],
  }, tokens.admin);
  assert.equal(grn1.status, 201);
  assert.equal(grn1.data.purchase_order.status, 'partially_received');
  assert.equal(grn1.data.grn.items.length, 1);
  const afterQty = db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.xferItem).quantity;
  assert.equal(afterQty, beforeQty + 5);
  // Cannot edit or cancel partially received PO
  assert.equal((await api('PUT', `/api/warehouse/purchase-orders/${ids.po}`, { items: [{ item_id: ids.xferItem, quantity: 1, unit_cost: 1 }] }, tokens.admin)).status, 400);
  assert.equal((await api('POST', `/api/warehouse/purchase-orders/${ids.po}/cancel`, {}, tokens.admin)).status, 400);
  // Receive remaining 7 → received
  const grn2 = await api('POST', `/api/warehouse/purchase-orders/${ids.po}/grn`, {
    items: [{ po_item_id: poLineId, quantity: 7, unit_cost: 5 }],
  }, tokens.admin);
  assert.equal(grn2.status, 201);
  assert.equal(grn2.data.purchase_order.status, 'received');
  assert.equal((await api('POST', `/api/warehouse/purchase-orders/${ids.po}/grn`, {
    items: [{ po_item_id: poLineId, quantity: 1 }],
  }, tokens.admin)).status, 400);

  // Payments + overpayment protection
  const pay1 = await api('POST', '/api/warehouse/supplier-payments', {
    supplier_id: ids.supplier, purchase_order_id: ids.po, amount: 30, method: 'bank_transfer', reference_no: 'TX1',
  }, tokens.billing);
  assert.equal(pay1.status, 201);
  const poAfterPay = await api('GET', `/api/warehouse/purchase-orders/${ids.po}`, undefined, tokens.admin);
  assert.equal(poAfterPay.data.purchase_order.paid_cents, 3000);
  assert.equal((await api('POST', '/api/warehouse/supplier-payments', {
    supplier_id: ids.supplier, purchase_order_id: ids.po, amount: 100,
  }, tokens.admin)).status, 400);
  assert.equal((await api('POST', '/api/warehouse/supplier-payments', {
    supplier_id: ids.supplier, purchase_order_id: ids.po, amount: 5,
  }, tokens.tech)).status, 403);

  // Serialized PO + duplicate serial rollback
  const spo = await api('POST', '/api/warehouse/purchase-orders', {
    supplier_id: ids.supplier, warehouse_id: ids.mainWh,
    items: [{ item_id: ids.serItem, quantity: 2, unit_cost: 20 }],
  }, tokens.admin);
  assert.equal(spo.status, 201);
  const sPoId = spo.data.purchase_order.id;
  await api('POST', `/api/warehouse/purchase-orders/${sPoId}/approve`, {}, tokens.admin);
  const sPo = await api('GET', `/api/warehouse/purchase-orders/${sPoId}`, undefined, tokens.admin);
  const sLine = sPo.data.purchase_order.items[0].id;
  // duplicate within request
  assert.equal((await api('POST', `/api/warehouse/purchase-orders/${sPoId}/grn`, {
    items: [{ po_item_id: sLine, quantity: 2, serial_numbers: ['NEW1', 'NEW1'] }],
  }, tokens.admin)).status, 400);
  // existing serial from earlier receipt
  const existingSerial = db.prepare("SELECT serial_number FROM inventory_serials WHERE tenant_id = 1 LIMIT 1").get().serial_number;
  const dupExisting = await api('POST', `/api/warehouse/purchase-orders/${sPoId}/grn`, {
    items: [{ po_item_id: sLine, quantity: 2, serial_numbers: [existingSerial, 'NEW2'] }],
  }, tokens.admin);
  assert.equal(dupExisting.status, 409);
  const afterFailed = await api('GET', `/api/warehouse/purchase-orders/${sPoId}`, undefined, tokens.admin);
  assert.equal(afterFailed.data.purchase_order.status, 'approved', 'failed GRN must roll back completely');
  assert.equal(afterFailed.data.purchase_order.items[0].received_qty, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM inventory_serials WHERE serial_number IN (?, 'NEW2')").get(existingSerial).c, 1);
  const sGrn = await api('POST', `/api/warehouse/purchase-orders/${sPoId}/grn`, {
    items: [{ po_item_id: sLine, quantity: 2, serial_numbers: ['NEW1', 'NEW2'], warranty_months: 24, batch_no: 'B2' }],
  }, tokens.admin);
  assert.equal(sGrn.status, 201);
  assert.equal(sGrn.data.purchase_order.status, 'received');
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE serial_number = 'NEW1'").get().status, 'available');

  // Goods received listing/detail
  const grnList = await api('GET', '/api/warehouse/goods-received', undefined, tokens.admin);
  assert.equal(grnList.status, 200);
  assert.ok(grnList.data.total >= 3);
  const grnDetail = await api('GET', `/api/warehouse/goods-received/${sGrn.data.grn.id}`, undefined, tokens.admin);
  assert.equal(grnDetail.status, 200);
  assert.ok(grnDetail.data.grn.items[0].serial_numbers.includes('NEW1'));

  // Purchase return lifecycle
  const ret = await api('POST', '/api/warehouse/purchase-returns', {
    supplier_id: ids.supplier, warehouse_id: ids.mainWh, purchase_order_id: ids.po, reason: 'defective batch',
    items: [{ item_id: ids.xferItem, quantity: 2, unit_cost: 5 }],
  }, tokens.admin);
  assert.equal(ret.status, 201);
  const retId = ret.data.purchase_return.id;
  assert.equal(ret.data.purchase_return.status, 'pending');
  const eastBefore = db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.xferItem).quantity;
  const done = await api('POST', `/api/warehouse/purchase-returns/${retId}/complete`, {}, tokens.admin);
  assert.equal(done.status, 200);
  assert.equal(done.data.purchase_return.status, 'completed');
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.xferItem).quantity, eastBefore - 2);
  assert.equal((await api('POST', `/api/warehouse/purchase-returns/${retId}/complete`, {}, tokens.admin)).status, 400);
  const ret2 = await api('POST', '/api/warehouse/purchase-returns', {
    supplier_id: ids.supplier, warehouse_id: ids.mainWh, items: [{ item_id: ids.xferItem, quantity: 1 }],
  }, tokens.admin);
  assert.equal((await api('POST', `/api/warehouse/purchase-returns/${ret2.data.purchase_return.id}/cancel`, {}, tokens.admin)).status, 200);
  // Return exceeding stock rejected
  assert.equal((await api('POST', '/api/warehouse/purchase-returns', {
    supplier_id: ids.supplier, warehouse_id: ids.mainWh, items: [{ item_id: ids.xferItem, quantity: 9999 }],
  }, tokens.admin)).status, 400);
});

test('equipment assignments — assign, duplicate serial guard, return conditions and replacement', async () => {
  // Remaining ONT serials: S4, S5 available at MAIN (S1,S2 issued; S3 never issued)
  const assign = await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: ids.ontItem, warehouse_id: ids.mainWh, serial_number: 'S4',
    mac_address: 'AA:BB:CC:DD:EE:01', notes: 'install',
  }, tokens.admin);
  assert.equal(assign.status, 201);
  ids.assignment1 = assign.data.assignment.id;
  assert.equal(assign.data.assignment.status, 'assigned');
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE serial_number = 'S4'").get().status, 'assigned');
  const stockAfterAssign = db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem).quantity;
  assert.equal(stockAfterAssign, 2);

  // Duplicate serial cannot be assigned twice
  assert.equal((await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: ids.ontItem, warehouse_id: ids.mainWh, serial_number: 'S4',
  }, tokens.admin)).status, 409);
  // Serial that is not available in this warehouse rejected
  assert.equal((await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: ids.ontItem, warehouse_id: ids.mainWh, serial_number: 'S1',
  }, tokens.admin)).status, 409);
  assert.equal((await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: ids.ontItem, warehouse_id: ids.mainWh, serial_number: 'S3',
  }, tokens.admin)).status, 201);
  // S3 is now assigned to subscriber; use it for the replacement test
  const s3Assignment = db.prepare("SELECT id FROM asset_assignments WHERE serial_number = 'S3' AND status = 'assigned'").get().id;

  // Return S4 as damaged: not added back to available stock, counted as damaged
  const ret = await api('POST', `/api/warehouse/assignments/${ids.assignment1}/return`, { condition: 'damaged', notes: 'broken port' }, tokens.admin);
  assert.equal(ret.status, 200);
  assert.equal(ret.data.assignment.status, 'returned');
  assert.equal(ret.data.assignment.return_condition, 'damaged');
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE serial_number = 'S4'").get().status, 'damaged');
  const stockRow = db.prepare('SELECT * FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem);
  assert.equal(stockRow.quantity, 1);
  assert.equal(stockRow.damaged_qty, 1);
  assert.equal((await api('POST', `/api/warehouse/assignments/${ids.assignment1}/return`, {}, tokens.admin)).status, 400);

  // Receive a fresh serial S6, then replace S3 assignment with S6
  assert.equal((await api('POST', '/api/warehouse/stock/receive', {
    warehouse_id: ids.mainWh, item_id: ids.ontItem, quantity: 1, serial_numbers: ['S6'], unit_cost: 11,
  }, tokens.admin)).status, 201);
  const oldStock = db.prepare('SELECT quantity, damaged_qty FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem);
  const replaced = await api('POST', `/api/warehouse/assignments/${s3Assignment}/replace`, {
    new_serial_number: 'S6', old_condition: 'damaged', reason: 'no signal',
  }, tokens.admin);
  assert.equal(replaced.status, 201);
  assert.equal(replaced.data.replaced_assignment.status, 'returned');
  assert.equal(replaced.data.replaced_assignment.return_condition, 'damaged');
  assert.equal(replaced.data.assignment.status, 'assigned');
  assert.equal(replaced.data.assignment.serial_number, 'S6');
  assert.equal(replaced.data.assignment.replaced_by !== undefined, true);
  assert.equal(db.prepare("SELECT replaced_by FROM asset_assignments WHERE id = ?").get(s3Assignment).replaced_by, replaced.data.assignment.id);
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE serial_number = 'S3'").get().status, 'damaged');
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE serial_number = 'S6'").get().status, 'assigned');
  const afterReplace = db.prepare('SELECT quantity, damaged_qty FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem);
  assert.equal(afterReplace.quantity, oldStock.quantity - 1);
  assert.equal(afterReplace.damaged_qty, oldStock.damaged_qty + 1);
  ids.assignment2 = replaced.data.assignment.id;

  // Return good → available stock restored
  const before = db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem).quantity;
  const goodReturn = await api('POST', `/api/warehouse/assignments/${ids.assignment2}/return`, { condition: 'good' }, tokens.admin);
  assert.equal(goodReturn.status, 200);
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.mainWh, ids.ontItem).quantity, before + 1);
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE serial_number = 'S6'").get().status, 'available');

  // Non-serialized equipment assignment records serial and moves stock
  const eastBefore = db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.eastWh, ids.xferItem).quantity;
  const nsAssign = await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: ids.xferItem, warehouse_id: ids.eastWh, serial_number: 'FREE-1',
  }, tokens.tech);
  assert.equal(nsAssign.status, 201);
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.eastWh, ids.xferItem).quantity, eastBefore - 1);
  assert.equal((await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: ids.xferItem, warehouse_id: ids.eastWh, serial_number: 'FREE-1',
  }, tokens.tech)).status, 409);
  assert.equal((await api('POST', `/api/warehouse/assignments/${nsAssign.data.assignment.id}/return`, { condition: 'good' }, tokens.tech)).status, 200);
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE warehouse_id = ? AND item_id = ?').get(ids.eastWh, ids.xferItem).quantity, eastBefore);
  // Re-assigning the same returned serial is allowed for non-serialized equipment
  assert.equal((await api('POST', '/api/warehouse/assignments', {
    subscriber_id: subscriberId, item_id: ids.xferItem, warehouse_id: ids.eastWh, serial_number: 'FREE-1',
  }, tokens.tech)).status, 201);

  const list = await api('GET', `/api/warehouse/assignments?subscriber_id=${subscriberId}`, undefined, tokens.admin);
  assert.equal(list.status, 200);
  assert.ok(list.data.total >= 4);
});

test('alerts, notifications integration, dashboard, reports, exports and audit trail', async () => {
  // Low stock item: create 1 unit with min_stock 5
  const low = await api('POST', '/api/warehouse/items', {
    sku: 'T-LOW-1', name: 'Low stock splitter', category: 'adapter', initial_stock: 1, min_stock: 5,
  }, tokens.admin);
  assert.equal(low.status, 201);
  const lowId = low.data.item.id;
  await api('POST', '/api/warehouse/alerts/evaluate', { warehouse_id: ids.mainWh }, tokens.admin);
  const lowAlerts = await api('GET', `/api/warehouse/alerts?status=open&type=low_stock&warehouse_id=${ids.mainWh}`, undefined, tokens.admin);
  assert.equal(lowAlerts.status, 200);
  const lowAlert = lowAlerts.data.data.find((a) => a.item_id === lowId);
  assert.ok(lowAlert, 'low stock alert should be created');
  // Re-evaluating does not duplicate open alerts
  await api('POST', '/api/warehouse/alerts/evaluate', {}, tokens.admin);
  const dupCount = db.prepare("SELECT COUNT(*) AS c FROM inventory_alerts WHERE item_id = ? AND alert_type = 'low_stock' AND status = 'open'").get(lowId).c;
  assert.equal(dupCount, 1);

  // Alert delivered via existing communications template infrastructure
  const tpl = db.prepare("SELECT * FROM communication_templates WHERE key = 'inventory_alert'").get();
  assert.ok(tpl, 'inventory_alert template should exist');
  // Drain evaluate awaited microtasks so message_logs row is flushed
  await new Promise((r) => setTimeout(r, 150));
  const alertLog = db.prepare("SELECT * FROM message_logs WHERE template = 'inventory_alert' ORDER BY id DESC LIMIT 1").get();
  assert.ok(alertLog, 'alert notification should be logged through message_logs');
  assert.equal(alertLog.tenant_id, 1);

  const ack = await api('POST', `/api/warehouse/alerts/${lowAlert.id}/acknowledge`, {}, tokens.admin);
  assert.equal(ack.status, 200);
  assert.equal(ack.data.alert.status, 'acknowledged');
  assert.equal(ack.data.alert.acknowledged_by, db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id);

  // Issue last unit → out_of_stock alert, low_stock resolved
  assert.equal((await api('POST', '/api/warehouse/stock/issue', {
    warehouse_id: ids.mainWh, item_id: lowId, quantity: 1, reference_type: 'test',
  }, tokens.admin)).status, 201);
  const outAlerts = await api('GET', `/api/warehouse/alerts?status=open&type=out_of_stock&warehouse_id=${ids.mainWh}`, undefined, tokens.admin);
  assert.ok(outAlerts.data.data.some((a) => a.item_id === lowId));
  const resolved = await api('POST', `/api/warehouse/alerts/${lowAlert.id}/resolve`, {}, tokens.admin);
  assert.equal(resolved.status, 200);
  assert.equal(resolved.data.alert.status, 'resolved');
  // Tenant 2 cannot acknowledge tenant 1 alert
  assert.equal((await api('POST', `/api/warehouse/alerts/${lowAlert.id}/acknowledge`, {}, tenant2Token)).status, 404);

  // Dashboard aggregates (create one open draft PO so the metric is exercised)
  const openPo = await api('POST', '/api/warehouse/purchase-orders', {
    supplier_id: ids.supplier, warehouse_id: ids.mainWh,
    items: [{ item_id: ids.xferItem, quantity: 1, unit_cost: 5 }],
  }, tokens.admin);
  assert.equal(openPo.status, 201);
  const dash = await api('GET', '/api/warehouse/dashboard', undefined, tokens.admin);
  assert.equal(dash.status, 200);
  assert.ok(dash.data.warehouse_count >= 2);
  assert.ok(dash.data.sku_count >= 5);
  assert.ok(dash.data.stock_value_cents > 0);
  assert.ok(Array.isArray(dash.data.warehouse_valuation));
  assert.ok(dash.data.open_purchase_orders >= 1);
  assert.ok(dash.data.assigned_equipment >= 1);
  assert.ok(Array.isArray(dash.data.recent_movements));
  assert.ok(Array.isArray(dash.data.recent_alerts));
  const dash2 = await api('GET', '/api/warehouse/dashboard', undefined, tenant2Token);
  assert.equal(dash2.status, 200);
  assert.ok(dash2.data.sku_count >= 1);
  assert.equal(dash2.data.sku_count < 5, true, 'tenant 2 dashboard must not include tenant 1 items');

  // Reports
  const val = await api('GET', '/api/warehouse/reports/valuation', undefined, tokens.admin);
  assert.equal(val.status, 200);
  assert.ok(val.data.total_value_cents > 0);
  assert.ok(val.data.by_warehouse.length >= 2);
  assert.ok(val.data.by_category.length >= 1);
  const valWh = await api('GET', `/api/warehouse/reports/valuation?warehouse_id=${ids.mainWh}`, undefined, tokens.admin);
  assert.equal(valWh.status, 200);
  const mv = await api('GET', '/api/warehouse/reports/movement-summary', undefined, tokens.admin);
  assert.equal(mv.status, 200);
  assert.ok(mv.data.data.length >= 3);
  const lowRep = await api('GET', '/api/warehouse/reports/low-stock', undefined, tokens.admin);
  assert.equal(lowRep.status, 200);
  assert.ok(lowRep.data.total_reorder_value_cents >= 0);

  // Warehouse valuation & stock list
  const whVal = await api('GET', `/api/warehouse/warehouses/${ids.mainWh}/valuation`, undefined, tokens.admin);
  assert.equal(whVal.status, 200);
  assert.ok(whVal.data.by_category.length >= 1);
  const stock = await api('GET', `/api/warehouse/stock?warehouse_id=${ids.mainWh}&low_stock=true`, undefined, tokens.admin);
  assert.equal(stock.status, 200);
  assert.ok(stock.data.data.every((r) => r.quantity <= r.min_stock));

  // CSV exports
  const csv1 = await api('GET', '/api/warehouse/stock/export.csv', undefined, tokens.admin);
  assert.equal(csv1.status, 200);
  assert.match(csv1.headers.get('content-type'), /text\/csv/);
  assert.match(csv1.data, /warehouse,sku,name/);
  const csv2 = await api('GET', '/api/warehouse/movements/export.csv', undefined, tokens.admin);
  assert.equal(csv2.status, 200);
  assert.match(csv2.data, /timestamp,warehouse,sku/);

  // Audit trail for inventory actions
  const auditActions = db.prepare(`SELECT DISTINCT a.action FROM audit_logs a JOIN users u ON u.id = a.user_id
    WHERE u.tenant_id = 1 AND a.action LIKE 'inventory.%'`).all().map((r) => r.action);
  for (const expected of ['inventory.transfer.receive', 'inventory.assign', 'inventory.stock.receive', 'inventory.stock.issue',
    'inventory.transfer.create', 'inventory.transfer.approve', 'inventory.replace']) {
    assert.ok(auditActions.includes(expected), `missing audit action ${expected}`);
  }
  // Billing role can read but cannot mutate stock
  assert.equal((await api('GET', '/api/warehouse/dashboard', undefined, tokens.billing)).status, 200);
  assert.equal((await api('POST', '/api/warehouse/stock/adjust', {
    warehouse_id: ids.mainWh, item_id: lowId, quantity_change: 1, reason: 'nope',
  }, tokens.billing)).status, 403);
});

test('legacy /api/inventory routes remain compatible and stay in sync with the warehouse ledger', async () => {
  const created = await api('POST', '/api/inventory/items', {
    sku: 'LEG-CPE-1', name: 'Legacy CPE', category: 'ont', unit_price: 20, stock_qty: 2, min_stock: 1,
  }, tokens.admin);
  assert.equal(created.status, 201);
  const itemId = created.data.item.id;
  let stock = db.prepare('SELECT * FROM inventory_stock WHERE tenant_id = 1 AND item_id = ?').get(itemId);
  assert.equal(stock.quantity, 2);
  assert.equal(stock.warehouse_id, ids.mainWh);

  const updated = await api('PUT', `/api/inventory/items/${itemId}`, { stock_qty: 5, name: 'Legacy CPE v2' }, tokens.admin);
  assert.equal(updated.status, 200);
  assert.equal(updated.data.item.stock_qty, 5);
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE item_id = ?').get(itemId).quantity, 5);

  const assigned = await api('POST', '/api/inventory/assignments', {
    item_id: itemId, subscriber_id: subscriberId, serial_number: 'LEG-SN-1',
  }, tokens.admin);
  assert.equal(assigned.status, 201);
  assert.equal(db.prepare('SELECT stock_qty FROM inventory_items WHERE id = ?').get(itemId).stock_qty, 4);
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE item_id = ?').get(itemId).quantity, 4);
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE tenant_id = 1 AND serial_number = 'LEG-SN-1'").get().status, 'assigned');
  assert.equal((await api('POST', '/api/inventory/assignments', {
    item_id: itemId, subscriber_id: subscriberId, serial_number: 'LEG-SN-1',
  }, tokens.admin)).status, 409);
  const returned = await api('POST', `/api/inventory/assignments/${assigned.data.assignment.id}/return`, {}, tokens.admin);
  assert.equal(returned.status, 200);
  assert.equal(db.prepare('SELECT stock_qty FROM inventory_items WHERE id = ?').get(itemId).stock_qty, 5);
  assert.equal(db.prepare('SELECT quantity FROM inventory_stock WHERE item_id = ?').get(itemId).quantity, 5);
  assert.equal(db.prepare("SELECT status FROM inventory_serials WHERE tenant_id = 1 AND serial_number = 'LEG-SN-1'").get().status, 'available');
  // Existing response shape & export still work
  const summary = await api('GET', '/api/inventory/summary', undefined, tokens.admin);
  assert.equal(summary.status, 200);
  assert.ok(summary.data.sku_count >= 1);
  assert.equal((await api('GET', '/api/inventory/export.csv', undefined, tokens.admin)).status, 200);
  // Old endpoint rejects writes from roles without permission
  assert.equal((await api('POST', '/api/inventory/items', { sku: 'X', name: 'X' }, tokens.billing)).status, 403);
});
