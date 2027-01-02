import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { requireRoles } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, boolVal, paginate } from '../lib/http.js';
import {
  MANAGER_ROLES, STOCK_WRITE_ROLES, READ_ROLES, withTx, nextDocNumber, requireAccessibleWarehouse,
  requireWarehouse, assignedWarehouseIds, requireItem, getDefaultWarehouse, applyStockDelta, setStockBucket,
  ensureStockRow, evaluateStockAlerts, normalizeSerials, registerReceivedSerial,
} from '../services/warehouse.js';

export const warehouseTransfersRouter = Router();
const write = requireRoles(...STOCK_WRITE_ROLES);
const read = requireRoles(...READ_ROLES);
const manage = requireRoles(...MANAGER_ROLES);

/* ------------------------------ Transfers -------------------------------- */

function transferItems(transferId) {
  return db.prepare(`SELECT ti.*, i.sku, i.name AS item_name, i.is_serialized, i.unit
    FROM stock_transfer_items ti JOIN inventory_items i ON i.id = ti.item_id
    WHERE ti.transfer_id = ? ORDER BY ti.id`).all(transferId);
}

function transferRow(id, tenantId) {
  const t = db.prepare(`SELECT t.*, wf.code AS from_code, wf.name AS from_name, wt.code AS to_code, wt.name AS to_name,
      ru.username AS requested_by_username, au.username AS approved_by_username
    FROM stock_transfers t JOIN warehouses wf ON wf.id = t.from_warehouse_id JOIN warehouses wt ON wt.id = t.to_warehouse_id
    LEFT JOIN users ru ON ru.id = t.requested_by LEFT JOIN users au ON au.id = t.approved_by
    WHERE t.id = ? AND t.tenant_id = ?`).get(id, tenantId);
  if (!t) return null;
  return { ...t, items: transferItems(id) };
}

function scopeTransfer(req, alias = 't') {
  const allowed = assignedWarehouseIds(req.user);
  if (allowed === null) return { sql: '', params: [] };
  if (!allowed.size) return { sql: ' AND 0', params: [] };
  const ph = allowed.map(() => '?').join(',');
  return { sql: ` AND (${alias}.from_warehouse_id IN (${ph}) OR ${alias}.to_warehouse_id IN (${ph}))`, params: [...allowed, ...allowed] };
}

