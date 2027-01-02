import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, boolVal, moneyVal, paginate } from '../lib/http.js';
import {
  MANAGER_ROLES, STOCK_WRITE_ROLES, READ_ROLES, withTx, nextDocNumber, requireAccessibleWarehouse,
  assignedWarehouseIds, requireItem, applyStockDelta, evaluateStockAlerts, normalizeSerials,
  assertSerialsAvailable, registerReceivedSerial,
} from '../services/warehouse.js';

export const warehouseProcurementRouter = Router();
const write = requireRoles(...STOCK_WRITE_ROLES);
const read = requireRoles(...READ_ROLES);
const manage = requireRoles(...MANAGER_ROLES);
const finance = requireRoles('admin', 'super_admin', 'billing');

function warehouseScopeSql(req, alias = 't') {
  const allowed = assignedWarehouseIds(req.user);
  if (allowed === null) return { sql: '', params: [] };
  if (!allowed.size) return { sql: ' AND 0', params: [] };
  return { sql: ` AND ${alias}.warehouse_id IN (${[...allowed].map(() => '?').join(',')})`, params: [...allowed] };
}

function parseDate(value, field) {
  if (value === undefined || value === null || value === '') return null;
  const d = Date.parse(value);
  if (!Number.isFinite(d)) fail(400, `${field} must be a valid date`);
  return new Date(d).toISOString();
}

function warrantyFromBody(body, item) {
  if (body.warranty_expires_at) return parseDate(body.warranty_expires_at, 'warranty_expires_at');
  const months = body.warranty_months !== undefined && body.warranty_months !== ''
    ? intVal(body.warranty_months, 'warranty_months', { min: 0, max: 240 })
    : Number(item.warranty_months ?? 12);
  return months > 0 ? new Date(Date.now() + months * 30 * 86400000).toISOString() : null;
}

/* ------------------------------- Suppliers -------------------------------- */

