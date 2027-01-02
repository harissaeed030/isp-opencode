import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, boolVal, moneyVal, paginate, csvResponse } from '../lib/http.js';
import {
  MANAGER_ROLES, STOCK_WRITE_ROLES, READ_ROLES, withTx, requireAccessibleWarehouse, scopeWarehouses,
  assignedWarehouseIds, requireItem, applyStockDelta, setStockBucket, ensureStockRow, syncItemTotalStock,
  recordMovement, evaluateStockAlerts, evaluatePoAlerts, evaluateWarrantyAlerts, createInventoryAlert,
  normalizeSerials, assertSerialsAvailable, registerReceivedSerial,
} from '../services/warehouse.js';

export const warehouseStockRouter = Router();
const write = requireRoles(...STOCK_WRITE_ROLES);
const read = requireRoles(...READ_ROLES);
const manage = requireRoles(...MANAGER_ROLES);

const MOVEMENT_TYPES = ['opening', 'receipt', 'grn_receipt', 'issue', 'adjustment', 'damage', 'transfer_out',
  'transfer_in', 'transfer_receipt', 'assignment_out', 'assignment_return', 'return_to_supplier', 'disposal'];

function warrantyDate(body, item) {
  if (body.warranty_expires_at) {
    const d = Date.parse(body.warranty_expires_at);
    if (!Number.isFinite(d)) fail(400, 'warranty_expires_at must be a valid date');
    return new Date(d).toISOString();
  }
  const months = body.warranty_months !== undefined && body.warranty_months !== ''
    ? intVal(body.warranty_months, 'warranty_months', { min: 0, max: 240 })
    : Number(item.warranty_months ?? 12);
  return months > 0 ? new Date(Date.now() + months * 30 * 86400000).toISOString() : null;
}

function stockView(tenantId, warehouseId, itemId) {
  return db.prepare(`SELECT s.*, w.code AS warehouse_code, w.name AS warehouse_name, i.sku, i.name AS item_name,
      i.min_stock, i.is_serialized, i.unit
    FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id AND w.tenant_id = s.tenant_id
    JOIN inventory_items i ON i.id = s.item_id AND i.tenant_id = s.tenant_id
    WHERE s.tenant_id = ? AND s.warehouse_id = ? AND s.item_id = ?`).get(tenantId, warehouseId, itemId);
}

function parseSerials(body) {
  const raw = Array.isArray(body.serial_numbers) ? body.serial_numbers
    : (typeof body.serial_numbers === 'string' ? body.serial_numbers.split(/[\n,]+/) : []);
  const cleaned = raw.map((s) => String(s ?? '').trim()).filter(Boolean);
  const serials = normalizeSerials(cleaned);
  if (serials.length !== cleaned.length) fail(409, 'Duplicate serial numbers in request');
  return serials;
}

/* --------------------------------- Stock --------------------------------- */

warehouseStockRouter.get('/stock', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['s.tenant_id = ?'];
  const params = [req.tenantId];
  const sc = scopeWarehouses(req, 'w');
  if (sc.sql) { cond.push(sc.sql.replace(/^ AND /, '')); params.push(...sc.params); }
  if (req.query.warehouse_id) {
    const wh = requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 }));
    cond.push('s.warehouse_id = ?'); params.push(wh.id);
  }
  if (req.query.item_id) { cond.push('s.item_id = ?'); params.push(intVal(req.query.item_id, 'item_id', { min: 1 })); }
  if (req.query.search) {
    cond.push('(i.name LIKE ? OR i.sku LIKE ? OR i.model LIKE ?)');
    const q = `%${req.query.search}%`; params.push(q, q, q);
  }
  if (req.query.low_stock === 'true') cond.push('s.quantity <= i.min_stock');
  if (req.query.out_of_stock === 'true') cond.push('s.quantity <= 0');
  if (req.query.positive === 'true') cond.push('s.quantity > 0');
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT s.*, w.code AS warehouse_code, w.name AS warehouse_name, i.sku, i.name AS item_name,
      i.category, i.min_stock, i.is_serialized, i.unit, i.unit_price_cents, i.reorder_qty,
      CASE WHEN s.quantity <= 0 THEN 'out_of_stock' WHEN s.quantity <= i.min_stock THEN 'low_stock' ELSE 'ok' END AS stock_status
    FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id AND w.tenant_id = s.tenant_id
    JOIN inventory_items i ON i.id = s.item_id AND i.tenant_id = s.tenant_id
    ${where} ORDER BY (s.quantity <= i.min_stock) DESC, s.item_id, w.id LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id
    JOIN inventory_items i ON i.id = s.item_id ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseStockRouter.get('/stock/low-stock', read, asyncHandler((req, res) => {
  const sc = scopeWarehouses(req, 'w');
  const data = db.prepare(`SELECT s.*, w.code AS warehouse_code, w.name AS warehouse_name, i.sku, i.name AS item_name,
      i.min_stock, i.reorder_qty, i.unit
    FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id AND w.tenant_id = s.tenant_id
    JOIN inventory_items i ON i.id = s.item_id AND i.tenant_id = s.tenant_id
    WHERE s.tenant_id = ? AND s.quantity <= i.min_stock ${sc.sql}
    ORDER BY (s.quantity <= 0) DESC, (i.min_stock - s.quantity) DESC`).all(req.tenantId, ...sc.params);
  res.json({ data, total: data.length });
}));