warehouseTransfersRouter.get('/transfers', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['t.tenant_id = ?'];
  const params = [req.tenantId];
  const sc = scopeTransfer(req, 't');
  if (sc.sql) { cond.push(sc.sql.replace(/^ AND /, '')); params.push(...sc.params); }
  if (req.query.status) { cond.push('t.status = ?'); params.push(enumVal(req.query.status, ['pending', 'approved', 'in_transit', 'partially_received', 'received', 'cancelled'], 'status')); }
  if (req.query.from_warehouse_id) { cond.push('t.from_warehouse_id = ?'); params.push(intVal(req.query.from_warehouse_id, 'from_warehouse_id', { min: 1 })); }
  if (req.query.to_warehouse_id) { cond.push('t.to_warehouse_id = ?'); params.push(intVal(req.query.to_warehouse_id, 'to_warehouse_id', { min: 1 })); }
  if (req.query.q) { cond.push('t.transfer_number LIKE ?'); params.push(`%${req.query.q}%`); }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT t.*, wf.code AS from_code, wf.name AS from_name, wt.code AS to_code, wt.name AS to_name,
      ru.username AS requested_by_username, (SELECT COUNT(*) FROM stock_transfer_items ti WHERE ti.transfer_id = t.id) AS line_count
    FROM stock_transfers t JOIN warehouses wf ON wf.id = t.from_warehouse_id JOIN warehouses wt ON wt.id = t.to_warehouse_id
    LEFT JOIN users ru ON ru.id = t.requested_by ${where} ORDER BY t.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM stock_transfers t ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseTransfersRouter.post('/transfers', write, asyncHandler((req, res) => {
  const fromId = intVal(req.body.from_warehouse_id, 'from_warehouse_id', { min: 1, required: true });
  const toId = intVal(req.body.to_warehouse_id, 'to_warehouse_id', { min: 1, required: true });
  if (fromId === toId) fail(400, 'Source and destination warehouses must differ');
  requireAccessibleWarehouse(req, fromId, { write: true });
  requireAccessibleWarehouse(req, toId, { write: true });
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  if (!items.length) fail(400, 'At least one transfer item is required');
  const notes = strVal(req.body.notes, 'notes', { max: 1000 });
  const lines = [];
  const seen = new Set();
  for (const raw of items) {
    const itemId = intVal(raw.item_id, 'item_id', { min: 1, required: true });
    const quantity = intVal(raw.quantity, 'quantity', { min: 1, max: 1000000, required: true });
    if (seen.has(itemId)) fail(400, 'Duplicate item in transfer');
    seen.add(itemId);
    const item = requireItem(req.tenantId, itemId);
    if (!item.active) fail(400, `Item ${item.sku} is inactive`);
    lines.push({ itemId, quantity, item });
  }
  const id = withTx(() => {
    for (const line of lines) {
      const row = db.prepare('SELECT quantity, reserved_qty FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
        .get(req.tenantId, fromId, line.itemId);
      const available = (row?.quantity || 0) - (row?.reserved_qty || 0);
      if (available < line.quantity) fail(400, `Insufficient stock for ${line.item.sku} at source warehouse (available ${available})`);
    }
    const ts = now();
    const transferNumber = nextDocNumber('stock_transfers', 'transfer_number', 'TR', req.tenantId);
    const r = db.prepare(`INSERT INTO stock_transfers
      (tenant_id, transfer_number, from_warehouse_id, to_warehouse_id, status, notes, requested_by, requested_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`)
      .run(req.tenantId, transferNumber, fromId, toId, notes, req.user.id, ts, ts, ts);
    const tid = Number(r.lastInsertRowid);
    const ins = db.prepare('INSERT INTO stock_transfer_items (tenant_id, transfer_id, item_id, quantity, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const line of lines) ins.run(req.tenantId, tid, line.itemId, line.quantity, ts);
    return tid;
  });
  audit(req.user.id, 'inventory.transfer.create', 'stock_transfer', id, { from: fromId, to: toId, items: lines.length }, req.ip);
  res.status(201).json({ transfer: transferRow(id, req.tenantId) });
}));

warehouseTransfersRouter.get('/transfers/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const t = transferRow(id, req.tenantId);
  if (!t) fail(404, 'Transfer not found');
  requireAccessibleWarehouse(req, t.from_warehouse_id);
  requireAccessibleWarehouse(req, t.to_warehouse_id);
  res.json({ transfer: t, activity: db.prepare(`SELECT a.id, a.action, a.entity_type, a.entity_id, a.details, a.created_at, a.user_id
    FROM audit_logs a JOIN users u ON u.id = a.user_id AND u.tenant_id = ?
    WHERE a.entity_type = 'stock_transfer' AND a.entity_id = ? ORDER BY a.id DESC LIMIT 50`).all(req.tenantId, String(id)) });
}));

warehouseTransfersRouter.post('/transfers/:id/approve', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const t = db.prepare('SELECT * FROM stock_transfers WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!t) fail(404, 'Transfer not found');
  const isManager = MANAGER_ROLES.includes(req.user.role) ||
    db.prepare("SELECT id FROM warehouse_users WHERE tenant_id = ? AND warehouse_id = ? AND user_id = ? AND role = 'manager'")
      .get(req.tenantId, t.from_warehouse_id, req.user.id);
  if (!isManager) fail(403, 'Only an administrator or the source warehouse manager can approve transfers');
  if (t.status !== 'pending') fail(400, `Transfer cannot be approved from status ${t.status}`);
  withTx(() => {
    for (const line of transferItems(id)) {
      const row = db.prepare('SELECT quantity, reserved_qty FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
        .get(req.tenantId, t.from_warehouse_id, line.item_id);
      const available = (row?.quantity || 0) - (row?.reserved_qty || 0);
      if (available < line.quantity) fail(400, `Insufficient stock for item ${line.sku} at source warehouse`);
    }
    const ts = now();
    db.prepare("UPDATE stock_transfers SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?").run(req.user.id, ts, ts, id);
  });
  audit(req.user.id, 'inventory.transfer.approve', 'stock_transfer', id, {}, req.ip);
  res.json({ transfer: transferRow(id, req.tenantId) });
}));

warehouseTransfersRouter.post('/transfers/:id/dispatch', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const t = db.prepare('SELECT * FROM stock_transfers WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!t) fail(404, 'Transfer not found');
  requireAccessibleWarehouse(req, t.from_warehouse_id, { write: true });
  if (!['approved', 'in_transit', 'partially_received'].includes(t.status)) fail(400, `Transfer cannot be dispatched from status ${t.status}`);
  const existing = transferItems(id);
  const reqLines = Array.isArray(req.body.items) && req.body.items.length
    ? req.body.items.map((l) => ({ item_id: intVal(l.item_id, 'item_id', { min: 1, required: true }), quantity: intVal(l.quantity, 'quantity', { min: 1, max: 1000000, required: true }), serial_numbers: l.serial_numbers }))
    : existing.filter((l) => l.quantity - l.dispatched_qty > 0).map((l) => ({ item_id: l.item_id, quantity: l.quantity - l.dispatched_qty }));
  if (!reqLines.length) fail(400, 'Nothing left to dispatch');
  withTx(() => {
    const ts = now();
    for (const line of reqLines) {
      const row = existing.find((l) => l.item_id === line.item_id);
      if (!row) fail(400, 'Item is not part of this transfer');
      const remaining = row.quantity - row.dispatched_qty;
      if (line.quantity > remaining) fail(400, `Cannot dispatch ${line.quantity} of ${row.sku}; only ${remaining} remaining`);
      const item = requireItem(req.tenantId, row.item_id);
      let serialRows = [];
      if (item.is_serialized) {
        const wanted = normalizeSerials(line.serial_numbers || []);
        if (wanted.length) {
          if (wanted.length !== line.quantity) fail(400, `Expected ${line.quantity} serial numbers for ${row.sku}`);
          for (const sn of wanted) {
            const sr = db.prepare('SELECT * FROM inventory_serials WHERE tenant_id = ? AND serial_number = ?').get(req.tenantId, sn);
            if (!sr || sr.item_id !== item.id || sr.warehouse_id !== t.from_warehouse_id) fail(400, `Serial ${sn} is not available in source warehouse`);
            if (sr.status !== 'available') fail(409, `Serial ${sn} is not available`);
            serialRows.push(sr);
          }
        } else {
          serialRows = db.prepare(`SELECT * FROM inventory_serials WHERE tenant_id = ? AND item_id = ? AND warehouse_id = ? AND status = 'available'
            ORDER BY id LIMIT ?`).all(req.tenantId, item.id, t.from_warehouse_id, line.quantity);
          if (serialRows.length < line.quantity) fail(400, `Insufficient available serials for ${row.sku}`);
        }
      }
      applyStockDelta({ tenantId: req.tenantId, warehouseId: t.from_warehouse_id, itemId: item.id, delta: -line.quantity,
        movementType: 'transfer_out', refType: 'stock_transfer', refId: String(id), notes: `Dispatched ${t.transfer_number}`, userId: req.user.id });
      setStockBucket({ tenantId: req.tenantId, warehouseId: t.from_warehouse_id, itemId: item.id, bucket: 'in_transit_qty', delta: line.quantity,
        movementType: 'transfer_out_transit', refType: 'stock_transfer', refId: String(id), userId: req.user.id });
      ensureStockRow(req.tenantId, t.to_warehouse_id, item.id, ts);
      db.prepare('UPDATE inventory_stock SET in_transit_qty = in_transit_qty + ?, updated_at = ? WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
        .run(line.quantity, ts, req.tenantId, t.to_warehouse_id, item.id);
      for (const sr of serialRows) {
        db.prepare("UPDATE inventory_serials SET status = 'in_transit', warehouse_id = ?, transfer_id = ?, updated_at = ? WHERE id = ?")
          .run(t.to_warehouse_id, id, ts, sr.id);
      }
      db.prepare('UPDATE stock_transfer_items SET dispatched_qty = dispatched_qty + ? WHERE transfer_id = ? AND item_id = ?')
        .run(line.quantity, id, item.id);
    }
    db.prepare("UPDATE stock_transfers SET status = 'in_transit', dispatched_by = ?, dispatched_at = COALESCE(dispatched_at, ?), updated_at = ? WHERE id = ?")
      .run(req.user.id, ts, ts, id);
  });
  audit(req.user.id, 'inventory.transfer.dispatch', 'stock_transfer', id, { lines: reqLines.length }, req.ip);
  evaluateStockAlerts(req.tenantId, t.from_warehouse_id);
  res.json({ transfer: transferRow(id, req.tenantId) });
}));

warehouseTransfersRouter.post('/transfers/:id/receive', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const t = db.prepare('SELECT * FROM stock_transfers WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!t) fail(404, 'Transfer not found');
  requireAccessibleWarehouse(req, t.to_warehouse_id, { write: true });
  if (!['in_transit', 'partially_received'].includes(t.status)) fail(400, `Transfer cannot be received from status ${t.status}`);
  const existing = transferItems(id);
  const reqLines = Array.isArray(req.body.items) && req.body.items.length
    ? req.body.items.map((l) => ({
      item_id: intVal(l.item_id, 'item_id', { min: 1, required: true }),
      quantity: intVal(l.quantity, 'quantity', { min: 1, max: 1000000, required: true }),
      damaged_qty: intVal(l.damaged_qty, 'damaged_qty', { min: 0, def: 0 }),
    }))
    : existing.filter((l) => l.dispatched_qty - l.received_qty > 0).map((l) => ({ item_id: l.item_id, quantity: l.dispatched_qty - l.received_qty, damaged_qty: 0 }));
  if (!reqLines.length) fail(400, 'Nothing in transit to receive');
  const touched = [];
  withTx(() => {
    const ts = now();
    for (const line of reqLines) {
      const row = existing.find((l) => l.item_id === line.item_id);
      if (!row) fail(400, 'Item is not part of this transfer');
      const outstanding = row.dispatched_qty - row.received_qty;
      if (line.quantity > outstanding) fail(400, `Cannot receive ${line.quantity} of ${row.sku}; only ${outstanding} dispatched and pending`);
      if (line.damaged_qty > line.quantity) fail(400, 'damaged_qty cannot exceed quantity');
      const good = line.quantity - line.damaged_qty;
      const item = requireItem(req.tenantId, row.item_id);
      if (good > 0) {
        applyStockDelta({ tenantId: req.tenantId, warehouseId: t.to_warehouse_id, itemId: item.id, delta: good,
          movementType: 'transfer_receipt', unitCost: (db.prepare('SELECT avg_cost_cents FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
            .get(req.tenantId, t.from_warehouse_id, item.id)?.avg_cost_cents) ?? item.cost_cents ?? 0,
          refType: 'stock_transfer', refId: String(id), notes: `Received ${t.transfer_number}`, userId: req.user.id });
      }
      if (line.damaged_qty > 0) {
        setStockBucket({ tenantId: req.tenantId, warehouseId: t.to_warehouse_id, itemId: item.id, bucket: 'damaged_qty', delta: line.damaged_qty,
          movementType: 'transfer_damage', refType: 'stock_transfer', refId: String(id), notes: `Damaged in transfer ${t.transfer_number}`, userId: req.user.id });
      }
      // adjust transit buckets on both sides without recording extra quantity movements
      db.prepare('UPDATE inventory_stock SET in_transit_qty = MAX(0, in_transit_qty - ?), updated_at = ? WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
        .run(line.quantity, ts, req.tenantId, t.to_warehouse_id, item.id);
      db.prepare('UPDATE inventory_stock SET in_transit_qty = MAX(0, in_transit_qty - ?), updated_at = ? WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
        .run(line.quantity, ts, req.tenantId, t.from_warehouse_id, item.id);
      if (item.is_serialized) {
        const serials = db.prepare("SELECT * FROM inventory_serials WHERE tenant_id = ? AND transfer_id = ? AND item_id = ? AND status = 'in_transit' ORDER BY id LIMIT ?")
          .all(req.tenantId, id, item.id, line.quantity);
        serials.forEach((sr, idx) => {
          const status = idx < good ? 'available' : 'damaged';
          db.prepare('UPDATE inventory_serials SET status = ?, transfer_id = NULL, warehouse_id = ?, updated_at = ? WHERE id = ?')
            .run(status, t.to_warehouse_id, ts, sr.id);
        });
      }
      db.prepare('UPDATE stock_transfer_items SET received_qty = received_qty + ?, damaged_qty = damaged_qty + ? WHERE transfer_id = ? AND item_id = ?')
        .run(line.quantity, line.damaged_qty, id, item.id);
      touched.push(item.id);
    }
    const lines = transferItems(id);
    const allReceived = lines.every((l) => l.received_qty >= l.quantity);
    const anyReceived = lines.some((l) => l.received_qty > 0);
    const status = allReceived ? 'received' : (anyReceived ? 'partially_received' : t.status);
    db.prepare('UPDATE stock_transfers SET status = ?, received_by = ?, received_at = ?, updated_at = ? WHERE id = ?')
      .run(status, req.user.id, allReceived ? ts : null, ts, id);
  });
  audit(req.user.id, 'inventory.transfer.receive', 'stock_transfer', id, { lines: reqLines.length }, req.ip);
  evaluateStockAlerts(req.tenantId, t.to_warehouse_id);
  res.json({ transfer: transferRow(id, req.tenantId) });
}));

warehouseTransfersRouter.post('/transfers/:id/cancel', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const t = db.prepare('SELECT * FROM stock_transfers WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!t) fail(404, 'Transfer not found');
  const isManager = MANAGER_ROLES.includes(req.user.role) ||
    db.prepare("SELECT id FROM warehouse_users WHERE tenant_id = ? AND warehouse_id = ? AND user_id = ? AND role = 'manager'")
      .get(req.tenantId, t.from_warehouse_id, req.user.id);
  if (!isManager) fail(403, 'Only an administrator or the source warehouse manager can cancel transfers');
  if (!['pending', 'approved'].includes(t.status)) fail(400, 'Only pending or approved transfers can be cancelled');
  const dispatched = db.prepare('SELECT COALESCE(SUM(dispatched_qty),0) AS q FROM stock_transfer_items WHERE transfer_id = ?').get(id).q;
  if (dispatched > 0) fail(400, 'Transfer already has dispatched stock and cannot be cancelled');
  const reason = strVal(req.body.reason, 'reason', { max: 500 });
  const ts = now();
  db.prepare("UPDATE stock_transfers SET status = 'cancelled', cancelled_by = ?, cancelled_at = ?, notes = CASE WHEN ? != '' THEN notes || '\nCancelled: ' || ? ELSE notes END, updated_at = ? WHERE id = ?")
    .run(req.user.id, ts, reason, reason, ts, id);
  audit(req.user.id, 'inventory.transfer.cancel', 'stock_transfer', id, { reason }, req.ip);
  res.json({ transfer: transferRow(id, req.tenantId) });
}));

/* --------------------------- Equipment assignments ------------------------ */

function assignmentScope(req, alias = 'a') {
  const allowed = assignedWarehouseIds(req.user);
  if (allowed === null) return { sql: '', params: [] };
  if (!allowed.size) return { sql: ` AND (${alias}.warehouse_id IS NULL AND 0)`, params: [] };
  return { sql: ` AND (${alias}.warehouse_id IS NULL OR ${alias}.warehouse_id IN (${[...allowed].map(() => '?').join(',')}))`, params: [...allowed] };
}

function assignmentRow(id, tenantId) {
  return db.prepare(`SELECT a.*, i.sku, i.name AS item_name, i.category, i.is_serialized, s.account_no, s.full_name, s.phone,
      w.name AS warehouse_name, w.code AS warehouse_code
    FROM asset_assignments a JOIN inventory_items i ON i.id = a.item_id JOIN subscribers s ON s.id = a.subscriber_id
    LEFT JOIN warehouses w ON w.id = a.warehouse_id WHERE a.id = ? AND a.tenant_id = ?`).get(id, tenantId);
}

warehouseTransfersRouter.get('/assignments', read, asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 50);
  const cond = ['a.tenant_id = ?'];
  const params = [req.tenantId];
  const sc = assignmentScope(req, 'a');
  if (sc.sql) { cond.push(sc.sql.replace(/^ AND /, '')); params.push(...sc.params); }
  if (req.query.subscriber_id) { cond.push('a.subscriber_id = ?'); params.push(intVal(req.query.subscriber_id, 'subscriber_id', { min: 1 })); }
  if (req.query.warehouse_id) { cond.push('a.warehouse_id = ?'); params.push(requireAccessibleWarehouse(req, intVal(req.query.warehouse_id, 'warehouse_id', { min: 1 })).id); }
  if (req.query.item_id) { cond.push('a.item_id = ?'); params.push(intVal(req.query.item_id, 'item_id', { min: 1 })); }
  if (req.query.status) { cond.push('a.status = ?'); params.push(enumVal(req.query.status, ['assigned', 'returned', 'replaced'], 'status')); }
  if (req.query.q) {
    cond.push('(a.serial_number LIKE ? OR s.account_no LIKE ? OR s.full_name LIKE ? OR i.name LIKE ?)');
    const q = `%${req.query.q}%`; params.push(q, q, q, q);
  }
  const where = `WHERE ${cond.join(' AND ')}`;
  const data = db.prepare(`SELECT a.*, i.sku, i.name AS item_name, i.category, s.account_no, s.full_name, s.phone,
      w.name AS warehouse_name, w.code AS warehouse_code
    FROM asset_assignments a JOIN inventory_items i ON i.id = a.item_id JOIN subscribers s ON s.id = a.subscriber_id
    LEFT JOIN warehouses w ON w.id = a.warehouse_id ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM asset_assignments a JOIN inventory_items i ON i.id = a.item_id
    JOIN subscribers s ON s.id = a.subscriber_id ${where}`).get(...params).c;
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

warehouseTransfersRouter.get('/assignments/:id', read, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const a = assignmentRow(id, req.tenantId);
  if (!a) fail(404, 'Assignment not found');
  res.json({ assignment: a });
}));

