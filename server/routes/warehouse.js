import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, boolVal, moneyVal, paginate } from '../lib/http.js';
import {
  WAREHOUSE_TYPES, MANAGER_ROLES, STOCK_WRITE_ROLES, READ_ROLES, withTx, getDefaultWarehouse,
  requireAccessibleWarehouse, requireWarehouse, scopeWarehouses, assignedWarehouseIds,
  getItem, ensureStockRow, recordMovement, syncItemTotalStock, evaluateStockAlerts, checkWarehouseNotInUse,
} from '../services/warehouse.js';

export const warehouseRouter = Router();
const manage = requireRoles(...MANAGER_ROLES);
const write = requireRoles(...STOCK_WRITE_ROLES);
const read = requireRoles(...READ_ROLES);
const ITEM_CATEGORIES = ['ont', 'router', 'switch', 'cable', 'adapter', 'sim', 'other'];

/* ------------------------------- Warehouses ------------------------------ */

function warehouseStats(tenantId, warehouseId) {
  return db.prepare(`SELECT COUNT(*) AS sku_count, COALESCE(SUM(quantity),0) AS units,
      COALESCE(SUM(quantity * avg_cost_cents),0) AS stock_value_cents,
      COALESCE(SUM(reserved_qty),0) AS reserved_units, COALESCE(SUM(damaged_qty + defective_qty),0) AS damaged_units,
      COALESCE(SUM(in_transit_qty),0) AS in_transit_units
    FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ?`).get(tenantId, warehouseId);
}

function warehouseRow(tenantId, wh) {
  return {
    ...wh,
    ...warehouseStats(tenantId, wh.id),
    users_count: db.prepare('SELECT COUNT(*) AS c FROM warehouse_users WHERE tenant_id = ? AND warehouse_id = ?').get(tenantId, wh.id).c,
    manager_name: wh.manager_id
      ? db.prepare('SELECT full_name FROM users WHERE id = ? AND tenant_id = ?').get(wh.manager_id, tenantId)?.full_name || null
      : null,
  };
}

warehouseRouter.get('/warehouses', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['w.tenant_id = ?'];
  const params = [req.tenantId];
  const sc = scopeWarehouses(req, 'w');
  if (sc.sql) { cond.push(sc.sql.replace(/^ AND /, '')); params.push(...sc.params); }
  if (req.query.search) {
    cond.push('(w.name LIKE ? OR w.code LIKE ? OR w.city LIKE ?)');
    const q = `%${req.query.search}%`; params.push(q, q, q);
  }
  if (req.query.type) { cond.push('w.type = ?'); params.push(enumVal(req.query.type, WAREHOUSE_TYPES, 'type')); }
  if (req.query.active !== undefined && req.query.active !== '') { cond.push('w.active = ?'); params.push(boolVal(req.query.active, 1)); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const rows = db.prepare(`SELECT w.* FROM warehouses w ${where} ORDER BY w.is_default DESC, w.id LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM warehouses w ${where}`).get(...params).c;
  res.json({
    data: rows.map((w) => warehouseRow(req.tenantId, w)),
    total, page, limit, pages: Math.ceil(total / limit),
    allowed_warehouse_ids: [...(assignedWarehouseIds(req.user) || [])],
  });
}));