warehouseStockRouter.get('/stock/export.csv', read, asyncHandler((req, res) => {
  const sc = scopeWarehouses(req, 'w');
  const rows = db.prepare(`SELECT w.code AS warehouse_code, i.sku, i.name, i.category, s.quantity, s.reserved_qty,
      s.damaged_qty, s.defective_qty, s.in_transit_qty, s.avg_cost_cents, i.min_stock
    FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id
    JOIN inventory_items i ON i.id = s.item_id
    WHERE s.tenant_id = ? ${sc.sql} ORDER BY w.code, i.sku`).all(req.tenantId, ...sc.params);
  csvResponse(res, 'warehouse-stock.csv',
    ['warehouse', 'sku', 'name', 'category', 'quantity', 'reserved', 'damaged', 'defective', 'in_transit', 'avg_cost', 'min_stock'],
    rows.map((r) => [r.warehouse_code, r.sku, r.name, r.category, r.quantity, r.reserved_qty, r.damaged_qty, r.defective_qty,
      r.in_transit_qty, (r.avg_cost_cents / 100).toFixed(2), r.min_stock]));
}));

warehouseStockRouter.post('/stock/receive', write, asyncHandler((req, res) => {
  const warehouseId = intVal(req.body.warehouse_id, 'warehouse_id', { min: 1, required: true });
  const wh = requireAccessibleWarehouse(req, warehouseId, { write: true });
  const itemId = intVal(req.body.item_id, 'item_id', { min: 1, required: true });
  const item = requireItem(req.tenantId, itemId);
  if (!item.active) fail(400, 'Item is inactive');
  const quantity = intVal(req.body.quantity, 'quantity', { min: 1, max: 1000000, required: true });
  const unitCost = req.body.unit_cost !== undefined ? moneyVal(req.body.unit_cost, 'unit_cost') : (item.cost_cents || 0);
  const serials = parseSerials(req.body);
  if (item.is_serialized) {
    if (!serials.length) fail(400, 'serial_numbers are required for serialized items');
    if (serials.length !== quantity) fail(400, `Expected ${quantity} serial numbers, received ${serials.length}`);
  } else if (serials.length && serials.length !== quantity) {
    fail(400, `Expected ${quantity} serial numbers, received ${serials.length}`);
  }
  const batchNo = strVal(req.body.batch_no, 'batch_no', { max: 60 });
  const expiresAt = warrantyDate(req.body, item);
  const notes = strVal(req.body.notes, 'notes', { max: 1000 });
  let result;
  try {
    result = withTx(() => {
      assertSerialsAvailable(req.tenantId, serials);
      const applied = applyStockDelta({ tenantId: req.tenantId, warehouseId: wh.id, itemId, delta: quantity,
        movementType: 'receipt', unitCost, refType: 'manual_receipt', refId: batchNo, notes, userId: req.user.id });
      const registered = serials.map((sn) => registerReceivedSerial({
        tenantId: req.tenantId, itemId, warehouseId: wh.id, serialNumber: sn, batchNo,
        purchaseCostCents: unitCost, warrantyExpiresAt: expiresAt, status: 'available',
      }));
      return { ...applied, serials: registered };
    });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) fail(409, 'Duplicate serial number');
    throw e;
  }
  audit(req.user.id, 'inventory.stock.receive', 'inventory_stock', result.stock.id,
    { warehouse_id: wh.id, item_id: itemId, quantity, serials: serials.length }, req.ip);
  evaluateStockAlerts(req.tenantId, wh.id);
  res.status(201).json({ stock: stockView(req.tenantId, wh.id, itemId), movement: result.movement, serials: result.serials });
}));