function assignEquipmentInTx({ req, subscriberId, itemId, warehouseId, serialNumber, macAddress = '', ownership = 'isp', notes = '', installedBy = null, replacesId = null }) {
  const ts = now();
  const item = requireItem(req.tenantId, itemId);
  const warehouse = requireAccessibleWarehouse(req, warehouseId, { write: true });
  const subscriber = db.prepare('SELECT id FROM subscribers WHERE id = ? AND tenant_id = ?').get(subscriberId, req.tenantId);
  if (!subscriber) fail(404, 'Subscriber not found');
  if (db.prepare("SELECT id FROM asset_assignments WHERE tenant_id = ? AND serial_number = ? AND status = 'assigned'").get(req.tenantId, serialNumber)) {
    fail(409, 'Serial number is already assigned to a subscriber');
  }
  const reg = db.prepare('SELECT * FROM inventory_serials WHERE tenant_id = ? AND serial_number = ?').get(req.tenantId, serialNumber);
  if (item.is_serialized) {
    if (!reg) fail(404, 'Serial number not found in inventory');
    if (reg.item_id !== item.id) fail(400, 'Serial number does not belong to this item');
    if (reg.warehouse_id !== warehouse.id) fail(400, 'Serial number is not in the selected warehouse');
    if (reg.status !== 'available') fail(409, `Serial number is not available (status: ${reg.status})`);
  } else if (reg) {
    if (reg.item_id !== item.id) fail(409, 'Duplicate serial number');
    if (reg.status !== 'available') fail(409, 'Duplicate serial number');
    if (reg.warehouse_id && reg.warehouse_id !== warehouse.id) fail(409, 'Serial number is in a different warehouse');
  }
  const stock = ensureStockRow(req.tenantId, warehouse.id, item.id, ts);
  if (stock.quantity - stock.reserved_qty < 1) fail(400, 'Item is out of stock in this warehouse');
  const r = db.prepare(`INSERT INTO asset_assignments
    (tenant_id, item_id, subscriber_id, warehouse_id, serial_number, mac_address, ownership, status, assigned_at, installed_by, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'assigned', ?, ?, ?)`)
    .run(req.tenantId, item.id, subscriberId, warehouse.id, serialNumber, macAddress, ownership, ts, installedBy, notes);
  const assignmentId = Number(r.lastInsertRowid);
  if (reg) {
    db.prepare("UPDATE inventory_serials SET status = 'assigned', assignment_id = ?, warehouse_id = ?, mac_address = CASE WHEN ? != '' THEN ? ELSE mac_address END, updated_at = ? WHERE id = ?")
      .run(assignmentId, warehouse.id, macAddress, macAddress, ts, reg.id);
  } else {
    registerReceivedSerial({ tenantId: req.tenantId, itemId: item.id, warehouseId: warehouse.id, serialNumber, macAddress,
      purchaseCostCents: item.cost_cents || 0, status: 'assigned' });
    db.prepare('UPDATE inventory_serials SET assignment_id = ? WHERE tenant_id = ? AND serial_number = ?').run(assignmentId, req.tenantId, serialNumber);
  }
  applyStockDelta({ tenantId: req.tenantId, warehouseId: warehouse.id, itemId: item.id, delta: -1, movementType: 'assignment_out',
    refType: 'asset_assignment', refId: String(assignmentId), notes: `Assigned ${serialNumber} to subscriber #${subscriberId}`, userId: req.user.id });
  if (replacesId) db.prepare('UPDATE asset_assignments SET replaced_by = ? WHERE id = ? AND tenant_id = ?').run(assignmentId, replacesId, req.tenantId);
  return assignmentId;
}