warehouseRouter.post('/warehouses', manage, asyncHandler((req, res) => {
  const code = strVal(req.body.code, 'code', { max: 20, required: true }).toUpperCase();
  if (!/^[A-Z0-9_-]{2,20}$/.test(code)) fail(400, 'code must be 2-20 characters (letters, numbers, _ or -)');
  const name = strVal(req.body.name, 'name', { max: 120, required: true });
  const type = enumVal(req.body.type, WAREHOUSE_TYPES, 'type', 'branch');
  const managerId = req.body.manager_id ? intVal(req.body.manager_id, 'manager_id', { min: 1 }) : null;
  if (managerId && !db.prepare('SELECT id FROM users WHERE id = ? AND tenant_id = ?').get(managerId, req.tenantId)) {
    fail(400, 'Manager must be a user of this organization');
  }
  const ts = now();
  const result = withTx(() => {
    if (db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? AND code = ?').get(req.tenantId, code)) {
      fail(409, 'Warehouse code already exists in this organization');
    }
    const existingDefault = db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? AND is_default = 1').get(req.tenantId);
    const makeDefault = boolVal(req.body.is_default, 0) || !existingDefault ? 1 : 0;
    if (makeDefault) db.prepare('UPDATE warehouses SET is_default = 0 WHERE tenant_id = ?').run(req.tenantId);
    const r = db.prepare(`INSERT INTO warehouses
      (tenant_id, code, name, type, address, city, phone, manager_id, is_default, active, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(
      req.tenantId, code, name, type,
      strVal(req.body.address, 'address', { max: 300 }), strVal(req.body.city, 'city', { max: 100 }),
      strVal(req.body.phone, 'phone', { max: 40 }), managerId, makeDefault,
      strVal(req.body.notes, 'notes', { max: 1000 }), ts, ts);
    const id = Number(r.lastInsertRowid);
    if (managerId) {
      db.prepare(`INSERT INTO warehouse_users (tenant_id, warehouse_id, user_id, role, created_at)
        VALUES (?, ?, ?, 'manager', ?) ON CONFLICT(warehouse_id, user_id) DO UPDATE SET role = 'manager'`).run(req.tenantId, id, managerId, ts);
    }
    return id;
  });
  audit(req.user.id, 'warehouse.create', 'warehouse', result, { code, name, type }, req.ip);
  res.status(201).json({ warehouse: warehouseRow(req.tenantId, requireWarehouse(req.tenantId, result)) });
}));

warehouseRouter.get('/warehouses/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const wh = requireAccessibleWarehouse(req, id);
  const users = db.prepare(`SELECT wu.id, wu.user_id, wu.role, wu.created_at, u.username, u.full_name, u.email, u.role AS user_role
    FROM warehouse_users wu JOIN users u ON u.id = wu.user_id AND u.tenant_id = wu.tenant_id
    WHERE wu.tenant_id = ? AND wu.warehouse_id = ? ORDER BY wu.id`).all(req.tenantId, id);
  res.json({ warehouse: { ...warehouseRow(req.tenantId, wh), users } });
}));

warehouseRouter.put('/warehouses/:id', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = requireWarehouse(req.tenantId, id);
  const code = req.body.code !== undefined ? strVal(req.body.code, 'code', { max: 20, required: true }).toUpperCase() : existing.code;
  if (!/^[A-Z0-9_-]{2,20}$/.test(code)) fail(400, 'code must be 2-20 characters (letters, numbers, _ or -)');
  const name = req.body.name !== undefined ? strVal(req.body.name, 'name', { max: 120, required: true }) : existing.name;
  const type = enumVal(req.body.type, WAREHOUSE_TYPES, 'type', existing.type);
  const active = req.body.active !== undefined ? boolVal(req.body.active, existing.active) : existing.active;
  const isDefault = req.body.is_default !== undefined ? boolVal(req.body.is_default, existing.is_default) : existing.is_default;
  if (!active && existing.is_default) fail(400, 'Default warehouse cannot be deactivated');
  if (!active && isDefault) fail(400, 'Default warehouse cannot be deactivated');
  const managerId = req.body.manager_id !== undefined
    ? (req.body.manager_id ? intVal(req.body.manager_id, 'manager_id', { min: 1 }) : null)
    : existing.manager_id;
  if (managerId && !db.prepare('SELECT id FROM users WHERE id = ? AND tenant_id = ?').get(managerId, req.tenantId)) {
    fail(400, 'Manager must be a user of this organization');
  }
  withTx(() => {
    const clash = db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? AND code = ? AND id != ?').get(req.tenantId, code, id);
    if (clash) fail(409, 'Warehouse code already exists in this organization');
    if (isDefault) db.prepare('UPDATE warehouses SET is_default = 0 WHERE tenant_id = ? AND id != ?').run(req.tenantId, id);
    db.prepare(`UPDATE warehouses SET code=?, name=?, type=?, address=?, city=?, phone=?, manager_id=?, is_default=?, active=?, notes=?, updated_at=? WHERE id=? AND tenant_id=?`)
      .run(code, name, type,
        req.body.address !== undefined ? strVal(req.body.address, 'address', { max: 300 }) : existing.address,
        req.body.city !== undefined ? strVal(req.body.city, 'city', { max: 100 }) : existing.city,
        req.body.phone !== undefined ? strVal(req.body.phone, 'phone', { max: 40 }) : existing.phone,
        managerId, isDefault, active,
        req.body.notes !== undefined ? strVal(req.body.notes, 'notes', { max: 1000 }) : existing.notes,
        now(), id, req.tenantId);
    if (managerId && req.body.manager_id !== undefined) {
      db.prepare(`INSERT INTO warehouse_users (tenant_id, warehouse_id, user_id, role, created_at) VALUES (?, ?, ?, 'manager', ?)
        ON CONFLICT(warehouse_id, user_id) DO UPDATE SET role = 'manager'`).run(req.tenantId, id, managerId, now());
    }
  });
  audit(req.user.id, 'warehouse.update', 'warehouse', id, { code, name, active: Boolean(active) }, req.ip);
  res.json({ warehouse: warehouseRow(req.tenantId, requireWarehouse(req.tenantId, id)) });
}));

warehouseRouter.delete('/warehouses/:id', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const wh = requireWarehouse(req.tenantId, id);
  if (wh.is_default) fail(400, 'Default warehouse cannot be deleted');
  checkWarehouseNotInUse(req.tenantId, id);
  db.prepare('DELETE FROM warehouses WHERE id = ? AND tenant_id = ?').run(id, req.tenantId);
  audit(req.user.id, 'warehouse.delete', 'warehouse', id, { code: wh.code }, req.ip);
  res.json({ ok: true });
}));

warehouseRouter.get('/warehouses/:id/users', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  requireAccessibleWarehouse(req, id);
  const data = db.prepare(`SELECT wu.id, wu.user_id, wu.role, wu.created_at, u.username, u.full_name, u.email, u.role AS user_role
    FROM warehouse_users wu JOIN users u ON u.id = wu.user_id AND u.tenant_id = wu.tenant_id
    WHERE wu.tenant_id = ? AND wu.warehouse_id = ? ORDER BY wu.id`).all(req.tenantId, id);
  res.json({ data });
}));

warehouseRouter.post('/warehouses/:id/users', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  requireWarehouse(req.tenantId, id);
  const userId = intVal(req.body.user_id, 'user_id', { min: 1, required: true });
  const role = enumVal(req.body.role, ['manager', 'staff', 'viewer'], 'role', 'staff');
  const user = db.prepare('SELECT id, username, full_name, email, role, active FROM users WHERE id = ? AND tenant_id = ?').get(userId, req.tenantId);
  if (!user) fail(404, 'User not found in this organization');
  if (!user.active) fail(400, 'Cannot assign an inactive user');
  db.prepare(`INSERT INTO warehouse_users (tenant_id, warehouse_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(warehouse_id, user_id) DO UPDATE SET role = excluded.role`).run(req.tenantId, id, userId, role, now());
  audit(req.user.id, 'warehouse.user.assign', 'warehouse', id, { user_id: userId, role }, req.ip);
  res.status(201).json({ data: db.prepare('SELECT * FROM warehouse_users WHERE warehouse_id = ? AND user_id = ?').get(id, userId) });
}));

warehouseRouter.delete('/warehouses/:id/users/:userId', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const userId = intVal(req.params.userId, 'userId', { min: 1, required: true });
  requireWarehouse(req.tenantId, id);
  const row = db.prepare('SELECT * FROM warehouse_users WHERE tenant_id = ? AND warehouse_id = ? AND user_id = ?').get(req.tenantId, id, userId);
  if (!row) fail(404, 'Warehouse assignment not found');
  db.prepare('DELETE FROM warehouse_users WHERE id = ?').run(row.id);
  db.prepare('UPDATE warehouses SET manager_id = NULL WHERE id = ? AND manager_id = ?').run(id, userId);
  audit(req.user.id, 'warehouse.user.remove', 'warehouse', id, { user_id: userId }, req.ip);
  res.json({ ok: true });
}));

warehouseRouter.get('/warehouses/:id/valuation', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  requireAccessibleWarehouse(req, id);
  const stats = warehouseStats(req.tenantId, id);
  const by_category = db.prepare(`SELECT c.name AS category, COUNT(DISTINCT s.item_id) AS skus, COALESCE(SUM(s.quantity),0) AS units,
      COALESCE(SUM(s.quantity * s.avg_cost_cents),0) AS value_cents
    FROM inventory_stock s JOIN inventory_items i ON i.id = s.item_id
    LEFT JOIN inventory_categories c ON c.id = i.category_id
    WHERE s.tenant_id = ? AND s.warehouse_id = ? GROUP BY c.name ORDER BY value_cents DESC`).all(req.tenantId, id);
  res.json({ ...stats, by_category });
}));

/* ------------------------------- Categories ------------------------------ */

warehouseRouter.get('/categories', read, asyncHandler((req, res) => {
  const data = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM inventory_items i WHERE i.category_id = c.id AND i.tenant_id = c.tenant_id) AS item_count
    FROM inventory_categories c WHERE c.tenant_id = ? ORDER BY c.name`).all(req.tenantId);
  res.json({ data });
}));

warehouseRouter.post('/categories', manage, asyncHandler((req, res) => {
  const name = strVal(req.body.name, 'name', { max: 80, required: true });
  const code = strVal(req.body.code, 'code', { max: 30 }).toUpperCase() || name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 30);
  const ts = now();
  try {
    const r = db.prepare('INSERT INTO inventory_categories (tenant_id, name, code, description, active, created_at) VALUES (?, ?, ?, ?, 1, ?)')
      .run(req.tenantId, name, code, strVal(req.body.description, 'description', { max: 300 }), ts);
    audit(req.user.id, 'inventory.category.create', 'inventory_category', Number(r.lastInsertRowid), { name }, req.ip);
    res.status(201).json({ data: db.prepare('SELECT * FROM inventory_categories WHERE id = ?').get(Number(r.lastInsertRowid)) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'Category already exists');
    throw e;
  }
}));

warehouseRouter.put('/categories/:id', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare('SELECT * FROM inventory_categories WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!existing) fail(404, 'Category not found');
  try {
    db.prepare('UPDATE inventory_categories SET name = ?, code = ?, description = ?, active = ? WHERE id = ? AND tenant_id = ?')
      .run(strVal(req.body.name, 'name', { max: 80, def: existing.name }) || existing.name,
        strVal(req.body.code, 'code', { max: 30, def: existing.code }).toUpperCase() || existing.code,
        req.body.description !== undefined ? strVal(req.body.description, 'description', { max: 300 }) : existing.description,
        req.body.active !== undefined ? boolVal(req.body.active, existing.active) : existing.active, id, req.tenantId);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'Category already exists');
    throw e;
  }
  audit(req.user.id, 'inventory.category.update', 'inventory_category', id, {}, req.ip);
  res.json({ data: db.prepare('SELECT * FROM inventory_categories WHERE id = ?').get(id) });
}));

warehouseRouter.delete('/categories/:id', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare('SELECT * FROM inventory_categories WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!existing) fail(404, 'Category not found');
  const used = db.prepare('SELECT COUNT(*) AS c FROM inventory_items WHERE category_id = ? AND tenant_id = ?').get(id, req.tenantId).c;
  if (used) fail(409, 'Category is in use by inventory items');
  db.prepare('DELETE FROM inventory_categories WHERE id = ? AND tenant_id = ?').run(id, req.tenantId);
  audit(req.user.id, 'inventory.category.delete', 'inventory_category', id, {}, req.ip);
  res.json({ ok: true });
}));

