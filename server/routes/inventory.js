import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, moneyVal, paginate, csvResponse } from '../lib/http.js';
import {
  withTx, ensureDefaultWarehouse, ensureStockRow, applyStockDelta, registerReceivedSerial, recordMovement,
} from '../services/warehouse.js';

/**
 * Legacy inventory & CPE API (preserved for backward compatibility).
 * Phase 14.5: every operation is tenant-scoped and mirrored into the
 * multi-warehouse stock ledger / serial registry so both APIs stay consistent.
 */
export const inventoryRouter = Router();
const CATEGORY = ['ont', 'router', 'switch', 'cable', 'adapter', 'sim', 'other'];

const tenantOf = (req) => req.tenantId || req.user?.tenant_id || 1;

function itemWarehouse(req, item) {
  if (item.default_warehouse_id) {
    const wh = db.prepare('SELECT * FROM warehouses WHERE id = ? AND tenant_id = ?').get(item.default_warehouse_id, tenantOf(req));
    if (wh) return wh;
  }
  return ensureDefaultWarehouse(tenantOf(req));
}

inventoryRouter.get('/summary', asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const items = db.prepare(`SELECT COUNT(*) AS sku_count, COALESCE(SUM(stock_qty),0) AS units_in_stock,
      COALESCE(SUM(stock_qty * unit_price_cents),0) AS stock_value_cents FROM inventory_items WHERE tenant_id = ?`).get(tenantId);
  const lowStock = db.prepare('SELECT COUNT(*) AS c FROM inventory_items WHERE tenant_id = ? AND stock_qty <= min_stock').get(tenantId).c;
  const assigned = db.prepare("SELECT COUNT(*) AS c FROM asset_assignments WHERE tenant_id = ? AND status = 'assigned'").get(tenantId).c;
  res.json({ ...items, low_stock: lowStock, assigned_assets: assigned });
}));