warehouseTransfersRouter.post('/assignments', write, asyncHandler((req, res) => {
  const subscriberId = intVal(req.body.subscriber_id, 'subscriber_id', { min: 1, required: true });
  const itemId = intVal(req.body.item_id, 'item_id', { min: 1, required: true });
  const warehouseId = req.body.warehouse_id
    ? intVal(req.body.warehouse_id, 'warehouse_id', { min: 1 })
    : getDefaultWarehouse(req.tenantId)?.id;
  if (!warehouseId) fail(400, 'warehouse_id is required');
  const serialNumber = strVal(req.body.serial_number, 'serial_number', { max: 100, required: true });
  const ownership = enumVal(req.body.ownership, ['isp', 'customer'], 'ownership', 'isp');
  const id = withTx(() => assignEquipmentInTx({
    req, subscriberId, itemId, warehouseId, serialNumber,
    macAddress: strVal(req.body.mac_address, 'mac_address', { max: 60 }),
    ownership, notes: strVal(req.body.notes, 'notes', { max: 1000 }),
    installedBy: req.body.installed_by ? intVal(req.body.installed_by, 'installed_by', { min: 1 }) : req.user.id,
  }));
  audit(req.user.id, 'inventory.assign', 'asset', id, { item_id: itemId, subscriber_id: subscriberId, serial: serialNumber, warehouse_id: warehouseId }, req.ip);
  evaluateStockAlerts(req.tenantId, warehouseId);
  res.status(201).json({ assignment: assignmentRow(id, req.tenantId) });
}));

