import { db, now } from '../db.js';
import { fail } from '../lib/http.js';
import { sendTemplate } from './communications.js';

/**
 * Phase 14.5 — Multi-Warehouse Inventory core service.
 *
 * Invariants:
 *  - `inventory_stock` is the per-warehouse source of truth for quantities.
 *  - `inventory_items.stock_qty` is kept as SUM(inventory_stock.quantity) so the
 *    legacy /api/inventory endpoints and integrations continue to work.
 *  - Every quantity mutation is executed inside a transaction and appends an
 *    immutable `inventory_movements` row. Negative stock is never allowed.
 *  - Every query is tenant scoped; non-admin users are additionally restricted
 *    to warehouses assigned in `warehouse_users`.
 */

export const WAREHOUSE_TYPES = ['main', 'branch', 'regional', 'transit', 'returns', 'virtual'];
export const MANAGER_ROLES = ['admin', 'super_admin'];
export const STOCK_WRITE_ROLES = ['admin', 'super_admin', 'technician', 'support'];
export const READ_ROLES = ['admin', 'super_admin', 'technician', 'support', 'billing'];

let txDepth = 0;

export function withTx(fn) {
  const depth = txDepth;
  if (depth === 0) db.exec('BEGIN IMMEDIATE');
  else db.exec(`SAVEPOINT isp_wh_sp_${depth}`);
  txDepth = depth + 1;
  try {
    const result = fn();
    txDepth = depth;
    if (depth === 0) db.exec('COMMIT');
    else db.exec(`RELEASE SAVEPOINT isp_wh_sp_${depth}`);
    return result;
  } catch (err) {
    txDepth = depth;
    try {
      if (depth === 0) db.exec('ROLLBACK');
      else db.exec(`ROLLBACK TO SAVEPOINT isp_wh_sp_${depth}; RELEASE SAVEPOINT isp_wh_sp_${depth}`);
    } catch { /* ignore rollback failures */ }
    throw err;
  }
}