warehouseProcurementRouter.get('/suppliers', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 100);
  const cond = ['s.tenant_id = ?'];
  const params = [req.tenantId];
  if (req.query.search) { cond.push('(s.name LIKE ? OR s.code LIKE ? OR s.contact_person LIKE ?)'); const q = `%${req.query.search}%`; params.push(q, q, q); }
  if (req.query.active !== undefined && req.query.active !== '') { cond.push('s.active = ?'); params.push(boolVal(req.query.active, 1)); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT s.*,
      (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id) AS po_count,
      (SELECT COALESCE(SUM(po.total_cents - po.paid_cents),0) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status NOT IN ('draft','cancelled')) AS payable_cents
    FROM suppliers s ${where} ORDER BY s.name LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM suppliers s ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseProcurementRouter.post('/suppliers', write, asyncHandler((req, res) => {
  const name = strVal(req.body.name, 'name', { max: 160, required: true });
  const ts = now();
  const r = db.prepare(`INSERT INTO suppliers (tenant_id, code, name, contact_person, email, phone, address, tax_id, payment_terms_days, active, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    req.tenantId, strVal(req.body.code, 'code', { max: 40 }).toUpperCase(), name,
    strVal(req.body.contact_person, 'contact_person', { max: 100 }), strVal(req.body.email, 'email', { max: 160 }),
    strVal(req.body.phone, 'phone', { max: 40 }), strVal(req.body.address, 'address', { max: 300 }),
    strVal(req.body.tax_id, 'tax_id', { max: 60 }), intVal(req.body.payment_terms_days, 'payment_terms_days', { min: 0, max: 365, def: 30 }),
    boolVal(req.body.active, 1), strVal(req.body.notes, 'notes', { max: 1000 }), ts, ts);
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'supplier.create', 'supplier', id, { name }, req.ip);
  res.status(201).json({ supplier: db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) });
}));

warehouseProcurementRouter.get('/suppliers/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!supplier) fail(404, 'Supplier not found');
  const scope = warehouseScopeSql(req, 'po');
  const orders = db.prepare(`SELECT po.*, w.name AS warehouse_name FROM purchase_orders po JOIN warehouses w ON w.id = po.warehouse_id
    WHERE po.supplier_id = ? AND po.tenant_id = ? ${scope.sql} ORDER BY po.id DESC LIMIT 50`).all(id, req.tenantId, ...scope.params);
  const payments = db.prepare('SELECT * FROM supplier_payments WHERE supplier_id = ? AND tenant_id = ? ORDER BY id DESC LIMIT 50').all(id, req.tenantId);
  res.json({ supplier, purchase_orders: orders, payments });
}));

warehouseProcurementRouter.put('/suppliers/:id', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!s) fail(404, 'Supplier not found');
  db.prepare(`UPDATE suppliers SET code=?, name=?, contact_person=?, email=?, phone=?, address=?, tax_id=?, payment_terms_days=?, active=?, notes=?, updated_at=?
    WHERE id=? AND tenant_id=?`).run(
    req.body.code !== undefined ? strVal(req.body.code, 'code', { max: 40 }).toUpperCase() : s.code,
    req.body.name !== undefined ? strVal(req.body.name, 'name', { max: 160, required: true }) : s.name,
    req.body.contact_person !== undefined ? strVal(req.body.contact_person, 'contact_person', { max: 100 }) : s.contact_person,
    req.body.email !== undefined ? strVal(req.body.email, 'email', { max: 160 }) : s.email,
    req.body.phone !== undefined ? strVal(req.body.phone, 'phone', { max: 40 }) : s.phone,
    req.body.address !== undefined ? strVal(req.body.address, 'address', { max: 300 }) : s.address,
    req.body.tax_id !== undefined ? strVal(req.body.tax_id, 'tax_id', { max: 60 }) : s.tax_id,
    req.body.payment_terms_days !== undefined ? intVal(req.body.payment_terms_days, 'payment_terms_days', { min: 0, max: 365 }) : s.payment_terms_days,
    req.body.active !== undefined ? boolVal(req.body.active, s.active) : s.active,
    req.body.notes !== undefined ? strVal(req.body.notes, 'notes', { max: 1000 }) : s.notes, now(), id, req.tenantId);
  audit(req.user.id, 'supplier.update', 'supplier', id, {}, req.ip);
  res.json({ supplier: db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) });
}));

warehouseProcurementRouter.delete('/suppliers/:id', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const s = db.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!s) fail(404, 'Supplier not found');
  const refs = db.prepare(`SELECT (SELECT COUNT(*) FROM purchase_orders WHERE supplier_id = ?) +
    (SELECT COUNT(*) FROM supplier_payments WHERE supplier_id = ?) + (SELECT COUNT(*) FROM purchase_returns WHERE supplier_id = ?) AS c`).get(id, id, id).c;
  if (refs > 0) fail(409, 'Supplier has transaction history; deactivate it instead of deleting');
  db.prepare('DELETE FROM suppliers WHERE id = ? AND tenant_id = ?').run(id, req.tenantId);
  audit(req.user.id, 'supplier.delete', 'supplier', id, {}, req.ip);
  res.json({ ok: true });
}));

/* ----------------------------- Purchase orders ---------------------------- */

function poItems(poId) {
  return db.prepare(`SELECT poi.*, i.sku, i.name AS item_name, i.is_serialized, i.unit,
      (poi.quantity - poi.received_qty) AS pending_qty
    FROM purchase_order_items poi JOIN inventory_items i ON i.id = poi.item_id WHERE poi.purchase_order_id = ? ORDER BY poi.id`).all(poId);
}

function poRow(id, tenantId) {
  const po = db.prepare(`SELECT po.*, s.name AS supplier_name, s.email AS supplier_email, w.name AS warehouse_name, w.code AS warehouse_code,
      ru.username AS requested_by_username, au.username AS approved_by_username
    FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id
    LEFT JOIN users ru ON ru.id = po.requested_by LEFT JOIN users au ON au.id = po.approved_by
    WHERE po.id = ? AND po.tenant_id = ?`).get(id, tenantId);
  if (!po) return null;
  return {
    ...po,
    items: poItems(id),
    grns: db.prepare('SELECT * FROM goods_received_notes WHERE purchase_order_id = ? AND tenant_id = ? ORDER BY id DESC').all(id, tenantId),
    payments: db.prepare('SELECT * FROM supplier_payments WHERE purchase_order_id = ? AND tenant_id = ? ORDER BY id DESC').all(id, tenantId),
  };
}

function parsePoItems(rawItems) {
  if (!Array.isArray(rawItems) || !rawItems.length) fail(400, 'At least one purchase order item is required');
  const seen = new Set();
  return rawItems.map((raw) => {
    const itemId = intVal(raw.item_id, 'item_id', { min: 1, required: true });
    if (seen.has(itemId)) fail(400, 'Duplicate item in purchase order');
    seen.add(itemId);
    return {
      itemId,
      quantity: intVal(raw.quantity, 'quantity', { min: 1, max: 1000000, required: true }),
      unitCost: moneyVal(raw.unit_cost ?? raw.unit_cost_cents, 'unit_cost'),
    };
  });
}

warehouseProcurementRouter.get('/purchase-orders', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['po.tenant_id = ?'];
  const params = [req.tenantId];
  const sc = warehouseScopeSql(req, 'po');
  if (sc.sql) { cond.push(sc.sql.replace(/^ AND /, '')); params.push(...sc.params); }
  if (req.query.status) { cond.push('po.status = ?'); params.push(enumVal(req.query.status, ['draft', 'approved', 'partially_received', 'received', 'cancelled'], 'status')); }
  if (req.query.supplier_id) { cond.push('po.supplier_id = ?'); params.push(intVal(req.query.supplier_id, 'supplier_id', { min: 1 })); }
  if (req.query.warehouse_id) { cond.push('po.warehouse_id = ?'); params.push(requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 })).id); }
  if (req.query.q) { cond.push('(po.po_number LIKE ? OR s.name LIKE ?)'); const q = `%${req.query.q}%`; params.push(q, q); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT po.*, s.name AS supplier_name, w.name AS warehouse_name, w.code AS warehouse_code,
      (SELECT COUNT(*) FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS line_count
    FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN warehouses w ON w.id = po.warehouse_id
    ${where} ORDER BY po.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseProcurementRouter.post('/purchase-orders', write, asyncHandler((req, res) => {
  const supplierId = intVal(req.body.supplier_id, 'supplier_id', { min: 1, required: true });
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').get(supplierId, req.tenantId);
  if (!supplier) fail(404, 'Supplier not found');
  if (!supplier.active) fail(400, 'Supplier is inactive');
  const warehouseId = intVal(req.body.warehouse_id, 'warehouse_id', { min: 1, required: true });
  requireAccessibleWarehouse(req, warehouseId, { write: true });
  const lines = parsePoItems(req.body.items);
  for (const line of lines) requireItem(req.tenantId, line.itemId);
  const taxRate = Number(req.body.tax_rate ?? 0);
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) fail(400, 'tax_rate must be between 0 and 100');
  const subtotal = lines.reduce((a, l) => a + l.quantity * l.unitCost, 0);
  const tax = Math.round(subtotal * taxRate / 100);
  const expectedAt = parseDate(req.body.expected_at, 'expected_at');
  const id = withTx(() => {
    const ts = now();
    const poNumber = nextDocNumber('purchase_orders', 'po_number', 'PO', req.tenantId);
    const r = db.prepare(`INSERT INTO purchase_orders
      (tenant_id, po_number, supplier_id, warehouse_id, status, subtotal_cents, tax_cents, total_cents, paid_cents, currency, expected_at,
       notes, requested_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`).run(
      req.tenantId, poNumber, supplierId, warehouseId, subtotal, tax, subtotal + tax, 'USD', expectedAt,
      strVal(req.body.notes, 'notes', { max: 1000 }), req.user.id, ts, ts);
    const pid = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO purchase_order_items (tenant_id, purchase_order_id, item_id, quantity, unit_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const l of lines) ins.run(req.tenantId, pid, l.itemId, l.quantity, l.unitCost, ts);
    return pid;
  });
  audit(req.user.id, 'purchase_order.create', 'purchase_order', id, { supplier_id: supplierId, total_cents: subtotal + tax }, req.ip);
  res.status(201).json({ purchase_order: poRow(id, req.tenantId) });
}));

warehouseProcurementRouter.get('/purchase-orders/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const po = poRow(id, req.tenantId);
  if (!po) fail(404, 'Purchase order not found');
  requireAccessibleWarehouse(req, po.warehouse_id);
  res.json({ purchase_order: po });
}));

warehouseProcurementRouter.put('/purchase-orders/:id', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!po) fail(404, 'Purchase order not found');
  if (po.status !== 'draft') fail(400, 'Only draft purchase orders can be edited');
  requireAccessibleWarehouse(req, po.warehouse_id, { write: true });
  const lines = req.body.items !== undefined ? parsePoItems(req.body.items) : null;
  for (const line of lines || []) requireItem(req.tenantId, line.itemId);
  const supplierId = req.body.supplier_id !== undefined ? intVal(req.body.supplier_id, 'supplier_id', { min: 1, required: true }) : po.supplier_id;
  if (!db.prepare('SELECT id FROM suppliers WHERE id = ? AND tenant_id = ? AND active = 1').get(supplierId, req.tenantId)) fail(400, 'Invalid or inactive supplier');
  const warehouseId = req.body.warehouse_id !== undefined ? intVal(req.body.warehouse_id, 'warehouse_id', { min: 1, required: true }) : po.warehouse_id;
  requireAccessibleWarehouse(req, warehouseId, { write: true });
  withTx(() => {
    const ts = now();
    if (lines) {
      db.prepare('DELETE FROM purchase_order_items WHERE purchase_order_id = ?').run(id);
      const ins = db.prepare('INSERT INTO purchase_order_items (tenant_id, purchase_order_id, item_id, quantity, unit_cost_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const l of lines) ins.run(req.tenantId, id, l.itemId, l.quantity, l.unitCost, ts);
    }
    const items = poItems(id);
    const subtotal = items.reduce((a, l) => a + l.quantity * l.unit_cost_cents, 0);
    const tax = po.tax_cents && po.subtotal_cents ? Math.round(subtotal * (po.tax_cents / po.subtotal_cents)) : 0;
    db.prepare(`UPDATE purchase_orders SET supplier_id=?, warehouse_id=?, subtotal_cents=?, tax_cents=?, total_cents=?,
      expected_at=?, notes=?, updated_at=? WHERE id=? AND tenant_id=?`).run(
      supplierId, warehouseId, subtotal, tax, subtotal + tax,
      req.body.expected_at !== undefined ? parseDate(req.body.expected_at, 'expected_at') : po.expected_at,
      req.body.notes !== undefined ? strVal(req.body.notes, 'notes', { max: 1000 }) : po.notes, ts, id, req.tenantId);
  });
  audit(req.user.id, 'purchase_order.update', 'purchase_order', id, {}, req.ip);
  res.json({ purchase_order: poRow(id, req.tenantId) });
}));

warehouseProcurementRouter.post('/purchase-orders/:id/approve', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!po) fail(404, 'Purchase order not found');
  if (po.status !== 'draft') fail(400, `Only draft purchase orders can be approved (current: ${po.status})`);
  const ts = now();
  db.prepare("UPDATE purchase_orders SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?").run(req.user.id, ts, ts, id);
  audit(req.user.id, 'purchase_order.approve', 'purchase_order', id, { total_cents: po.total_cents }, req.ip);
  res.json({ purchase_order: poRow(id, req.tenantId) });
}));

warehouseProcurementRouter.post('/purchase-orders/:id/cancel', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!po) fail(404, 'Purchase order not found');
  if (!['draft', 'approved'].includes(po.status)) fail(400, 'Only draft or approved purchase orders without receipts can be cancelled');
  const received = db.prepare('SELECT COALESCE(SUM(received_qty),0) AS q FROM purchase_order_items WHERE purchase_order_id = ?').get(id).q;
  if (received > 0) fail(400, 'Purchase order has received stock and cannot be cancelled');
  db.prepare("UPDATE purchase_orders SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), id);
  audit(req.user.id, 'purchase_order.cancel', 'purchase_order', id, {}, req.ip);
  res.json({ purchase_order: poRow(id, req.tenantId) });
}));

/* ---------------------------------- GRN ---------------------------------- */

warehouseProcurementRouter.post('/purchase-orders/:id/grn', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!po) fail(404, 'Purchase order not found');
  if (!['approved', 'partially_received'].includes(po.status)) fail(400, `Purchase order cannot receive goods in status ${po.status}`);
  const warehouseId = po.warehouse_id;
  requireAccessibleWarehouse(req, warehouseId, { write: true });
  const rawLines = Array.isArray(req.body.items) ? req.body.items : [];
  if (!rawLines.length) fail(400, 'At least one received item is required');
  const poLines = poItems(id);
  const allSerials = [];
  const prepared = rawLines.map((raw) => {
    const poItemId = intVal(raw.po_item_id, 'po_item_id', { min: 1, required: true });
    const poLine = poLines.find((l) => l.id === poItemId);
    if (!poLine) fail(400, 'Purchase order line does not belong to this purchase order');
    const quantity = intVal(raw.quantity, 'quantity', { min: 1, max: 1000000, required: true });
    const pending = poLine.quantity - poLine.received_qty;
    if (quantity > pending) fail(400, `Cannot receive ${quantity} of ${poLine.item_name}; only ${pending} pending`);
    const item = requireItem(req.tenantId, poLine.item_id);
    const serials = normalizeSerials(raw.serial_numbers || []);
    if (item.is_serialized) {
      if (serials.length !== quantity) fail(400, `Serialized item ${item.sku} requires ${quantity} serial number(s)`);
    } else if (serials.length && serials.length !== quantity) {
      fail(400, `Expected ${quantity} serial numbers for ${item.sku}`);
    }
    for (const sn of serials) {
      if (allSerials.includes(sn)) fail(400, `Duplicate serial number in GRN: ${sn}`);
      allSerials.push(sn);
    }
    const unitCost = raw.unit_cost !== undefined ? moneyVal(raw.unit_cost, 'unit_cost') : poLine.unit_cost_cents;
    return { poLine, item, quantity, unitCost, serials,
      batchNo: strVal(raw.batch_no, 'batch_no', { max: 60 }), warrantyExpiresAt: warrantyFromBody(raw, item) };
  });
  const grnId = withTx(() => {
    const ts = now();
    assertSerialsAvailable(req.tenantId, allSerials);
    const grnNumber = nextDocNumber('goods_received_notes', 'grn_number', 'GRN', req.tenantId);
    const gr = db.prepare(`INSERT INTO goods_received_notes
      (tenant_id, grn_number, purchase_order_id, supplier_id, warehouse_id, invoice_number, notes, received_by, received_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.tenantId, grnNumber, id, po.supplier_id, warehouseId,
      strVal(req.body.invoice_number, 'invoice_number', { max: 80 }), strVal(req.body.notes, 'notes', { max: 1000 }),
      req.user.id, ts, ts);
    const gid = Number(gr.lastInsertRowid);
    const insItem = db.prepare(`INSERT INTO grn_items (tenant_id, grn_id, po_item_id, item_id, quantity, unit_cost_cents, batch_no,
      warranty_expires_at, serial_numbers_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const line of prepared) {
      insItem.run(req.tenantId, gid, line.poLine.id, line.item.id, line.quantity, line.unitCost, line.batchNo,
        line.warrantyExpiresAt, JSON.stringify(line.serials), ts);
      applyStockDelta({ tenantId: req.tenantId, warehouseId, itemId: line.item.id, delta: line.quantity, movementType: 'grn_receipt',
        unitCost: line.unitCost, refType: 'goods_received_note', refId: String(gid), notes: `GRN ${grnNumber} for PO ${po.po_number}`, userId: req.user.id });
      for (const sn of line.serials) {
        registerReceivedSerial({ tenantId: req.tenantId, itemId: line.item.id, warehouseId, serialNumber: sn, batchNo: line.batchNo,
          purchaseCostCents: line.unitCost, warrantyExpiresAt: line.warrantyExpiresAt, status: 'available' });
      }
      db.prepare('UPDATE purchase_order_items SET received_qty = received_qty + ? WHERE id = ?').run(line.quantity, line.poLine.id);
    }
    const remaining = db.prepare('SELECT COALESCE(SUM(quantity - received_qty),0) AS q FROM purchase_order_items WHERE purchase_order_id = ?').get(id).q;
    db.prepare('UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?').run(remaining > 0 ? 'partially_received' : 'received', ts, id);
    return gid;
  });
  audit(req.user.id, 'goods_received.create', 'goods_received_note', grnId,
    { purchase_order_id: id, warehouse_id: warehouseId, lines: prepared.length }, req.ip);
  evaluateStockAlerts(req.tenantId, warehouseId);
  res.status(201).json({ grn: grnRow(grnId, req.tenantId), purchase_order: poRow(id, req.tenantId) });
}));

function grnRow(id, tenantId) {
  const grn = db.prepare(`SELECT g.*, po.po_number, s.name AS supplier_name, w.name AS warehouse_name, w.code AS warehouse_code,
      u.username AS received_by_username
    FROM goods_received_notes g JOIN purchase_orders po ON po.id = g.purchase_order_id JOIN suppliers s ON s.id = g.supplier_id
    JOIN warehouses w ON w.id = g.warehouse_id LEFT JOIN users u ON u.id = g.received_by WHERE g.id = ? AND g.tenant_id = ?`).get(id, tenantId);
  if (!grn) return null;
  grn.items = db.prepare(`SELECT gi.*, i.sku, i.name AS item_name FROM grn_items gi JOIN inventory_items i ON i.id = gi.item_id WHERE gi.grn_id = ?`).all(id)
    .map((r) => ({ ...r, serial_numbers: (() => { try { return JSON.parse(r.serial_numbers_json || '[]'); } catch { return []; } })() }));
  return grn;
}

warehouseProcurementRouter.get('/goods-received', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['g.tenant_id = ?'];
  const params = [req.tenantId];
  const allowed = assignedWarehouseIds(req.user);
  if (allowed !== null) {
    if (!allowed.size) cond.push('0');
    else { cond.push(`g.warehouse_id IN (${[...allowed].map(() => '?').join(',')})`); params.push(...allowed); }
  }
  if (req.query.purchase_order_id) { cond.push('g.purchase_order_id = ?'); params.push(intVal(req.query.purchase_order_id, 'purchase_order_id', { min: 1 })); }
  if (req.query.warehouse_id) { cond.push('g.warehouse_id = ?'); params.push(requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 })).id); }
  if (req.query.q) { cond.push('(g.grn_number LIKE ? OR g.invoice_number LIKE ? OR po.po_number LIKE ?)'); const q = `%${req.query.q}%`; params.push(q, q, q); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT g.*, po.po_number, s.name AS supplier_name, w.name AS warehouse_name, w.code AS warehouse_code,
      (SELECT COUNT(*) FROM grn_items gi WHERE gi.grn_id = g.id) AS line_count
    FROM goods_received_notes g JOIN purchase_orders po ON po.id = g.purchase_order_id JOIN suppliers s ON s.id = g.supplier_id
    JOIN warehouses w ON w.id = g.warehouse_id ${where} ORDER BY g.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM goods_received_notes g JOIN purchase_orders po ON po.id = g.purchase_order_id ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseProcurementRouter.get('/goods-received/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const grn = grnRow(id, req.tenantId);
  if (!grn) fail(404, 'Goods received note not found');
  requireAccessibleWarehouse(req, grn.warehouse_id);
  res.json({ grn });
}));

/* ---------------------------- Supplier payments --------------------------- */

warehouseProcurementRouter.get('/supplier-payments', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['p.tenant_id = ?'];
  const params = [req.tenantId];
  if (req.query.supplier_id) { cond.push('p.supplier_id = ?'); params.push(intVal(req.query.supplier_id, 'supplier_id', { min: 1 })); }
  if (req.query.purchase_order_id) { cond.push('p.purchase_order_id = ?'); params.push(intVal(req.query.purchase_order_id, 'purchase_order_id', { min: 1 })); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT p.*, s.name AS supplier_name, po.po_number, u.username AS created_by_username
    FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN purchase_orders po ON po.id = p.purchase_order_id
    LEFT JOIN users u ON u.id = p.created_by ${where} ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM supplier_payments p ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseProcurementRouter.post('/supplier-payments', finance, asyncHandler((req, res) => {
  const supplierId = intVal(req.body.supplier_id, 'supplier_id', { min: 1, required: true });
  const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').get(supplierId, req.tenantId);
  if (!supplier) fail(404, 'Supplier not found');
  const amount = moneyVal(req.body.amount, 'amount', { required: true });
  if (amount <= 0) fail(400, 'amount must be greater than zero');
  const poId = req.body.purchase_order_id ? intVal(req.body.purchase_order_id, 'purchase_order_id', { min: 1 }) : null;
  const method = enumVal(req.body.method, ['bank_transfer', 'cash', 'cheque', 'card', 'mobile_wallet', 'other'], 'method', 'bank_transfer');
  const paidAt = req.body.paid_at ? parseDate(req.body.paid_at, 'paid_at') : now();
  const id = withTx(() => {
    const ts = now();
    if (poId) {
      const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND tenant_id = ?').get(poId, req.tenantId);
      if (!po) fail(404, 'Purchase order not found');
      if (po.supplier_id !== supplierId) fail(400, 'Purchase order does not belong to this supplier');
      if (po.status === 'cancelled') fail(400, 'Cannot pay a cancelled purchase order');
      if (po.paid_cents + amount > po.total_cents) fail(400, 'Payment exceeds the outstanding balance of the purchase order');
      db.prepare('UPDATE purchase_orders SET paid_cents = paid_cents + ?, updated_at = ? WHERE id = ?').run(amount, ts, poId);
    }
    const r = db.prepare(`INSERT INTO supplier_payments (tenant_id, supplier_id, purchase_order_id, amount_cents, method, reference_no,
      notes, paid_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      req.tenantId, supplierId, poId, amount, method, strVal(req.body.reference_no, 'reference_no', { max: 100 }),
      strVal(req.body.notes, 'notes', { max: 1000 }), paidAt, req.user.id, ts);
    return Number(r.lastInsertRowid);
  });
  audit(req.user.id, 'supplier_payment.create', 'supplier_payment', id, { supplier_id: supplierId, purchase_order_id: poId, amount_cents: amount }, req.ip);
  res.status(201).json({ payment: db.prepare('SELECT * FROM supplier_payments WHERE id = ?').get(id) });
}));

/* ---------------------------- Purchase returns ---------------------------- */

function returnRow(id, tenantId) {
  const ret = db.prepare(`SELECT r.*, s.name AS supplier_name, w.name AS warehouse_name, w.code AS warehouse_code, po.po_number
    FROM purchase_returns r JOIN suppliers s ON s.id = r.supplier_id JOIN warehouses w ON w.id = r.warehouse_id
    LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id WHERE r.id = ? AND r.tenant_id = ?`).get(id, tenantId);
  if (!ret) return null;
  ret.items = db.prepare(`SELECT ri.*, i.sku, i.name AS item_name FROM purchase_return_items ri
    JOIN inventory_items i ON i.id = ri.item_id WHERE ri.purchase_return_id = ?`).all(id);
  return ret;
}

warehouseProcurementRouter.get('/purchase-returns', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['r.tenant_id = ?'];
  const params = [req.tenantId];
  const allowed = assignedWarehouseIds(req.user);
  if (allowed !== null) {
    if (!allowed.size) cond.push('0');
    else { cond.push(`r.warehouse_id IN (${[...allowed].map(() => '?').join(',')})`); params.push(...allowed); }
  }
  if (req.query.status) { cond.push('r.status = ?'); params.push(enumVal(req.query.status, ['pending', 'completed', 'cancelled'], 'status')); }
  if (req.query.supplier_id) { cond.push('r.supplier_id = ?'); params.push(intVal(req.query.supplier_id, 'supplier_id', { min: 1 })); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT r.*, s.name AS supplier_name, w.name AS warehouse_name, w.code AS warehouse_code, po.po_number
    FROM purchase_returns r JOIN suppliers s ON s.id = r.supplier_id JOIN warehouses w ON w.id = r.warehouse_id
    LEFT JOIN purchase_orders po ON po.id = r.purchase_order_id ${where} ORDER BY r.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM purchase_returns r ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseProcurementRouter.get('/purchase-returns/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const ret = returnRow(id, req.tenantId);
  if (!ret) fail(404, 'Purchase return not found');
  requireAccessibleWarehouse(req, ret.warehouse_id);
  res.json({ purchase_return: ret });
}));

warehouseProcurementRouter.post('/purchase-returns', write, asyncHandler((req, res) => {
  const supplierId = intVal(req.body.supplier_id, 'supplier_id', { min: 1, required: true });
  if (!db.prepare('SELECT id FROM suppliers WHERE id = ? AND tenant_id = ?').get(supplierId, req.tenantId)) fail(404, 'Supplier not found');
  const warehouseId = intVal(req.body.warehouse_id, 'warehouse_id', { min: 1, required: true });
  requireAccessibleWarehouse(req, warehouseId, { write: true });
  const poId = req.body.purchase_order_id ? intVal(req.body.purchase_order_id, 'purchase_order_id', { min: 1 }) : null;
  if (poId) {
    const po = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND tenant_id = ?').get(poId, req.tenantId);
    if (!po) fail(404, 'Purchase order not found');
    if (po.supplier_id !== supplierId) fail(400, 'Purchase order does not belong to this supplier');
  }
  const rawItems = Array.isArray(req.body.items) ? req.body.items : [];
  if (!rawItems.length) fail(400, 'At least one return item is required');
  const lines = rawItems.map((raw) => {
    const itemId = intVal(raw.item_id, 'item_id', { min: 1, required: true });
    const item = requireItem(req.tenantId, itemId);
    const quantity = intVal(raw.quantity, 'quantity', { min: 1, max: 1000000, required: true });
    const unitCost = raw.unit_cost !== undefined ? moneyVal(raw.unit_cost, 'unit_cost') : (item.cost_cents || 0);
    return { itemId, item, quantity, unitCost };
  });
  const id = withTx(() => {
    const ts = now();
    for (const l of lines) {
      const stock = db.prepare('SELECT quantity, reserved_qty FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
        .get(req.tenantId, warehouseId, l.itemId);
      const available = (stock?.quantity || 0) - (stock?.reserved_qty || 0);
      if (available < l.quantity) fail(400, `Insufficient stock for ${l.item.sku} (available ${available})`);
    }
    const returnNumber = nextDocNumber('purchase_returns', 'return_number', 'RET', req.tenantId);
    const total = lines.reduce((a, l) => a + l.quantity * l.unitCost, 0);
    const r = db.prepare(`INSERT INTO purchase_returns (tenant_id, return_number, supplier_id, purchase_order_id, warehouse_id, reason,
      status, total_cents, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`).run(
      req.tenantId, returnNumber, supplierId, poId, warehouseId, strVal(req.body.reason, 'reason', { max: 500 }),
      total, req.user.id, ts, ts);
    const rid = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO purchase_return_items (tenant_id, purchase_return_id, item_id, quantity, unit_cost_cents) VALUES (?, ?, ?, ?, ?)');
    for (const l of lines) ins.run(req.tenantId, rid, l.itemId, l.quantity, l.unitCost);
    return rid;
  });
  audit(req.user.id, 'purchase_return.create', 'purchase_return', id, { supplier_id: supplierId, warehouse_id: warehouseId }, req.ip);
  res.status(201).json({ purchase_return: returnRow(id, req.tenantId) });
}));

warehouseProcurementRouter.post('/purchase-returns/:id/complete', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const ret = db.prepare('SELECT * FROM purchase_returns WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!ret) fail(404, 'Purchase return not found');
  requireAccessibleWarehouse(req, ret.warehouse_id, { write: true });
  if (ret.status !== 'pending') fail(400, 'Only pending returns can be completed');
  withTx(() => {
    const lines = db.prepare('SELECT * FROM purchase_return_items WHERE purchase_return_id = ?').all(id);
    for (const l of lines) {
      applyStockDelta({ tenantId: req.tenantId, warehouseId: ret.warehouse_id, itemId: l.item_id, delta: -l.quantity,
        movementType: 'return_to_supplier', unitCost: l.unit_cost_cents, refType: 'purchase_return', refId: String(id),
        notes: `Return ${ret.return_number} to supplier`, userId: req.user.id });
    }
    const ts = now();
    db.prepare("UPDATE purchase_returns SET status = 'completed', completed_by = ?, completed_at = ?, updated_at = ? WHERE id = ?").run(req.user.id, ts, ts, id);
  });
  audit(req.user.id, 'purchase_return.complete', 'purchase_return', id, {}, req.ip);
  evaluateStockAlerts(req.tenantId, ret.warehouse_id);
  res.json({ purchase_return: returnRow(id, req.tenantId) });
}));

warehouseProcurementRouter.post('/purchase-returns/:id/cancel', manage, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const ret = db.prepare('SELECT * FROM purchase_returns WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!ret) fail(404, 'Purchase return not found');
  if (ret.status !== 'pending') fail(400, 'Only pending returns can be cancelled');
  db.prepare("UPDATE purchase_returns SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now(), id);
  audit(req.user.id, 'purchase_return.cancel', 'purchase_return', id, {}, req.ip);
  res.json({ purchase_return: returnRow(id, req.tenantId) });
}));