function returnEquipmentInTx({ req, assignment, condition = 'good', warehouseId, notes = '' }) {
  const ts = now();
  const targetWh = warehouseId || assignment.warehouse_id || getDefaultWarehouse(req.tenantId)?.id;
  if (condition !== 'lost' && !targetWh) fail(400, 'No warehouse available for returned equipment');
  if (condition !== 'lost') requireAccessibleWarehouse(req, targetWh, { write: true });
  const item = requireItem(req.tenantId, assignment.item_id);
  if (condition === 'good') {
    applyStockDelta({ tenantId: req.tenantId, warehouseId: targetWh, itemId: item.id, delta: 1, movementType: 'assignment_return',
      refType: 'asset_assignment', refId: String(assignment.id), notes: `Returned ${assignment.serial_number} (good)`, userId: req.user.id });
  } else if (condition === 'damaged' || condition === 'defective') {
    ensureStockRow(req.tenantId, targetWh, item.id, ts);
    const bucket = condition === 'damaged' ? 'damaged_qty' : 'defective_qty';
    db.prepare(`UPDATE inventory_stock SET ${bucket} = ${bucket} + 1, updated_at = ? WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?`)
      .run(ts, req.tenantId, targetWh, item.id);
    const stock = db.prepare('SELECT quantity FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?').get(req.tenantId, targetWh, item.id);
    db.prepare(`INSERT INTO inventory_movements (tenant_id, warehouse_id, item_id, movement_type, quantity_change, quantity_after,
      unit_cost_cents, reference_type, reference_id, notes, created_by, created_at)
      VALUES (?, ?, ?, 'assignment_return', 0, ?, 0, 'asset_assignment', ?, ?, ?, ?)`)
      .run(req.tenantId, targetWh, item.id, stock.quantity, String(assignment.id), `Returned ${assignment.serial_number} (${condition})`, req.user.id, ts);
  }
  db.prepare(`UPDATE asset_assignments SET status = 'returned', returned_at = ?, return_condition = ?, warehouse_id = COALESCE(?, warehouse_id),
    notes = CASE WHEN ? != '' THEN notes || '\nReturn: ' || ? ELSE notes END WHERE id = ? AND tenant_id = ?`)
    .run(ts, condition, condition === 'lost' ? assignment.warehouse_id : targetWh, notes, notes, assignment.id, req.tenantId);
  db.prepare(`UPDATE inventory_serials SET status = ?, warehouse_id = ?, assignment_id = NULL, updated_at = ?
    WHERE tenant_id = ? AND assignment_id = ?`)
    .run(condition === 'good' ? 'available' : condition, condition === 'lost' ? null : targetWh, ts, req.tenantId, assignment.id);
}