/* --------------------------------- Items --------------------------------- */

function itemWithStock(req, id) {
  const item = db.prepare(`SELECT i.*, c.name AS category_name FROM inventory_items i
    LEFT JOIN inventory_categories c ON c.id = i.category_id WHERE i.id = ? AND i.tenant_id = ?`).get(id, req.tenantId);
  if (!item) return null;
  const sc = scopeWarehouses(req, 'w');
  const stock = db.prepare(`SELECT s.*, w.code AS warehouse_code, w.name AS warehouse_name
    FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id AND w.tenant_id = s.tenant_id
    WHERE s.tenant_id = ? AND s.item_id = ? ${sc.sql} ORDER BY w.id`).all(req.tenantId, id, ...sc.params);
  return { ...item, stock, stock_by_warehouse: stock };
}

warehouseRouter.get('/items', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['i.tenant_id = ?'];
  const params = [req.tenantId];
  if (req.query.search) {
    cond.push('(i.name LIKE ? OR i.sku LIKE ? OR i.model LIKE ? OR i.barcode LIKE ?)');
    const q = `%${req.query.search}%`; params.push(q, q, q, q);
  }
  if (req.query.category) { cond.push('i.category = ?'); params.push(enumVal(req.query.category, ITEM_CATEGORIES, 'category')); }
  if (req.query.category_id) { cond.push('i.category_id = ?'); params.push(intVal(req.query.category_id, 'category_id', { min: 1 })); }
  if (req.query.active !== undefined && req.query.active !== '') { cond.push('i.active = ?'); params.push(boolVal(req.query.active, 1)); }
  if (req.query.warehouse_id) {
    const wh = requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 }));
    cond.push('EXISTS (SELECT 1 FROM inventory_stock s WHERE s.item_id = i.id AND s.warehouse_id = ?)');
    params.push(wh.id);
  }
  const where = `WHERE ${cond.join(' AND ')}`;
  const rows = db.prepare(`SELECT i.*, c.name AS category_name,
      (SELECT COUNT(*) FROM asset_assignments a WHERE a.item_id = i.id AND a.status = 'assigned') AS assigned_count,
      (SELECT COUNT(*) FROM inventory_serials sr WHERE sr.item_id = i.id AND sr.status = 'available') AS available_serials
    FROM inventory_items i LEFT JOIN inventory_categories c ON c.id = i.category_id
    ${where} ORDER BY i.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventory_items i ${where}`).get(...params).c;
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseRouter.get('/items/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const item = itemWithStock(req, id);
  if (!item) fail(404, 'Inventory item not found');
  res.json({ item });
}));