warehouseStockRouter.post('/stock/issue', write, asyncHandler((req, res) => {
  const warehouseId = intVal(req.body.warehouse_id, 'warehouse_id', { min: 1, required: true });
  const wh = requireAccessibleWarehouse(req, warehouseId, { write: true });
  const itemId = intVal(req.body.item_id, 'item_id', { min: 1, required: true });
  const item = requireItem(req.tenantId, itemId);
  const quantity = intVal(req.body.quantity, 'quantity', { min: 1, max: 1000000, required: true });
  const serials = parseSerials(req.body);
  if (item.is_serialized) {
    if (serials.length !== quantity) fail(400, `Serialized items require exactly ${quantity} serial number(s)`);
  }
  const notes = strVal(req.body.notes, 'notes', { max: 1000 });
  const refType = strVal(req.body.reference_type, 'reference_type', { max: 40, def: 'manual_issue' });
  const refId = strVal(req.body.reference_id, 'reference_id', { max: 80 });
  let result;
  try {
    result = withTx(() => {
      const serialRows = [];
      if (serials.length) {
        if (serials.length !== new Set(serials).size) fail(400, 'Duplicate serial numbers in request');
        for (const sn of serials) {
          const sr = db.prepare('SELECT * FROM inventory_serials WHERE tenant_id = ? AND serial_number = ?').get(req.tenantId, sn);
          if (!sr) fail(404, `Serial number not found: ${sn}`);
          if (sr.item_id !== itemId) fail(400, `Serial ${sn} does not belong to this item`);
          if (sr.warehouse_id !== wh.id) fail(400, `Serial ${sn} is not in this warehouse`);
          if (sr.status !== 'available') fail(409, `Serial ${sn} is not available (status: ${sr.status})`);
          serialRows.push(sr);
        }
      }
      const applied = applyStockDelta({ tenantId: req.tenantId, warehouseId: wh.id, itemId, delta: -quantity,
        movementType: 'issue', refType, refId, notes, userId: req.user.id });
      for (const sr of serialRows) {
        db.prepare("UPDATE inventory_serials SET status = 'issued', updated_at = ? WHERE id = ?").run(now(), sr.id);
      }
      return applied;
    });
  } catch (e) {
    if (e.status) throw e;
    throw e;
  }
  audit(req.user.id, 'inventory.stock.issue', 'inventory_stock', result.stock.id,
    { warehouse_id: wh.id, item_id: itemId, quantity, serials: serials.length, refType, refId }, req.ip);
  evaluateStockAlerts(req.tenantId, wh.id);
  res.status(201).json({ stock: stockView(req.tenantId, wh.id, itemId), movement: result.movement });
}));

warehouseStockRouter.post('/stock/adjust', write, asyncHandler((req, res) => {
  const warehouseId = intVal(req.body.warehouse_id, 'warehouse_id', { min: 1, required: true });
  const wh = requireAccessibleWarehouse(req, warehouseId, { write: true });
  const itemId = intVal(req.body.item_id, 'item_id', { min: 1, required: true });
  requireItem(req.tenantId, itemId);
  const delta = intVal(req.body.quantity_change, 'quantity_change', { min: -1000000, max: 1000000, required: true });
  if (delta === 0) fail(400, 'quantity_change cannot be zero');
  const reason = strVal(req.body.reason, 'reason', { max: 500, required: true });
  let result;
  try {
    result = withTx(() => applyStockDelta({ tenantId: req.tenantId, warehouseId: wh.id, itemId, delta,
      movementType: 'adjustment', refType: 'adjustment', notes: reason, userId: req.user.id }));
  } catch (e) {
    if (!e.status && /Insufficient stock/.test(e.message)) fail(400, e.message);
    throw e;
  }
  audit(req.user.id, 'inventory.stock.adjust', 'inventory_stock', result.stock.id,
    { warehouse_id: wh.id, item_id: itemId, quantity_change: delta, reason }, req.ip);
  evaluateStockAlerts(req.tenantId, wh.id);
  res.json({ stock: stockView(req.tenantId, wh.id, itemId), movement: result.movement });
}));