inventoryRouter.get('/items', asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const { page, limit, offset } = paginate(req, 50);
  const conditions = ['i.tenant_id = ?']; const params = [tenantId];
  if (req.query.search) { conditions.push('(i.name LIKE ? OR i.sku LIKE ? OR i.model LIKE ?)'); const q = `%${req.query.search}%`; params.push(q, q, q); }
  if (req.query.low_stock === 'true') conditions.push('i.stock_qty <= i.min_stock');
  const where = `WHERE ${conditions.join(' AND ')}`;
  const data = db.prepare(`SELECT i.*, (SELECT COUNT(*) FROM asset_assignments a WHERE a.item_id = i.id AND a.status = 'assigned') AS assigned_count
    FROM inventory_items i ${where} ORDER BY i.id LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventory_items i ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

inventoryRouter.post('/items', requireRoles('admin', 'super_admin', 'technician', 'support'), asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const sku = strVal(req.body.sku, 'sku', { max: 60, required: true });
  const name = strVal(req.body.name, 'name', { max: 160, required: true });
  const category = enumVal(req.body.category, CATEGORY, 'category', 'ont');
  const stockQty = intVal(req.body.stock_qty, 'stock_qty', { min: 0, def: 0 });
  const unitPrice = moneyVal(req.body.unit_price, 'unit_price');
  const ts = now();
  let id;
  try {
    id = withTx(() => {
      if (db.prepare('SELECT id FROM inventory_items WHERE sku = ?').get(sku)) fail(409, 'SKU already exists');
      const wh = ensureDefaultWarehouse(tenantId);
      const r = db.prepare(`INSERT INTO inventory_items
        (tenant_id, sku, name, category, manufacturer, model, unit_price_cents, stock_qty, min_stock, location, notes,
         default_warehouse_id, cost_cents, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`).run(
        tenantId, sku, name, category, strVal(req.body.manufacturer, 'manufacturer', { max: 100 }),
        strVal(req.body.model, 'model', { max: 100 }), unitPrice,
        intVal(req.body.min_stock, 'min_stock', { min: 0, def: 5 }),
        strVal(req.body.location, 'location', { max: 100 }), strVal(req.body.notes, 'notes', { max: 1000 }),
        wh.id, unitPrice, ts, ts
      );
      const itemId = Number(r.lastInsertRowid);
      ensureStockRow(tenantId, wh.id, itemId, ts);
      if (stockQty > 0) {
        db.prepare('UPDATE inventory_stock SET quantity = ?, avg_cost_cents = ?, updated_at = ? WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
          .run(stockQty, unitPrice, ts, tenantId, wh.id, itemId);
        db.prepare('UPDATE inventory_items SET stock_qty = ?, updated_at = ? WHERE id = ?').run(stockQty, ts, itemId);
        recordMovement({ tenantId, warehouseId: wh.id, itemId, type: 'opening', qtyChange: stockQty, qtyAfter: stockQty,
          unitCost: unitPrice, refType: 'item_create', refId: String(itemId), notes: 'Opening stock (legacy catalog)', userId: req.user.id });
      }
      return itemId;
    });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'SKU already exists');
    throw e;
  }
  audit(req.user.id, 'inventory.item.create', 'inventory_item', id, { sku }, req.ip);
  res.status(201).json({ item: db.prepare('SELECT * FROM inventory_items WHERE id = ? AND tenant_id = ?').get(id, tenantId) });
}));

inventoryRouter.put('/items/:id', requireRoles('admin', 'super_admin', 'technician', 'support'), asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND tenant_id = ?').get(id, tenantId);
  if (!existing) fail(404, 'Item not found');
  const newStock = req.body.stock_qty !== undefined ? intVal(req.body.stock_qty, 'stock_qty', { min: 0 }) : existing.stock_qty;
  const delta = newStock - existing.stock_qty;
  try {
    withTx(() => {
      db.prepare(`UPDATE inventory_items SET sku=?, name=?, category=?, manufacturer=?, model=?, unit_price_cents=?,
        min_stock=?, location=?, notes=?, updated_at=? WHERE id=? AND tenant_id=?`).run(
        req.body.sku !== undefined ? strVal(req.body.sku, 'sku', { max: 60, required: true }) : existing.sku,
        req.body.name !== undefined ? strVal(req.body.name, 'name', { max: 160, required: true }) : existing.name,
        enumVal(req.body.category, CATEGORY, 'category', existing.category),
        req.body.manufacturer !== undefined ? strVal(req.body.manufacturer, 'manufacturer', { max: 100 }) : existing.manufacturer,
        req.body.model !== undefined ? strVal(req.body.model, 'model', { max: 100 }) : existing.model,
        req.body.unit_price !== undefined ? moneyVal(req.body.unit_price, 'unit_price') : existing.unit_price_cents,
        req.body.min_stock !== undefined ? intVal(req.body.min_stock, 'min_stock', { min: 0 }) : existing.min_stock,
        req.body.location !== undefined ? strVal(req.body.location, 'location', { max: 100 }) : existing.location,
        req.body.notes !== undefined ? strVal(req.body.notes, 'notes', { max: 1000 }) : existing.notes,
        now(), id, tenantId
      );
      if (delta !== 0) {
        const wh = itemWarehouse(req, existing);
        ensureStockRow(tenantId, wh.id, id);
        applyStockDelta({ tenantId, warehouseId: wh.id, itemId: id, delta,
          movementType: 'adjustment', refType: 'legacy_item_update', notes: 'Legacy catalog stock update', userId: req.user.id });
      }
    });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'SKU already exists');
    throw e;
  }
  audit(req.user.id, 'inventory.item.update', 'inventory_item', id, {}, req.ip);
  res.json({ item: db.prepare('SELECT * FROM inventory_items WHERE id = ? AND tenant_id = ?').get(id, tenantId) });
}));

inventoryRouter.delete('/items/:id', requireRoles('admin', 'super_admin'), asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare('SELECT id FROM inventory_items WHERE id = ? AND tenant_id = ?').get(id, tenantId)) fail(404, 'Item not found');
  const used = db.prepare(`SELECT (SELECT COUNT(*) FROM asset_assignments WHERE item_id = ? AND tenant_id = ?) +
    (SELECT COUNT(*) FROM inventory_serials WHERE item_id = ? AND tenant_id = ?) +
    (SELECT COUNT(*) FROM inventory_movements WHERE item_id = ? AND tenant_id = ?) AS c`)
    .get(id, tenantId, id, tenantId, id, tenantId).c;
  if (used > 0) fail(409, 'Item has assignments or stock history; deactivate it instead');
  const stock = db.prepare('SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_stock WHERE item_id = ? AND tenant_id = ?').get(id, tenantId).q;
  if (stock > 0) fail(409, 'Item still has stock');
  db.prepare('DELETE FROM inventory_items WHERE id = ? AND tenant_id = ?').run(id, tenantId);
  audit(req.user.id, 'inventory.item.delete', 'inventory_item', id, {}, req.ip);
  res.json({ ok: true });
}));

inventoryRouter.get('/assignments', asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['a.tenant_id = ?']; const params = [tenantId];
  if (req.query.subscriber_id) { cond.push('a.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.status) { cond.push('a.status = ?'); params.push(enumVal(req.query.status, ['assigned', 'returned', 'replaced'], 'status')); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT a.*, i.sku, i.name AS item_name, i.category, s.account_no, s.full_name
    FROM asset_assignments a JOIN inventory_items i ON i.id = a.item_id JOIN subscribers s ON s.id = a.subscriber_id
    ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM asset_assignments a ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

inventoryRouter.post('/assignments', requireRoles('admin', 'super_admin', 'technician', 'support'), asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const itemId = intVal(req.body.item_id, 'item_id', { min: 1, required: true });
  const subscriberId = intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true });
  const serial = strVal(req.body.serial_number, 'serial_number', { max: 100, required: true });
  const item = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND tenant_id = ?').get(itemId, tenantId);
  if (!item) fail(404, 'Inventory item not found');
  if (!db.prepare('SELECT id FROM subscribers WHERE id = ? AND tenant_id = ?').get(subscriberId, tenantId)) fail(404, 'Subscriber not found');
  const wh = itemWarehouse(req, item);
  const ts = now();
  let assignmentId;
  try {
    assignmentId = withTx(() => {
      if (db.prepare("SELECT id FROM asset_assignments WHERE tenant_id = ? AND serial_number = ? AND status = 'assigned'").get(tenantId, serial)) {
        fail(409, 'Serial number is already assigned');
      }
      const stock = db.prepare('SELECT * FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?').get(tenantId, wh.id, itemId);
      if (!stock || stock.quantity - stock.reserved_qty < 1) fail(400, 'Item is out of stock');
      const reg = db.prepare('SELECT * FROM inventory_serials WHERE tenant_id = ? AND serial_number = ?').get(tenantId, serial);
      if (reg && reg.item_id !== itemId) fail(409, 'Serial number belongs to a different item');
      if (reg && reg.status !== 'available') fail(409, 'Serial number is not available');
      const r = db.prepare(`INSERT INTO asset_assignments
        (tenant_id, item_id, subscriber_id, warehouse_id, serial_number, status, assigned_at, notes)
        VALUES (?, ?, ?, ?, ?, 'assigned', ?, ?)`)
        .run(tenantId, itemId, subscriberId, wh.id, serial, ts, strVal(req.body.notes, 'notes', { max: 1000 }));
      const aid = Number(r.lastInsertRowid);
      if (reg) {
        db.prepare("UPDATE inventory_serials SET status = 'assigned', assignment_id = ?, warehouse_id = ?, updated_at = ? WHERE id = ?")
          .run(aid, wh.id, ts, reg.id);
      } else {
        registerReceivedSerial({ tenantId, itemId, warehouseId: wh.id, serialNumber: serial,
          purchaseCostCents: item.cost_cents || 0, status: 'assigned' });
        db.prepare('UPDATE inventory_serials SET assignment_id = ? WHERE tenant_id = ? AND serial_number = ?').run(aid, tenantId, serial);
      }
      applyStockDelta({ tenantId, warehouseId: wh.id, itemId, delta: -1, movementType: 'assignment_out',
        refType: 'asset_assignment', refId: String(aid), notes: `Assigned ${serial} to subscriber #${subscriberId}`, userId: req.user.id });
      return aid;
    });
  } catch (e) {
    if (e.status) throw e;
    throw e;
  }
  audit(req.user.id, 'inventory.assign', 'asset', assignmentId, { item_id: itemId, subscriber_id: subscriberId, serial }, req.ip);
  res.status(201).json({ assignment: db.prepare('SELECT * FROM asset_assignments WHERE id = ?').get(assignmentId) });
}));

