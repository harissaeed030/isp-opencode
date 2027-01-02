import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, moneyVal, paginate, csvResponse } from '../lib/http.js';
import { tenantWhere } from '../services/tenancy.js';

export const inventoryRouter = Router();
const CATEGORY = ['ont', 'router', 'switch', 'cable', 'adapter', 'sim', 'other'];

inventoryRouter.get('/summary', asyncHandler((req, res) => {
  const t = req.tenantId;
  const items = db.prepare(`SELECT COUNT(*) AS sku_count, COALESCE(SUM(stock_qty),0) AS units_in_stock,
      COALESCE(SUM(stock_qty * unit_price_cents),0) AS stock_value_cents
    FROM inventory_items WHERE ${tenantWhere(t)}`).get(t);
  const lowStock = db.prepare(`SELECT COUNT(*) AS c FROM inventory_items
    WHERE ${tenantWhere(t)} AND stock_qty <= min_stock`).get(t).c;
  const assigned = db.prepare(`SELECT COUNT(*) AS c FROM asset_assignments
    WHERE ${tenantWhere(t)} AND status = 'assigned'`).get(t).c;
  res.json({ ...items, low_stock: lowStock, assigned_assets: assigned });
}));

inventoryRouter.get('/items', asyncHandler((req, res) => {
  const t = req.tenantId;
  const { page, limit, offset } = paginate(req, 50);
  const conditions = [tenantWhere(t, 'i')]; const params = [t];
  if (req.query.search) { conditions.push('(i.name LIKE ? OR i.sku LIKE ? OR i.model LIKE ?)'); const q = `%${req.query.search}%`; params.push(q, q, q); }
  if (req.query.low_stock === 'true') conditions.push('i.stock_qty <= i.min_stock');
  const where = `WHERE ${conditions.join(' AND ')}`;
  const data = db.prepare(`SELECT i.*, (SELECT COUNT(*) FROM asset_assignments a WHERE a.item_id = i.id AND a.status = 'assigned') AS assigned_count
    FROM inventory_items i ${where} ORDER BY i.id LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventory_items i ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

inventoryRouter.post('/items', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const t = req.tenantId;
  const sku = strVal(req.body.sku, 'sku', { max: 60, required: true });
  const name = strVal(req.body.name, 'name', { max: 160, required: true });
  const category = enumVal(req.body.category, CATEGORY, 'category', 'ont');
  const ts = now();
  try {
    const r = db.prepare(`INSERT INTO inventory_items
      (tenant_id, sku, name, category, manufacturer, model, unit_price_cents, stock_qty, min_stock, location, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      t, sku, name, category, strVal(req.body.manufacturer, 'manufacturer', { max: 100 }),
      strVal(req.body.model, 'model', { max: 100 }), moneyVal(req.body.unit_price, 'unit_price'),
      intVal(req.body.stock_qty, 'stock_qty', { min: 0, def: 0 }),
      intVal(req.body.min_stock, 'min_stock', { min: 0, def: 5 }),
      strVal(req.body.location, 'location', { max: 100 }), strVal(req.body.notes, 'notes', { max: 1000 }), ts, ts
    );
    const id = Number(r.lastInsertRowid);
    audit(req.user.id, 'inventory.item.create', 'inventory_item', id, { sku }, req.ip, t);
    res.status(201).json({ item: db.prepare(`SELECT * FROM inventory_items WHERE id = ? AND ${tenantWhere(t)}`).get(id, t) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'SKU already exists');
    throw e;
  }
}));

inventoryRouter.put('/items/:id', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const t = req.tenantId;
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT * FROM inventory_items WHERE id = ? AND ${tenantWhere(t)}`).get(id, t);
  if (!existing) fail(404, 'Item not found');
  db.prepare(`UPDATE inventory_items SET sku=?, name=?, category=?, manufacturer=?, model=?, unit_price_cents=?,
    stock_qty=?, min_stock=?, location=?, notes=?, updated_at=? WHERE id=? AND ${tenantWhere(t)}`).run(
    strVal(req.body.sku, 'sku', { max: 60, required: true }) || existing.sku,
    strVal(req.body.name, 'name', { max: 160, required: true }) || existing.name,
    enumVal(req.body.category, CATEGORY, 'category', existing.category),
    req.body.manufacturer !== undefined ? strVal(req.body.manufacturer, 'manufacturer', { max: 100 }) : existing.manufacturer,
    req.body.model !== undefined ? strVal(req.body.model, 'model', { max: 100 }) : existing.model,
    req.body.unit_price !== undefined ? moneyVal(req.body.unit_price, 'unit_price') : existing.unit_price_cents,
    req.body.stock_qty !== undefined ? intVal(req.body.stock_qty, 'stock_qty', { min: 0 }) : existing.stock_qty,
    req.body.min_stock !== undefined ? intVal(req.body.min_stock, 'min_stock', { min: 0 }) : existing.min_stock,
    req.body.location !== undefined ? strVal(req.body.location, 'location', { max: 100 }) : existing.location,
    req.body.notes !== undefined ? strVal(req.body.notes, 'notes', { max: 1000 }) : existing.notes,
    now(), id, t
  );
  audit(req.user.id, 'inventory.item.update', 'inventory_item', id, {}, req.ip, t);
  res.json({ item: db.prepare(`SELECT * FROM inventory_items WHERE id = ? AND ${tenantWhere(t)}`).get(id, t) });
}));

inventoryRouter.delete('/items/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const t = req.tenantId;
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare(`SELECT id FROM inventory_items WHERE id = ? AND ${tenantWhere(t)}`).get(id, t)) fail(404, 'Item not found');
  db.prepare(`DELETE FROM inventory_items WHERE id = ? AND ${tenantWhere(t)}`).run(id, t);
  audit(req.user.id, 'inventory.item.delete', 'inventory_item', id, {}, req.ip, t);
  res.json({ ok: true });
}));

inventoryRouter.get('/assignments', asyncHandler((req, res) => {
  const t = req.tenantId;
  const { page, limit, offset } = paginate(req, 50);
  const cond = [tenantWhere(t, 'a')]; const params = [t];
  if (req.query.subscriber_id) { cond.push('a.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.status) { cond.push('a.status = ?'); params.push(enumVal(req.query.status, ['assigned', 'returned'], 'status')); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT a.*, i.sku, i.name AS item_name, i.category, s.account_no, s.full_name
    FROM asset_assignments a JOIN inventory_items i ON i.id = a.item_id JOIN subscribers s ON s.id = a.subscriber_id
    ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM asset_assignments a ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

inventoryRouter.post('/assignments', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const t = req.tenantId;
  const itemId = intVal(req.body.item_id, 'item_id', { min: 1, required: true });
  const subscriberId = intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true });
  const serial = strVal(req.body.serial_number, 'serial_number', { max: 100, required: true });
  const item = db.prepare(`SELECT * FROM inventory_items WHERE id = ? AND ${tenantWhere(t)}`).get(itemId, t);
  if (!item) fail(404, 'Inventory item not found');
  if (!db.prepare(`SELECT id FROM subscribers WHERE id = ? AND ${tenantWhere(t)}`).get(subscriberId, t)) fail(404, 'Subscriber not found');
  if (item.stock_qty < 1) fail(400, 'Item is out of stock');
  if (db.prepare("SELECT id FROM asset_assignments WHERE serial_number = ? AND status = 'assigned'").get(serial))
    fail(409, 'Serial number is already assigned');
  const ts = now();
  const r = db.prepare(`INSERT INTO asset_assignments (tenant_id, item_id, subscriber_id, serial_number, status, assigned_at, notes)
    VALUES (?, ?, ?, ?, 'assigned', ?, ?)`).run(t, itemId, subscriberId, serial, ts, strVal(req.body.notes, 'notes', { max: 1000 }));
  db.prepare(`UPDATE inventory_items SET stock_qty = stock_qty - 1, updated_at = ? WHERE id = ? AND ${tenantWhere(t)}`).run(ts, itemId, t);
  audit(req.user.id, 'inventory.assign', 'asset', Number(r.lastInsertRowid), { item_id: itemId, subscriber_id: subscriberId, serial }, req.ip, t);
  res.status(201).json({ assignment: db.prepare(`SELECT * FROM asset_assignments WHERE id = ? AND ${tenantWhere(t)}`).get(Number(r.lastInsertRowid), t) });
}));

inventoryRouter.post('/assignments/:id/return', requireRoles('admin', 'technician', 'support'), asyncHandler((req, res) => {
  const t = req.tenantId;
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const a = db.prepare(`SELECT * FROM asset_assignments WHERE id = ? AND status = 'assigned' AND ${tenantWhere(t)}`).get(id, t);
  if (!a) fail(404, 'Active assignment not found');
  const ts = now();
  db.prepare(`UPDATE asset_assignments SET status = 'returned', returned_at = ? WHERE id = ? AND ${tenantWhere(t)}`).run(ts, id, t);
  db.prepare(`UPDATE inventory_items SET stock_qty = stock_qty + 1, updated_at = ? WHERE id = ? AND ${tenantWhere(t)}`).run(ts, a.item_id, t);
  audit(req.user.id, 'inventory.return', 'asset', id, { item_id: a.item_id }, req.ip, t);
  res.json({ ok: true });
}));

inventoryRouter.get('/export.csv', asyncHandler((req, res) => {
  const t = req.tenantId;
  const rows = db.prepare(`SELECT * FROM inventory_items WHERE ${tenantWhere(t)} ORDER BY id`).all(t);
  csvResponse(res, 'inventory.csv',
    ['sku', 'name', 'category', 'manufacturer', 'model', 'stock_qty', 'min_stock', 'unit_price', 'location'],
    rows.map((r) => [r.sku, r.name, r.category, r.manufacturer, r.model, r.stock_qty, r.min_stock, (r.unit_price_cents / 100).toFixed(2), r.location]));
}));