export function nextDocNumber(table, column, prefix, tenantId) {
  const rows = db.prepare(`SELECT ${column} AS n FROM ${table} WHERE tenant_id = ?`).all(tenantId);
  let max = 0;
  for (const row of rows) {
    const m = String(row.n || '').match(/(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${String(max + 1).padStart(5, '0')}`;
}

export function getWarehouse(tenantId, id) {
  return db.prepare('SELECT * FROM warehouses WHERE id = ? AND tenant_id = ?').get(id, tenantId);
}

export function requireWarehouse(tenantId, id) {
  const wh = getWarehouse(tenantId, id);
  if (!wh) fail(404, 'Warehouse not found');
  return wh;
}

export function getDefaultWarehouse(tenantId) {
  return db.prepare('SELECT * FROM warehouses WHERE tenant_id = ? ORDER BY is_default DESC, id ASC LIMIT 1').get(tenantId);
}

/** Ensure every tenant always has a default warehouse (used by legacy routes and newly created tenants). */
export function ensureDefaultWarehouse(tenantId) {
  let wh = getDefaultWarehouse(tenantId);
  if (wh) return wh;
  const ts = now();
  db.prepare(`INSERT INTO warehouses (tenant_id, code, name, type, is_default, active, created_at, updated_at)
    VALUES (?, 'MAIN', 'Main Warehouse', 'main', 1, 1, ?, ?)`).run(tenantId, ts, ts);
  const id = Number(db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? ORDER BY id LIMIT 1').get(tenantId).id);
  return db.prepare('SELECT * FROM warehouses WHERE id = ?').get(id);
}

export function assignedWarehouseIds(user) {
  if (!user) return new Set();
  if (MANAGER_ROLES.includes(user.role)) return null; // unrestricted within tenant
  const tenantId = user.tenant_id || 1;
  const rows = db.prepare(`SELECT wu.warehouse_id FROM warehouse_users wu
    JOIN warehouses w ON w.id = wu.warehouse_id AND w.tenant_id = wu.tenant_id
    WHERE wu.tenant_id = ? AND wu.user_id = ?`).all(tenantId, user.id);
  return new Set(rows.map((r) => r.warehouse_id));
}

export function canAccessWarehouse(user, warehouseId) {
  const allowed = assignedWarehouseIds(user);
  return allowed === null || allowed.has(Number(warehouseId));
}

/** Fetch a warehouse scoped to the caller's tenant and warehouse assignment. */
export function requireAccessibleWarehouse(req, warehouseId, { write = false } = {}) {
  const tenantId = req.tenantId || req.user?.tenant_id || 1;
  const wh = requireWarehouse(tenantId, warehouseId);
  if (!canAccessWarehouse(req.user, wh.id)) fail(403, 'You do not have access to this warehouse');
  if (write && !wh.active) fail(400, 'Warehouse is inactive');
  return wh;
}

export function requireWarehouseManager(req, warehouseId) {
  if (MANAGER_ROLES.includes(req.user?.role)) return true;
  const tenantId = req.tenantId || req.user?.tenant_id || 1;
  const row = db.prepare("SELECT id FROM warehouse_users WHERE tenant_id = ? AND warehouse_id = ? AND user_id = ? AND role = 'manager'")
    .get(tenantId, warehouseId, req.user.id);
  return Boolean(row);
}

export function scopeWarehouses(req, alias = 'w') {
  const allowed = assignedWarehouseIds(req.user);
  if (allowed === null) return { sql: '', params: [] };
  const ids = [...allowed];
  if (!ids.length) return { sql: ' AND 0', params: [] };
  return { sql: ` AND ${alias}.id IN (${ids.map(() => '?').join(',')})`, params: ids };
}

export function getItem(tenantId, itemId) {
  return db.prepare('SELECT * FROM inventory_items WHERE id = ? AND tenant_id = ?').get(itemId, tenantId);
}

export function requireItem(tenantId, itemId) {
  const item = getItem(tenantId, itemId);
  if (!item) fail(404, 'Inventory item not found');
  return item;
}

export function ensureStockRow(tenantId, warehouseId, itemId, ts = now()) {
  db.prepare(`INSERT OR IGNORE INTO inventory_stock
    (tenant_id, warehouse_id, item_id, quantity, reserved_qty, damaged_qty, defective_qty, in_transit_qty, avg_cost_cents, updated_at)
    VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, ?)`).run(tenantId, warehouseId, itemId, ts);
  return db.prepare('SELECT * FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ? AND item_id = ?')
    .get(tenantId, warehouseId, itemId);
}

export function syncItemTotalStock(itemId) {
  const total = db.prepare('SELECT COALESCE(SUM(quantity),0) AS q FROM inventory_stock WHERE item_id = ?').get(itemId).q;
  db.prepare('UPDATE inventory_items SET stock_qty = ?, updated_at = ? WHERE id = ?').run(total, now(), itemId);
  return total;
}

export function recordMovement({ tenantId, warehouseId = null, itemId = null, serialId = null, type,
  qtyChange = 0, qtyAfter = 0, unitCost = 0, refType = '', refId = '', notes = '', userId = null }) {
  const r = db.prepare(`INSERT INTO inventory_movements
    (tenant_id, warehouse_id, item_id, serial_id, movement_type, quantity_change, quantity_after,
     unit_cost_cents, reference_type, reference_id, notes, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tenantId, warehouseId, itemId, serialId, type, qtyChange, qtyAfter, unitCost,
      String(refType || ''), String(refId || ''), String(notes || ''), userId, now());
  return db.prepare('SELECT * FROM inventory_movements WHERE id = ?').get(Number(r.lastInsertRowid));
}

/**
 * Apply an on-hand delta to a warehouse stock row. Must be called inside withTx().
 * Throws on insufficient stock (never allows negative available quantity).
 */
export function applyStockDelta({ tenantId, warehouseId, itemId, delta, movementType,
  unitCost = null, refType = '', refId = '', notes = '', userId = null, allowReserved = false }) {
  const ts = now();
  const row = ensureStockRow(tenantId, warehouseId, itemId, ts);
  const next = row.quantity + delta;
  const floor = allowReserved ? 0 : (row.reserved_qty || 0);
  if (next < 0) fail(400, `Insufficient stock: available ${row.quantity}, requested ${Math.abs(delta)}`);
  if (next < floor) fail(400, `Stock is reserved: available ${row.quantity - (row.reserved_qty || 0)}, requested ${Math.abs(delta)}`);
  let avg = row.avg_cost_cents || 0;
  if (delta > 0) {
    const cost = unitCost === null || unitCost === undefined ? avg : Number(unitCost);
    avg = row.quantity + delta > 0
      ? Math.round(((row.quantity * (row.avg_cost_cents || 0)) + (delta * cost)) / (row.quantity + delta))
      : cost;
  }
  db.prepare('UPDATE inventory_stock SET quantity = ?, avg_cost_cents = ?, updated_at = ? WHERE id = ?')
    .run(next, avg, ts, row.id);
  if (itemId) syncItemTotalStock(itemId);
  const movement = recordMovement({
    tenantId, warehouseId, itemId, type: movementType, qtyChange: delta, qtyAfter: next,
    unitCost: unitCost ?? avg, refType, refId, notes, userId,
  });
  return { stock: db.prepare('SELECT * FROM inventory_stock WHERE id = ?').get(row.id), movement };
}

export function setStockBucket({ tenantId, warehouseId, itemId, bucket, delta, movementType,
  refType = '', refId = '', notes = '', userId = null }) {
  const allowed = { damaged_qty: 'damage', defective_qty: 'defective', reserved_qty: 'reserve', in_transit_qty: 'transit' };
  if (!allowed[bucket]) throw new Error('Invalid stock bucket');
  const ts = now();
  const row = ensureStockRow(tenantId, warehouseId, itemId, ts);
  const next = Math.max(0, (row[bucket] || 0) + delta);
  db.prepare(`UPDATE inventory_stock SET ${bucket} = ?, updated_at = ? WHERE id = ?`).run(next, ts, row.id);
  const movement = recordMovement({
    tenantId, warehouseId, itemId, type: movementType || allowed[bucket], qtyChange: delta, qtyAfter: row.quantity,
    refType, refId, notes, userId,
  });
  return { stock: db.prepare('SELECT * FROM inventory_stock WHERE id = ?').get(row.id), movement };
}

/* ------------------------------- Alerts -------------------------------- */

export function createInventoryAlert({ tenantId, warehouseId = null, itemId = null, serialId = null,
  alertType, severity = 'warning', message = '', data = {} }) {
  const existing = db.prepare(`SELECT * FROM inventory_alerts
    WHERE tenant_id = ? AND alert_type = ? AND status = 'open'
      AND IFNULL(warehouse_id, 0) = IFNULL(?, 0) AND IFNULL(item_id, 0) = IFNULL(?, 0)`).get(tenantId, alertType, warehouseId, itemId);
  if (existing) return { alert: existing, created: false };
  const r = db.prepare(`INSERT INTO inventory_alerts
    (tenant_id, warehouse_id, item_id, serial_id, alert_type, severity, message, data_json, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`)
    .run(tenantId, warehouseId, itemId, serialId, alertType, severity, message, JSON.stringify(data || {}), now());
  const alert = db.prepare('SELECT * FROM inventory_alerts WHERE id = ?').get(Number(r.lastInsertRowid));
  notifyInventoryAlert(alert);
  return { alert, created: true };
}

function notifyInventoryAlert(alert) {
  try {
    const wh = alert.warehouse_id ? db.prepare('SELECT * FROM warehouses WHERE id = ?').get(alert.warehouse_id) : null;
    const manager = wh?.manager_id ? db.prepare('SELECT * FROM users WHERE id = ? AND tenant_id = ? AND active = 1').get(wh.manager_id, alert.tenant_id) : null;
    const recipient = manager || db.prepare("SELECT * FROM users WHERE tenant_id = ? AND role IN ('admin','super_admin') AND active = 1 ORDER BY id LIMIT 1").get(alert.tenant_id);
    if (!recipient?.email) return;
    void sendTemplate({
      channel: 'email', template: 'inventory_alert', tenantId: alert.tenant_id, destination: recipient.email,
      data: {
        name: recipient.full_name || recipient.username, alert_type: alert.alert_type.replace(/_/g, ' '),
        message: alert.message, warehouse: wh?.name || '', severity: alert.severity,
      },
      userId: recipient.id,
    }).catch(() => {});
  } catch { /* alert delivery must never break stock mutations */ }
}

/** Re-evaluate low-stock / out-of-stock alerts for a warehouse (or the whole tenant). */
export function evaluateStockAlerts(tenantId, warehouseId = null) {
  const params = [tenantId];
  let sql = `SELECT s.*, i.name AS item_name, i.sku, i.min_stock, w.name AS warehouse_name
    FROM inventory_stock s
    JOIN inventory_items i ON i.id = s.item_id AND i.tenant_id = s.tenant_id
    JOIN warehouses w ON w.id = s.warehouse_id AND w.tenant_id = s.tenant_id
    WHERE s.tenant_id = ?`;
  if (warehouseId) { sql += ' AND s.warehouse_id = ?'; params.push(warehouseId); }
  const rows = db.prepare(sql).all(...params);
  const results = [];
  for (const row of rows) {
    const threshold = row.min_stock ?? 5;
    const isOut = row.quantity <= 0;
    const isLow = !isOut && row.quantity <= threshold;
    const open = db.prepare(`SELECT * FROM inventory_alerts WHERE tenant_id = ? AND warehouse_id = ?
      AND item_id = ? AND alert_type IN ('low_stock','out_of_stock') AND status = 'open'`).all(tenantId, row.warehouse_id, row.item_id);
    if (isOut || isLow) {
      const type = isOut ? 'out_of_stock' : 'low_stock';
      for (const a of open) {
        if (a.alert_type !== type) db.prepare("UPDATE inventory_alerts SET status = 'resolved', resolved_at = ? WHERE id = ?").run(now(), a.id);
      }
      const stillOpen = open.some((a) => a.alert_type === type);
      if (!stillOpen) {
        const message = isOut
          ? `${row.item_name} (${row.sku}) is out of stock at ${row.warehouse_name}`
          : `${row.item_name} (${row.sku}) is low at ${row.warehouse_name}: ${row.quantity} left (minimum ${threshold})`;
        const { alert } = createInventoryAlert({
          tenantId, warehouseId: row.warehouse_id, itemId: row.item_id, alertType: type,
          severity: isOut ? 'critical' : 'warning', message,
          data: { quantity: row.quantity, min_stock: threshold, sku: row.sku },
        });
        results.push(alert);
      }
    } else if (open.length) {
      for (const a of open) {
        db.prepare("UPDATE inventory_alerts SET status = 'resolved', resolved_at = ? WHERE id = ?").run(now(), a.id);
      }
    }
  }
  return results;
}

export function evaluatePoAlerts(tenantId) {
  const overdue = db.prepare(`SELECT po.*, s.name AS supplier_name FROM purchase_orders po
    JOIN suppliers s ON s.id = po.supplier_id
    WHERE po.tenant_id = ? AND po.expected_at IS NOT NULL AND po.expected_at < ?
      AND po.status IN ('approved','partially_received')`).all(tenantId, now());
  for (const po of overdue) {
    createInventoryAlert({
      tenantId, warehouseId: po.warehouse_id, alertType: 'po_overdue', severity: 'warning',
      message: `Purchase order ${po.po_number} from ${po.supplier_name} is past its expected date`,
      data: { purchase_order_id: po.id, po_number: po.po_number },
    });
  }
  return overdue.length;
}

export function evaluateWarrantyAlerts(tenantId) {
  const soon = new Date(Date.now() + 30 * 86400000).toISOString();
  const rows = db.prepare(`SELECT sr.*, i.name AS item_name, i.sku FROM inventory_serials sr
    JOIN inventory_items i ON i.id = sr.item_id
    WHERE sr.tenant_id = ? AND sr.status IN ('available','assigned')
      AND sr.warranty_expires_at IS NOT NULL AND sr.warranty_expires_at <= ?`).all(tenantId, soon);
  let created = 0;
  for (const s of rows) {
    const exists = db.prepare(`SELECT id FROM inventory_alerts WHERE tenant_id = ? AND alert_type = 'warranty_expiring'
      AND serial_id = ? AND status = 'open'`).get(tenantId, s.id);
    if (exists) continue;
    const r = db.prepare(`INSERT INTO inventory_alerts
      (tenant_id, warehouse_id, item_id, serial_id, alert_type, severity, message, data_json, status, created_at)
      VALUES (?, ?, ?, ?, 'warranty_expiring', 'info', ?, ?, 'open', ?)`)
      .run(tenantId, s.warehouse_id, s.item_id, s.id,
        `Warranty for ${s.item_name} (${s.serial_number}) expires on ${String(s.warranty_expires_at).slice(0, 10)}`,
        JSON.stringify({ serial_number: s.serial_number, warranty_expires_at: s.warranty_expires_at }), now());
    created += 1;
    notifyInventoryAlert(db.prepare('SELECT * FROM inventory_alerts WHERE id = ?').get(Number(r.lastInsertRowid)));
  }
  return created;
}

/* ------------------------------- Serials -------------------------------- */

export function normalizeSerials(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((s) => String(s ?? '').trim()).filter(Boolean))];
}