warehouseStockRouter.post('/stock/damage', write, asyncHandler((req, res) => {
  const warehouseId = intVal(req.body.warehouse_id, 'warehouse_id', { min: 1, required: true });
  const wh = requireAccessibleWarehouse(req, warehouseId, { write: true });
  const itemId = intVal(req.body.item_id, 'item_id', { min: 1, required: true });
  const item = requireItem(req.tenantId, itemId);
  const quantity = intVal(req.body.quantity, 'quantity', { min: 1, max: 1000000, required: true });
  const reason = strVal(req.body.reason, 'reason', { max: 500, def: 'Damaged stock' });
  const serials = parseSerials(req.body);
  let result;
  result = withTx(() => {
    const serialRows = [];
    if (serials.length) {
      if (serials.length !== quantity) fail(400, `Expected ${quantity} serial numbers`);
      for (const sn of serials) {
        const sr = db.prepare('SELECT * FROM inventory_serials WHERE tenant_id = ? AND serial_number = ?').get(req.tenantId, sn);
        if (!sr || sr.item_id !== itemId || sr.warehouse_id !== wh.id) fail(404, `Serial ${sn} not available in this warehouse`);
        if (sr.status !== 'available') fail(409, `Serial ${sn} is not available`);
        serialRows.push(sr);
      }
    } else if (item.is_serialized) {
      fail(400, 'serial_numbers are required for damaged serialized items');
    }
    const applied = applyStockDelta({ tenantId: req.tenantId, warehouseId: wh.id, itemId, delta: -quantity,
      movementType: 'damage', refType: 'damage', notes: reason, userId: req.user.id });
    setStockBucket({ tenantId: req.tenantId, warehouseId: wh.id, itemId, bucket: 'damaged_qty', delta: quantity,
      movementType: 'damage_mark', notes: reason, userId: req.user.id });
    const ts = now();
    for (const sr of serialRows) db.prepare("UPDATE inventory_serials SET status = 'damaged', updated_at = ? WHERE id = ?").run(ts, sr.id);
    return applied;
  });
  audit(req.user.id, 'inventory.stock.damage', 'inventory_stock', result.stock.id,
    { warehouse_id: wh.id, item_id: itemId, quantity, reason }, req.ip);
  evaluateStockAlerts(req.tenantId, wh.id);
  res.json({ stock: stockView(req.tenantId, wh.id, itemId), movement: result.movement });
}));

/* ------------------------------- Movements ------------------------------- */