warehouseRouter.post('/items', write, asyncHandler((req, res) => {
  const sku = strVal(req.body.sku, 'sku', { max: 60, required: true });
  const name = strVal(req.body.name, 'name', { max: 160, required: true });
  let category = enumVal(req.body.category, ITEM_CATEGORIES, 'category', 'other');
  let categoryId = req.body.category_id ? intVal(req.body.category_id, 'category_id', { min: 1 }) : null;
  if (categoryId) {
    const cat = db.prepare('SELECT * FROM inventory_categories WHERE id = ? AND tenant_id = ?').get(categoryId, req.tenantId);
    if (!cat) fail(400, 'Invalid category for this organization');
    if (!req.body.category) category = ITEM_CATEGORIES.includes(cat.name.toLowerCase()) ? cat.name.toLowerCase() : 'other';
  }
  const defaultWh = req.body.default_warehouse_id
    ? requireAccessibleWarehouse(req, intVal(req.body.default_warehouse_id, 'default_warehouse_id', { min: 1 }), { write: true })
    : getDefaultWarehouse(req.tenantId);
  if (!defaultWh) fail(400, 'No warehouse configured for this organization');
  const isSerialized = boolVal(req.body.is_serialized, 0);
  const initialStock = intVal(req.body.initial_stock, 'initial_stock', { min: 0, def: 0 });
  if (isSerialized && initialStock > 0) fail(400, 'Serialized items must be stocked through receiving with serial numbers');
  const ts = now();
  let id;
  try {
    id = withTx(() => {
      if (db.prepare('SELECT id FROM inventory_items WHERE sku = ?').get(sku)) fail(409, 'SKU already exists');
      const r = db.prepare(`INSERT INTO inventory_items
        (tenant_id, sku, name, category, category_id, manufacturer, model, barcode, unit, unit_price_cents, cost_cents,
         stock_qty, min_stock, reorder_qty, location, notes, is_serialized, warranty_months, default_warehouse_id, active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
        req.tenantId, sku, name, category, categoryId,
        strVal(req.body.manufacturer, 'manufacturer', { max: 100 }), strVal(req.body.model, 'model', { max: 100 }),
        strVal(req.body.barcode, 'barcode', { max: 80 }), strVal(req.body.unit, 'unit', { max: 20 }) || 'pcs',
        moneyVal(req.body.unit_price, 'unit_price'), moneyVal(req.body.cost ?? req.body.cost_price, 'cost'),
        intVal(req.body.min_stock, 'min_stock', { min: 0, def: 5 }), intVal(req.body.reorder_qty, 'reorder_qty', { min: 0, def: 0 }),
        strVal(req.body.location, 'location', { max: 100 }), strVal(req.body.notes, 'notes', { max: 1000 }),
        isSerialized, intVal(req.body.warranty_months, 'warranty_months', { min: 0, max: 240, def: 12 }),
        defaultWh.id, ts, ts);
      const itemId = Number(r.lastInsertRowid);
      ensureStockRow(req.tenantId, defaultWh.id, itemId, ts);
      if (initialStock > 0) {
        const cost = moneyVal(req.body.cost ?? req.body.cost_price, 'cost');
        db.prepare('UPDATE inventory_stock SET quantity = ?, avg_cost_cents = ?, updated_at = ? WHERE warehouse_id = ? AND item_id = ?')
          .run(initialStock, cost, ts, defaultWh.id, itemId);
        syncItemTotalStock(itemId);
        recordMovement({ tenantId: req.tenantId, warehouseId: defaultWh.id, itemId, type: 'opening',
          qtyChange: initialStock, qtyAfter: initialStock, unitCost: cost, refType: 'item_create', refId: String(itemId),
          notes: 'Opening stock', userId: req.user.id });
      }
      return itemId;
    });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'SKU already exists');
    throw e;
  }
  audit(req.user.id, 'inventory.item.create', 'inventory_item', id, { sku, warehouse_id: defaultWh.id }, req.ip);
  evaluateStockAlerts(req.tenantId, defaultWh.id);
  res.status(201).json({ item: itemWithStock(req, id) });
}));

warehouseRouter.put('/items/:id', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = getItem(req.tenantId, id);
  if (!existing) fail(404, 'Inventory item not found');
  if (req.body.stock_qty !== undefined && Number(req.body.stock_qty) !== existing.stock_qty) {
    fail(400, 'Stock quantities must be changed through warehouse stock operations (/api/warehouse/stock/*)');
  }
  const sku = req.body.sku !== undefined ? strVal(req.body.sku, 'sku', { max: 60, required: true }) : existing.sku;
  const name = req.body.name !== undefined ? strVal(req.body.name, 'name', { max: 160, required: true }) : existing.name;
  const category = enumVal(req.body.category, ITEM_CATEGORIES, 'category', existing.category);
  const categoryId = req.body.category_id !== undefined
    ? (req.body.category_id ? intVal(req.body.category_id, 'category_id', { min: 1 }) : null) : existing.category_id;
  if (categoryId && !db.prepare('SELECT id FROM inventory_categories WHERE id = ? AND tenant_id = ?').get(categoryId, req.tenantId)) {
    fail(400, 'Invalid category for this organization');
  }
  try {
    db.prepare(`UPDATE inventory_items SET sku=?, name=?, category=?, category_id=?, manufacturer=?, model=?, barcode=?, unit=?,
      unit_price_cents=?, cost_cents=?, min_stock=?, reorder_qty=?, location=?, notes=?, is_serialized=?, warranty_months=?, active=?, updated_at=?
      WHERE id=? AND tenant_id=?`).run(
      sku, name, category, categoryId,
      req.body.manufacturer !== undefined ? strVal(req.body.manufacturer, 'manufacturer', { max: 100 }) : existing.manufacturer,
      req.body.model !== undefined ? strVal(req.body.model, 'model', { max: 100 }) : existing.model,
      req.body.barcode !== undefined ? strVal(req.body.barcode, 'barcode', { max: 80 }) : existing.barcode,
      req.body.unit !== undefined ? strVal(req.body.unit, 'unit', { max: 20 }) || 'pcs' : existing.unit,
      req.body.unit_price !== undefined ? moneyVal(req.body.unit_price, 'unit_price') : existing.unit_price_cents,
      req.body.cost !== undefined ? moneyVal(req.body.cost, 'cost') : existing.cost_cents,
      req.body.min_stock !== undefined ? intVal(req.body.min_stock, 'min_stock', { min: 0 }) : existing.min_stock,
      req.body.reorder_qty !== undefined ? intVal(req.body.reorder_qty, 'reorder_qty', { min: 0 }) : existing.reorder_qty,
      req.body.location !== undefined ? strVal(req.body.location, 'location', { max: 100 }) : existing.location,
      req.body.notes !== undefined ? strVal(req.body.notes, 'notes', { max: 1000 }) : existing.notes,
      req.body.is_serialized !== undefined ? boolVal(req.body.is_serialized, existing.is_serialized) : existing.is_serialized,
      req.body.warranty_months !== undefined ? intVal(req.body.warranty_months, 'warranty_months', { min: 0, max: 240 }) : existing.warranty_months,
      req.body.active !== undefined ? boolVal(req.body.active, existing.active) : existing.active,
      now(), id, req.tenantId);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'SKU already exists');
    throw e;
  }
  audit(req.user.id, 'inventory.item.update', 'inventory_item', id, {}, req.ip);
  evaluateStockAlerts(req.tenantId);
  res.json({ item: itemWithStock(req, id) });
}));

warehouseRouter.delete('/items/:id', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = getItem(req.tenantId, id);
  if (!existing) fail(404, 'Inventory item not found');
  const stock = db.prepare('SELECT COALESCE(SUM(quantity + reserved_qty + damaged_qty + defective_qty + in_transit_qty),0) AS q FROM inventory_stock WHERE tenant_id = ? AND item_id = ?').get(req.tenantId, id).q;
  if (stock > 0) fail(409, 'Item still has stock; issue or adjust it to zero before deleting');
  const serials = db.prepare('SELECT COUNT(*) AS c FROM inventory_serials WHERE tenant_id = ? AND item_id = ?').get(req.tenantId, id).c;
  if (serials > 0) fail(409, 'Item has serialized equipment history and cannot be deleted; deactivate it instead');
  const refs = db.prepare(`SELECT (SELECT COUNT(*) FROM asset_assignments WHERE tenant_id = ? AND item_id = ?) +
    (SELECT COUNT(*) FROM purchase_order_items WHERE tenant_id = ? AND item_id = ?) +
    (SELECT COUNT(*) FROM inventory_movements WHERE tenant_id = ? AND item_id = ?) AS c`).get(req.tenantId, id, req.tenantId, id, req.tenantId, id).c;
  if (refs > 0) fail(409, 'Item has transaction history and cannot be deleted; deactivate it instead');
  db.prepare('DELETE FROM inventory_items WHERE id = ? AND tenant_id = ?').run(id, req.tenantId);
  audit(req.user.id, 'inventory.item.delete', 'inventory_item', id, { sku: existing.sku }, req.ip);
  res.json({ ok: true });
}));