inventoryRouter.post('/assignments/:id/return', requireRoles('admin', 'super_admin', 'technician', 'support'), asyncHandler((req, res) => {
  const tenantId = tenantOf(req);
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const a = db.prepare("SELECT * FROM asset_assignments WHERE id = ? AND tenant_id = ? AND status = 'assigned'").get(id, tenantId);
  if (!a) fail(404, 'Active assignment not found');
  const item = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND tenant_id = ?').get(a.item_id, tenantId);
  if (!item) fail(404, 'Inventory item not found');
  const ts = now();
  withTx(() => {
    const wh = (a.warehouse_id && db.prepare('SELECT * FROM warehouses WHERE id = ? AND tenant_id = ?').get(a.warehouse_id, tenantId))
      || itemWarehouse(req, item);
    ensureStockRow(tenantId, wh.id, a.item_id, ts);
    applyStockDelta({ tenantId, warehouseId: wh.id, itemId: a.item_id, delta: 1, movementType: 'assignment_return',
      refType: 'asset_assignment', refId: String(id), notes: `Returned ${a.serial_number}`, userId: req.user.id });
    db.prepare("UPDATE asset_assignments SET status = 'returned', returned_at = ?, return_condition = 'good', warehouse_id = COALESCE(warehouse_id, ?) WHERE id = ?")
      .run(ts, wh.id, id);
    db.prepare("UPDATE inventory_serials SET status = 'available', assignment_id = NULL, warehouse_id = ?, updated_at = ? WHERE tenant_id = ? AND assignment_id = ?")
      .run(wh.id, ts, tenantId, id);
  });
  audit(req.user.id, 'inventory.return', 'asset', id, { item_id: a.item_id }, req.ip);
  res.json({ ok: true });
}));

inventoryRouter.get('/export.csv', asyncHandler((req, res) => {
  const rows = db.prepare('SELECT * FROM inventory_items WHERE tenant_id = ? ORDER BY id').all(tenantOf(req));
  csvResponse(res, 'inventory.csv',
    ['sku', 'name', 'category', 'manufacturer', 'model', 'stock_qty', 'min_stock', 'unit_price', 'location'],
    rows.map((r) => [r.sku, r.name, r.category, r.manufacturer, r.model, r.stock_qty, r.min_stock, (r.unit_price_cents / 100).toFixed(2), r.location]));
}));