warehouseStockRouter.get('/movements', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['m.tenant_id = ?'];
  const params = [req.tenantId];
  const allowed = assignedWarehouseIds(req.user);
  if (allowed !== null) {
    if (!allowed.size) cond.push('0');
    else { cond.push(`(m.warehouse_id IS NULL OR m.warehouse_id IN (${[...allowed].map(() => '?').join(',')}))`); params.push(...allowed); }
  }
  if (req.query.warehouse_id) { cond.push('m.warehouse_id = ?'); params.push(requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 })).id); }
  if (req.query.item_id) { cond.push('m.item_id = ?'); params.push(intVal(req.query.item_id, 'item_id', { min: 1 })); }
  if (req.query.movement_type) { cond.push('m.movement_type = ?'); params.push(enumVal(req.query.movement_type, MOVEMENT_TYPES, 'movement_type')); }
  if (req.query.from) { cond.push('m.created_at >= ?'); params.push(strVal(req.query.from, 'from', { max: 40 })); }
  if (req.query.to) { cond.push('m.created_at <= ?'); params.push(strVal(req.query.to, 'to', { max: 40 })); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT m.*, w.code AS warehouse_code, w.name AS warehouse_name, i.sku, i.name AS item_name,
      u.username AS created_by_username, sr.serial_number
    FROM inventory_movements m
    LEFT JOIN warehouses w ON w.id = m.warehouse_id
    LEFT JOIN inventory_items i ON i.id = m.item_id
    LEFT JOIN users u ON u.id = m.created_by
    LEFT JOIN inventory_serials sr ON sr.id = m.serial_id
    ${where} ORDER BY m.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventory_movements m ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseStockRouter.get('/movements/export.csv', read, asyncHandler((req, res) => {
  const allowed = assignedWarehouseIds(req.user);
  const params = [req.tenantId];
  let scope = '';
  if (allowed !== null) {
    if (!allowed.size) scope = ' AND 0';
    else { scope = ` AND (m.warehouse_id IS NULL OR m.warehouse_id IN (${[...allowed].map(() => '?').join(',')}))`; params.push(...allowed); }
  }
  const rows = db.prepare(`SELECT m.created_at, w.code AS warehouse_code, i.sku, i.name AS item_name, m.movement_type,
      m.quantity_change, m.quantity_after, m.unit_cost_cents, m.reference_type, m.reference_id, m.notes, u.username
    FROM inventory_movements m LEFT JOIN warehouses w ON w.id = m.warehouse_id LEFT JOIN inventory_items i ON i.id = m.item_id
    LEFT JOIN users u ON u.id = m.created_by WHERE m.tenant_id = ? ${scope} ORDER BY m.id DESC LIMIT 50000`)
    .all(...params);
  csvResponse(res, 'inventory-movements.csv',
    ['timestamp', 'warehouse', 'sku', 'item', 'type', 'qty_change', 'qty_after', 'unit_cost', 'ref_type', 'ref_id', 'notes', 'user'],
    rows.map((r) => [r.created_at, r.warehouse_code, r.sku, r.item_name, r.movement_type, r.quantity_change, r.quantity_after,
      (r.unit_cost_cents / 100).toFixed(2), r.reference_type, r.reference_id, r.notes, r.username]));
}));

/* --------------------------------- Serials ------------------------------- */

warehouseStockRouter.get('/serials', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['sr.tenant_id = ?'];
  const params = [req.tenantId];
  const allowed = assignedWarehouseIds(req.user);
  if (allowed !== null) {
    if (!allowed.size) cond.push('(sr.warehouse_id IS NULL AND 0)');
    else { cond.push(`(sr.warehouse_id IS NULL OR sr.warehouse_id IN (${[...allowed].map(() => '?').join(',')}))`); params.push(...allowed); }
  }
  if (req.query.warehouse_id) { cond.push('sr.warehouse_id = ?'); params.push(requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 })).id); }
  if (req.query.item_id) { cond.push('sr.item_id = ?'); params.push(intVal(req.query.item_id, 'item_id', { min: 1 })); }
  if (req.query.status) { cond.push('sr.status = ?'); params.push(enumVal(req.query.status, ['available', 'assigned', 'issued', 'damaged', 'defective', 'returned', 'lost', 'in_transit'], 'status')); }
  if (req.query.q) { cond.push('(sr.serial_number LIKE ? OR sr.mac_address LIKE ?)'); const q = `%${req.query.q}%`; params.push(q, q); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT sr.*, i.sku, i.name AS item_name, w.name AS warehouse_name
    FROM inventory_serials sr JOIN inventory_items i ON i.id = sr.item_id LEFT JOIN warehouses w ON w.id = sr.warehouse_id
    ${where} ORDER BY sr.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventory_serials sr ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseStockRouter.get('/serials/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const sr = db.prepare(`SELECT sr.*, i.sku, i.name AS item_name, w.name AS warehouse_name FROM inventory_serials sr
    JOIN inventory_items i ON i.id = sr.item_id LEFT JOIN warehouses w ON w.id = sr.warehouse_id
    WHERE sr.id = ? AND sr.tenant_id = ?`).get(id, req.tenantId);
  if (!sr) fail(404, 'Serial not found');
  if (sr.warehouse_id && !requireAccessibleWarehouse(req, sr.warehouse_id)) fail(403, 'Forbidden');
  const history = db.prepare(`SELECT * FROM asset_assignments WHERE tenant_id = ? AND serial_number = ? ORDER BY id DESC`).all(req.tenantId, sr.serial_number);
  res.json({ serial: sr, assignments: history });
}));

/* --------------------------------- Alerts -------------------------------- */

warehouseStockRouter.get('/alerts', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['a.tenant_id = ?'];
  const params = [req.tenantId];
  const allowed = assignedWarehouseIds(req.user);
  if (allowed !== null) {
    if (!allowed.size) cond.push('0');
    else { cond.push(`a.warehouse_id IN (${[...allowed].map(() => '?').join(',')})`); params.push(...allowed); }
  }
  if (req.query.status) { cond.push('a.status = ?'); params.push(enumVal(req.query.status, ['open', 'acknowledged', 'resolved'], 'status')); }
  if (req.query.type) { cond.push('a.alert_type = ?'); params.push(strVal(req.query.type, 'type', { max: 40 })); }
  if (req.query.severity) { cond.push('a.severity = ?'); params.push(enumVal(req.query.severity, ['info', 'warning', 'critical'], 'severity')); }
  if (req.query.warehouse_id) { cond.push('a.warehouse_id = ?'); params.push(requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 })).id); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT a.*, w.name AS warehouse_name, i.name AS item_name, i.sku, u.username AS acknowledged_by_username
    FROM inventory_alerts a LEFT JOIN warehouses w ON w.id = a.warehouse_id
    LEFT JOIN inventory_items i ON i.id = a.item_id LEFT JOIN users u ON u.id = a.acknowledged_by
    ${where} ORDER BY CASE a.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, a.id DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM inventory_alerts a ${where}`).get(...params).c;
  const open = db.prepare(`SELECT COUNT(*) AS c FROM inventory_alerts a WHERE a.tenant_id = ? AND a.status = 'open'`).get(req.tenantId).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit), open_count: open });
}));