warehouseTransfersRouter.post('/assignments/:id/return', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const a = db.prepare('SELECT * FROM asset_assignments WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!a) fail(404, 'Assignment not found');
  if (a.status !== 'assigned') fail(400, 'Only active assignments can be returned');
  const condition = enumVal(req.body.condition, ['good', 'damaged', 'defective', 'lost'], 'condition', 'good');
  const warehouseId = req.body.warehouse_id ? intVal(req.body.warehouse_id, 'warehouse_id', { min: 1 }) : null;
  const notes = strVal(req.body.notes, 'notes', { max: 1000 });
  withTx(() => returnEquipmentInTx({ req, assignment: a, condition, warehouseId, notes }));
  audit(req.user.id, 'inventory.return', 'asset', id, { item_id: a.item_id, condition }, req.ip);
  evaluateStockAlerts(req.tenantId, warehouseId || a.warehouse_id);
  res.json({ assignment: assignmentRow(id, req.tenantId) });
}));

warehouseTransfersRouter.post('/assignments/:id/replace', write, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const old = db.prepare('SELECT * FROM asset_assignments WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!old) fail(404, 'Assignment not found');
  if (old.status !== 'assigned') fail(400, 'Only active assignments can be replaced');
  const newSerial = strVal(req.body.new_serial_number, 'new_serial_number', { max: 100, required: true });
  if (newSerial === old.serial_number) fail(400, 'Replacement serial must differ from the current serial');
  const newItemId = req.body.new_item_id ? intVal(req.body.new_item_id, 'new_item_id', { min: 1 }) : old.item_id;
  const warehouseId = req.body.warehouse_id ? intVal(req.body.warehouse_id, 'warehouse_id', { min: 1 }) : old.warehouse_id || getDefaultWarehouse(req.tenantId)?.id;
  if (!warehouseId) fail(400, 'No warehouse available for replacement');
  const oldCondition = enumVal(req.body.old_condition, ['good', 'damaged', 'defective', 'lost'], 'old_condition', 'damaged');
  const reason = strVal(req.body.reason, 'reason', { max: 500 });
  const newId = withTx(() => {
    returnEquipmentInTx({ req, assignment: old, condition: oldCondition, warehouseId, notes: `Replaced: ${reason}` });
    const nid = assignEquipmentInTx({
      req, subscriberId: old.subscriber_id, itemId: newItemId, warehouseId, serialNumber: newSerial,
      macAddress: strVal(req.body.mac_address, 'mac_address', { max: 60 }),
      ownership: old.ownership || 'isp', notes: `Replacement for ${old.serial_number}${reason ? ` — ${reason}` : ''}`,
      installedBy: req.body.installed_by ? intVal(req.body.installed_by, 'installed_by', { min: 1 }) : req.user.id,
      replacesId: old.id,
    });
    return nid;
  });
  audit(req.user.id, 'inventory.replace', 'asset', id, { old_serial: old.serial_number, new_serial: newSerial,
    old_condition: oldCondition, new_assignment_id: newId, reason }, req.ip);
  evaluateStockAlerts(req.tenantId, warehouseId);
  res.status(201).json({
    replaced_assignment: assignmentRow(id, req.tenantId),
    assignment: assignmentRow(newId, req.tenantId),
  });
}));