export function assertSerialsAvailable(tenantId, serials) {
  for (const sn of serials) {
    const existing = db.prepare('SELECT * FROM inventory_serials WHERE tenant_id = ? AND serial_number = ?').get(tenantId, sn);
    if (existing) fail(409, `Duplicate serial number: ${sn}`);
  }
}

export function registerReceivedSerial({ tenantId, itemId, warehouseId, serialNumber, macAddress = '',
  batchNo = '', purchaseCostCents = 0, warrantyExpiresAt = null, status = 'available' }) {
  const ts = now();
  db.prepare(`INSERT INTO inventory_serials
    (tenant_id, item_id, warehouse_id, serial_number, mac_address, status, batch_no, purchase_cost_cents,
     warranty_expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tenantId, itemId, warehouseId, serialNumber, macAddress, status, batchNo, purchaseCostCents,
      warrantyExpiresAt || null, ts, ts);
  return db.prepare('SELECT * FROM inventory_serials WHERE tenant_id = ? AND serial_number = ?').get(tenantId, serialNumber);
}

export function checkWarehouseNotInUse(tenantId, warehouseId) {
  const stock = db.prepare('SELECT COALESCE(SUM(quantity + reserved_qty + damaged_qty + defective_qty + in_transit_qty),0) AS q FROM inventory_stock WHERE tenant_id = ? AND warehouse_id = ?').get(tenantId, warehouseId).q;
  if (stock > 0) fail(409, 'Warehouse still holds stock; transfer or clear it before deleting');
  const refs = [
    ['stock_transfers', 'from_warehouse_id'], ['stock_transfers', 'to_warehouse_id'],
    ['purchase_orders', 'warehouse_id'], ['goods_received_notes', 'warehouse_id'], ['asset_assignments', 'warehouse_id'],
  ];
  for (const [table, col] of refs) {
    const c = db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE tenant_id = ? AND ${col} = ?`).get(tenantId, warehouseId).c;
    if (c > 0) fail(409, 'Warehouse is referenced by historical documents and cannot be deleted; deactivate it instead');
  }
}