warehouseStockRouter.post('/alerts/evaluate', write, asyncHandler((req, res) => {
  const created = evaluateStockAlerts(req.tenantId, req.body?.warehouse_id
    ? requireAccessibleWarehouse(req, intVal(req.body.warehouse_id, 'warehouse_id', { min: 1 })).id : null);
  const po = evaluatePoAlerts(req.tenantId);
  const warranty = evaluateWarrantyAlerts(req.tenantId);
  res.json({ created: created.length, po_overdue: po, warranty_created: warranty });
}));

warehouseStockRouter.post('/alerts/:id/acknowledge', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const alert = db.prepare('SELECT * FROM inventory_alerts WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!alert) fail(404, 'Alert not found');
  if (alert.warehouse_id) requireAccessibleWarehouse(req, alert.warehouse_id);
  if (alert.status === 'resolved') fail(400, 'Alert is already resolved');
  db.prepare("UPDATE inventory_alerts SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ? WHERE id = ?").run(req.user.id, now(), id);
  audit(req.user.id, 'inventory.alert.acknowledge', 'inventory_alert', id, {}, req.ip);
  res.json({ alert: db.prepare('SELECT * FROM inventory_alerts WHERE id = ?').get(id) });
}));

warehouseStockRouter.post('/alerts/:id/resolve', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const alert = db.prepare('SELECT * FROM inventory_alerts WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!alert) fail(404, 'Alert not found');
  if (alert.warehouse_id) requireAccessibleWarehouse(req, alert.warehouse_id);
  db.prepare("UPDATE inventory_alerts SET status = 'resolved', resolved_at = ? WHERE id = ?").run(now(), id);
  audit(req.user.id, 'inventory.alert.resolve', 'inventory_alert', id, {}, req.ip);
  res.json({ alert: db.prepare('SELECT * FROM inventory_alerts WHERE id = ?').get(id) });
}));

warehouseStockRouter.post('/alerts', manage, asyncHandler((req, res) => {
  const warehouseId = req.body.warehouse_id ? requireAccessibleWarehouse(req, intVal(req.body.warehouse_id, 'warehouse_id', { min: 1 })).id : null;
  const alertType = strVal(req.body.alert_type, 'alert_type', { max: 40, required: true });
  const severity = enumVal(req.body.severity, ['info', 'warning', 'critical'], 'severity', 'warning');
  const message = strVal(req.body.message, 'message', { max: 500, required: true });
  const { alert } = createInventoryAlert({ tenantId: req.tenantId, warehouseId, alertType, severity, message,
    data: req.body.data && typeof req.body.data === 'object' ? req.body.data : {} });
  audit(req.user.id, 'inventory.alert.create', 'inventory_alert', alert.id, { alert_type: alertType }, req.ip);
  res.status(201).json({ alert });
}));

/* -------------------------------- Dashboard ------------------------------ */

warehouseStockRouter.get('/dashboard', read, asyncHandler((req, res) => {
  const allowed = assignedWarehouseIds(req.user);
  const whScope = allowed === null ? { sql: '', params: [] } : {
    sql: allowed.size ? ` AND w.id IN (${[...allowed].map(() => '?').join(',')})` : ' AND 0', params: [...allowed],
  };
  const stockScope = allowed === null ? { sql: '', params: [] } : {
    sql: allowed.size ? ` AND s.warehouse_id IN (${[...allowed].map(() => '?').join(',')})` : ' AND 0', params: [...allowed],
  };
  const totals = db.prepare(`SELECT COUNT(DISTINCT s.item_id) AS sku_count, COALESCE(SUM(s.quantity),0) AS units_in_stock,
      COALESCE(SUM(s.quantity * s.avg_cost_cents),0) AS stock_value_cents,
      COALESCE(SUM(s.reserved_qty),0) AS reserved_units, COALESCE(SUM(s.damaged_qty + s.defective_qty),0) AS damaged_units,
      COALESCE(SUM(CASE WHEN s.quantity <= 0 THEN 1 ELSE 0 END),0) AS out_of_stock_count,
      COALESCE(SUM(CASE WHEN s.quantity > 0 AND s.quantity <= i.min_stock THEN 1 ELSE 0 END),0) AS low_stock_count
    FROM inventory_stock s JOIN inventory_items i ON i.id = s.item_id WHERE s.tenant_id = ? ${stockScope.sql}`)
    .get(req.tenantId, ...stockScope.params);
  const warehouseCount = db.prepare(`SELECT COUNT(*) AS c FROM warehouses w WHERE w.tenant_id = ? AND w.active = 1 ${whScope.sql}`).get(req.tenantId, ...whScope.params).c;
  const alertScope = allowed === null ? { sql: '', params: [] } : {
    sql: allowed.size ? ` AND a.warehouse_id IN (${[...allowed].map(() => '?').join(',')})` : ' AND 0', params: [...allowed],
  };
  const alerts = db.prepare(`SELECT COUNT(*) AS c FROM inventory_alerts a WHERE a.tenant_id = ? AND a.status IN ('open','acknowledged') ${alertScope.sql}`).get(req.tenantId, ...alertScope.params).c;
  const transfers = db.prepare(`SELECT
      SUM(CASE WHEN status IN ('pending','approved') THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status IN ('in_transit','partially_received') THEN 1 ELSE 0 END) AS in_transit
    FROM stock_transfers WHERE tenant_id = ?`).get(req.tenantId);
  const procurement = db.prepare(`SELECT
      SUM(CASE WHEN status IN ('draft','approved','partially_received') THEN 1 ELSE 0 END) AS open_pos,
      COALESCE(SUM(CASE WHEN status IN ('approved','partially_received') THEN total_cents - paid_cents ELSE 0 END),0) AS payable_cents
    FROM purchase_orders WHERE tenant_id = ?`).get(req.tenantId);
  const assigned = db.prepare("SELECT COUNT(*) AS c FROM asset_assignments WHERE tenant_id = ? AND status = 'assigned'").get(req.tenantId).c;
  const warranties = db.prepare(`SELECT COUNT(*) AS c FROM inventory_serials WHERE tenant_id = ?
    AND status IN ('available','assigned') AND warranty_expires_at IS NOT NULL AND warranty_expires_at <= ?`)
    .get(req.tenantId, new Date(Date.now() + 30 * 86400000).toISOString()).c;
  const warehouse_valuation = db.prepare(`SELECT w.id, w.code, w.name, w.type, w.is_default,
      COALESCE(SUM(s.quantity),0) AS units, COALESCE(SUM(s.quantity * s.avg_cost_cents),0) AS value_cents,
      COALESCE(SUM(CASE WHEN s.quantity <= i.min_stock THEN 1 ELSE 0 END),0) AS low_stock_rows
    FROM warehouses w LEFT JOIN inventory_stock s ON s.warehouse_id = w.id
    LEFT JOIN inventory_items i ON i.id = s.item_id
    WHERE w.tenant_id = ? AND w.active = 1 ${whScope.sql} GROUP BY w.id ORDER BY value_cents DESC LIMIT 10`)
    .all(req.tenantId, ...whScope.params);
  const recent_movements = db.prepare(`SELECT m.*, w.code AS warehouse_code, i.sku, i.name AS item_name
    FROM inventory_movements m LEFT JOIN warehouses w ON w.id = m.warehouse_id LEFT JOIN inventory_items i ON i.id = m.item_id
    WHERE m.tenant_id = ? ${allowed === null ? '' : (allowed.size ? `AND m.warehouse_id IN (${[...allowed].map(() => '?').join(',')})` : 'AND 0')}
    ORDER BY m.id DESC LIMIT 10`).all(req.tenantId, ...(allowed === null ? [] : [...allowed]));
  const recent_alerts = db.prepare(`SELECT a.*, w.name AS warehouse_name, i.name AS item_name FROM inventory_alerts a
    LEFT JOIN warehouses w ON w.id = a.warehouse_id LEFT JOIN inventory_items i ON i.id = a.item_id
    WHERE a.tenant_id = ? AND a.status IN ('open','acknowledged') ${alertScope.sql} ORDER BY a.id DESC LIMIT 8`)
    .all(req.tenantId, ...alertScope.params);
  res.json({
    ...totals,
    warehouse_count: warehouseCount,
    open_alerts: alerts,
    pending_transfers: transfers.pending || 0,
    in_transit_transfers: transfers.in_transit || 0,
    open_purchase_orders: procurement.open_pos || 0,
    supplier_payable_cents: procurement.payable_cents || 0,
    assigned_equipment: assigned,
    warranty_expiring_30d: warranties,
    warehouse_valuation,
    recent_movements,
    recent_alerts,
  });
}));

/* --------------------------------- Reports ------------------------------- */

warehouseStockRouter.get('/reports/valuation', read, asyncHandler((req, res) => {
  const sc = scopeWarehouses(req, 'w');
  const params = [req.tenantId, ...sc.params];
  let extra = '';
  if (req.query.warehouse_id) { extra = ' AND s.warehouse_id = ?'; params.push(requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 })).id); }
  const by_warehouse = db.prepare(`SELECT w.id AS warehouse_id, w.code, w.name, w.type, COALESCE(SUM(s.quantity),0) AS units,
      COALESCE(SUM(s.quantity * s.avg_cost_cents),0) AS value_cents,
      COALESCE(SUM(CASE WHEN s.quantity <= i.min_stock THEN 1 ELSE 0 END),0) AS low_stock_rows
    FROM warehouses w LEFT JOIN inventory_stock s ON s.warehouse_id = w.id
    LEFT JOIN inventory_items i ON i.id = s.item_id
    WHERE w.tenant_id = ? ${sc.sql} ${extra.replace('s.warehouse_id', 'w.id')} GROUP BY w.id ORDER BY value_cents DESC`)
    .all(...params);
  const by_category = db.prepare(`SELECT COALESCE(c.name, 'Uncategorized') AS category, COUNT(DISTINCT s.item_id) AS skus,
      COALESCE(SUM(s.quantity),0) AS units, COALESCE(SUM(s.quantity * s.avg_cost_cents),0) AS value_cents
    FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id JOIN inventory_items i ON i.id = s.item_id
    LEFT JOIN inventory_categories c ON c.id = i.category_id
    WHERE s.tenant_id = ? ${sc.sql} ${extra} GROUP BY COALESCE(c.name, 'Uncategorized') ORDER BY value_cents DESC`)
    .all(...params);
  const total = by_warehouse.reduce((a, r) => a + r.value_cents, 0);
  res.json({ total_value_cents: total, by_warehouse, by_category });
}));

warehouseStockRouter.get('/reports/movement-summary', read, asyncHandler((req, res) => {
  const allowed = assignedWarehouseIds(req.user);
  const params = [req.tenantId];
  let scope = '';
  if (allowed !== null) {
    if (!allowed.size) scope = ' AND 0';
    else { scope = ` AND m.warehouse_id IN (${[...allowed].map(() => '?').join(',')})`; params.push(...allowed); }
  }
  if (req.query.from) { scope += ' AND m.created_at >= ?'; params.push(strVal(req.query.from, 'from', { max: 40 })); }
  if (req.query.to) { scope += ' AND m.created_at <= ?'; params.push(strVal(req.query.to, 'to', { max: 40 })); }
  const data = db.prepare(`SELECT m.movement_type, COUNT(*) AS movements, COALESCE(SUM(ABS(m.quantity_change)),0) AS units,
      COALESCE(SUM(CASE WHEN m.quantity_change > 0 THEN m.quantity_change ELSE 0 END),0) AS inbound,
      COALESCE(SUM(CASE WHEN m.quantity_change < 0 THEN -m.quantity_change ELSE 0 END),0) AS outbound
    FROM inventory_movements m WHERE m.tenant_id = ? ${scope} GROUP BY m.movement_type ORDER BY movements DESC`).all(...params);
  res.json({ data });
}));

warehouseStockRouter.get('/reports/low-stock', read, asyncHandler((req, res) => {
  const sc = scopeWarehouses(req, 'w');
  const data = db.prepare(`SELECT s.warehouse_id, w.code AS warehouse_code, w.name AS warehouse_name, i.id AS item_id, i.sku,
      i.name AS item_name, s.quantity, i.min_stock, i.reorder_qty, MAX(i.min_stock - s.quantity, 0) AS shortage,
      i.cost_cents, MAX(i.min_stock - s.quantity, 0) * i.cost_cents AS reorder_value_cents
    FROM inventory_stock s JOIN warehouses w ON w.id = s.warehouse_id JOIN inventory_items i ON i.id = s.item_id
    WHERE s.tenant_id = ? AND s.quantity <= i.min_stock ${sc.sql} ORDER BY shortage DESC`).all(req.tenantId, ...sc.params);
  res.json({ data, total_reorder_value_cents: data.reduce((a, r) => a + r.reorder_value_cents, 0) });
}));
