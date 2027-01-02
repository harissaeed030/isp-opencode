import { Router } from 'express';
import crypto from 'node:crypto';
import { db, now, audit, uid, getSettings } from '../db.js';
import { authRequired, requireRoles } from '../auth.js';
import {
  asyncHandler, buildWhere, fail, paginate, strVal, intVal, enumVal, boolVal, csvResponse,
} from '../lib/http.js';
import { recomputeSubscriberBalance } from '../services/billing.js';
import { createNotification } from '../services/notifications.js';
import { getQuotaRows, currentPeriod } from '../services/quotas.js';
import { getSubscriberIp } from '../services/ipam.js';
import { enforceSubscriberLimit, tenantWhere } from '../services/tenancy.js';

export const subscribersRouter = Router();
subscribersRouter.use(authRequired);

const STATUSES = ['active', 'suspended', 'pending', 'expired'];
const CONN_TYPES = ['pppoe', 'dhcp', 'static', 'ftth'];
const SORT_COLS = {
  id: 's.id', account_no: 's.account_no', full_name: 's.full_name', status: 's.status',
  joined_at: 's.joined_at', balance_cents: 's.balance_cents', plan: 'p.name',
};

function redactSubscriber(row) {
  if (!row) return row;
  const { pppoe_password, ...rest } = row;
  return { ...rest, pppoe_password_set: Boolean(pppoe_password) };
}

function getSubscriber(id, tenantId = 1) {
  return db.prepare(`SELECT s.*, p.name AS plan_name, p.code AS plan_code, p.download_mbps, p.upload_mbps,
                     p.vlan_id, p.price_cents AS plan_price_cents, n.name AS nas_name, n.short_name AS nas_short_name
                     FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id
                     LEFT JOIN nas_devices n ON n.id = s.nas_id
                     WHERE s.id = ? AND ${tenantWhere(tenantId, 's')}`).get(id, tenantId);
}

subscribersRouter.get('/', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req);
  const conds = [tenantWhere(req.tenantId, 's')];
  const params = [req.tenantId];
  if (req.query.search) {
    conds.push('(s.full_name LIKE ? OR s.account_no LIKE ? OR s.pppoe_username LIKE ? OR s.phone LIKE ? OR s.email LIKE ?)');
    const q = `%${String(req.query.search).trim()}%`;
    params.push(q, q, q, q, q);
  }
  if (req.query.status) { conds.push('s.status = ?'); params.push(enumVal(req.query.status, STATUSES, 'status')); }
  if (req.query.plan_id) { conds.push('s.plan_id = ?'); params.push(intVal(req.query.plan_id, 'plan_id', { min: 1 })); }
  if (req.query.nas_id) { conds.push('s.nas_id = ?'); params.push(intVal(req.query.nas_id, 'nas_id', { min: 1 })); }
  const where = buildWhere(conds, params);
  const sort = SORT_COLS[String(req.query.sort_by)] || 's.id';
  const dir = String(req.query.sort_dir) === 'asc' ? 'ASC' : 'DESC';
  const total = db.prepare(`SELECT COUNT(*) AS c FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id ${where}`).get(...params).c;
  const rows = db.prepare(`SELECT s.*, p.name AS plan_name, p.code AS plan_code, p.price_cents AS plan_price_cents,
      p.download_mbps, p.upload_mbps, n.short_name AS nas_short_name
      FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id LEFT JOIN nas_devices n ON n.id = s.nas_id
      ${where} ORDER BY ${sort} ${dir} LIMIT ? OFFSET ?`).all(...params, limit, offset).map(redactSubscriber);
  res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
}));

subscribersRouter.get('/export.csv', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT s.account_no, s.full_name, s.company, s.email, s.phone, s.address, s.city,
    s.status, p.name AS plan, s.pppoe_username, s.static_ip, s.balance_cents, s.joined_at
    FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id
    WHERE ${tenantWhere(req.tenantId, 's')} ORDER BY s.id`).all(req.tenantId);
  csvResponse(res, 'subscribers.csv',
    ['Account', 'Name', 'Company', 'Email', 'Phone', 'Address', 'City', 'Status', 'Plan', 'PPPoE User', 'Static IP', 'Balance', 'Joined'],
    rows.map((r) => [r.account_no, r.full_name, r.company, r.email, r.phone, r.address, r.city, r.status,
      r.plan, r.pppoe_username, r.static_ip || '', (r.balance_cents / 100).toFixed(2), r.joined_at]));
}));

subscribersRouter.get('/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const sub = getSubscriber(id, req.tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  const invoices = db.prepare('SELECT * FROM invoices WHERE subscriber_id = ? ORDER BY id DESC').all(id)
    .map((i) => ({ ...i, is_overdue: i.status !== 'paid' && i.status !== 'void' && i.due_date < now().slice(0, 10) }));
  const payments = db.prepare('SELECT p.*, i.number AS invoice_number FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id WHERE p.subscriber_id = ? ORDER BY p.id DESC').all(id);
  const sessions = db.prepare('SELECT * FROM radius_sessions WHERE subscriber_id = ? ORDER BY id DESC LIMIT 20').all(id);
  const tickets = db.prepare('SELECT id, number, title, priority, status, created_at FROM tickets WHERE subscriber_id = ? ORDER BY id DESC LIMIT 20').all(id);
  const assets = db.prepare(`SELECT a.*, i.sku, i.name AS item_name, i.category FROM asset_assignments a
    JOIN inventory_items i ON i.id = a.item_id WHERE a.subscriber_id = ? ORDER BY a.id DESC`).all(id);
  const notifications = db.prepare('SELECT * FROM notifications WHERE subscriber_id = ? ORDER BY id DESC LIMIT 20').all(id);
  const period = currentPeriod();
  const quota = getQuotaRows({ period, search: sub.account_no, tenantId: req.tenantId }).rows.find((r) => r.id === id) || null;
  const ipAllocation = db.prepare(`SELECT a.*, p.name AS pool_name FROM ip_allocations a
    JOIN ip_pools p ON p.id = a.pool_id WHERE a.subscriber_id = ? AND a.status = 'allocated' LIMIT 1`).get(id) || null;
  res.json({ subscriber: { ...redactSubscriber(sub), framed_ip: getSubscriberIp(id) }, invoices, payments,
    sessions, tickets, assets, notifications, quota, ip_allocation: ipAllocation });
}));

function parseSubscriberBody(body, existing = null) {
  const d = existing || {};
  const pppoeUsername = strVal(body.pppoe_username ?? d.pppoe_username, 'pppoe_username', { max: 100, required: true })
    .toLowerCase().replace(/\s+/g, '');
  return {
    full_name: strVal(body.full_name ?? d.full_name, 'full_name', { max: 150, required: true }),
    company: strVal(body.company ?? d.company, 'company', { max: 150 }),
    email: strVal(body.email ?? d.email, 'email', { max: 150 }),
    phone: strVal(body.phone ?? d.phone, 'phone', { max: 50 }),
    address: strVal(body.address ?? d.address, 'address', { max: 250 }),
    city: strVal(body.city ?? d.city, 'city', { max: 100 }),
    plan_id: body.plan_id !== undefined ? (intVal(body.plan_id, 'plan_id', { min: 1 }) || null) : (d.plan_id ?? null),
    status: enumVal(body.status, STATUSES, 'status', d.status || 'active'),
    pppoe_username: pppoeUsername,
    pppoe_password: strVal(body.pppoe_password ?? d.pppoe_password, 'pppoe_password', { max: 100, required: true }),
    static_ip: strVal(body.static_ip ?? d.static_ip, 'static_ip', { max: 50 }) || null,
    mac_address: strVal(body.mac_address ?? d.mac_address, 'mac_address', { max: 50 }) || null,
    nas_id: body.nas_id !== undefined ? (intVal(body.nas_id, 'nas_id', { min: 1 }) || null) : (d.nas_id ?? null),
    connection_type: enumVal(body.connection_type, CONN_TYPES, 'connection_type', d.connection_type || 'pppoe'),
    billing_day: intVal(body.billing_day ?? d.billing_day, 'billing_day', { min: 1, max: 28, def: 1 }),
    expires_at: strVal(body.expires_at ?? d.expires_at, 'expires_at', { max: 20 }) || null,
    notes: strVal(body.notes ?? d.notes, 'notes', { max: 2000 }),
  };
}

subscribersRouter.post('/', asyncHandler((req, res) => {
  enforceSubscriberLimit(req.tenantId, req.user.id);
  const v = parseSubscriberBody(req.body);
  const accountNo = strVal(req.body.account_no, 'account_no', { max: 40 })
    || `NS-${String(Date.now()).slice(-6)}${crypto.randomBytes(1).toString('hex').toUpperCase()}`;
  if (v.plan_id && !db.prepare('SELECT id FROM plans WHERE id = ? AND tenant_id = ?').get(v.plan_id, req.tenantId)) fail(400, 'Plan not found');
  if (v.nas_id && !db.prepare('SELECT id FROM nas_devices WHERE id = ? AND tenant_id = ?').get(v.nas_id, req.tenantId)) fail(400, 'NAS device not found');
  if (db.prepare('SELECT id FROM subscribers WHERE account_no = ?').get(accountNo)) fail(409, 'Account number already exists');
  if (db.prepare('SELECT id FROM subscribers WHERE pppoe_username = ?').get(v.pppoe_username)) fail(409, 'PPPoE username already exists');
  const ts = now();
  const r = db.prepare(`INSERT INTO subscribers
    (tenant_id, account_no, full_name, company, email, phone, address, city, plan_id, status, pppoe_username, pppoe_password,
     static_ip, mac_address, nas_id, connection_type, billing_day, balance_cents, joined_at, expires_at, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`)
    .run(req.tenantId, accountNo, v.full_name, v.company, v.email, v.phone, v.address, v.city, v.plan_id, v.status,
      v.pppoe_username, v.pppoe_password, v.static_ip, v.mac_address, v.nas_id, v.connection_type,
      v.billing_day, ts.slice(0, 10), v.expires_at, v.notes, ts, ts);
  const id = Number(r.lastInsertRowid);
  createNotification({
    subscriberId: id,
    template: 'welcome',
    subject: `Welcome to ${getSettings().org_name || 'ISP Suite'}!`,
    body: `Hello ${v.full_name}, your account ${accountNo} is ready. PPPoE username: ${v.pppoe_username}. You can view invoices, usage and support tickets in the customer portal.`,
  });
  audit(req.user.id, 'subscriber.create', 'subscriber', id, { account_no: accountNo }, req.ip);
  res.status(201).json({ subscriber: redactSubscriber(getSubscriber(id, req.tenantId)) });
}));

subscribersRouter.put('/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT * FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'Subscriber not found');
  const v = parseSubscriberBody(req.body, existing);
  if (v.plan_id && !db.prepare('SELECT id FROM plans WHERE id = ? AND tenant_id = ?').get(v.plan_id, req.tenantId)) fail(400, 'Plan not found');
  if (v.nas_id && !db.prepare('SELECT id FROM nas_devices WHERE id = ? AND tenant_id = ?').get(v.nas_id, req.tenantId)) fail(400, 'NAS device not found');
  const dup = db.prepare('SELECT id FROM subscribers WHERE pppoe_username = ? AND id != ?').get(v.pppoe_username, id);
  if (dup) fail(409, 'PPPoE username already exists');
  db.prepare(`UPDATE subscribers SET full_name=?, company=?, email=?, phone=?, address=?, city=?, plan_id=?, status=?,
    pppoe_username=?, pppoe_password=?, static_ip=?, mac_address=?, nas_id=?, connection_type=?, billing_day=?,
    expires_at=?, notes=?, updated_at=? WHERE id=?`)
    .run(v.full_name, v.company, v.email, v.phone, v.address, v.city, v.plan_id, v.status, v.pppoe_username,
      v.pppoe_password, v.static_ip, v.mac_address, v.nas_id, v.connection_type, v.billing_day,
      v.expires_at, v.notes, now(), id);
  audit(req.user.id, 'subscriber.update', 'subscriber', id, {}, req.ip);
  res.json({ subscriber: redactSubscriber(getSubscriber(id, req.tenantId)) });
}));

subscribersRouter.get('/:id/credentials', requireRoles('admin', 'super_admin', 'technician'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const sub = db.prepare(`SELECT id, account_no, pppoe_username, pppoe_password FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .get(id, req.tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  audit(req.user.id, 'subscriber.credentials_view', 'subscriber', id, {}, req.ip, req.tenantId);
  res.json({ pppoe_username: sub.pppoe_username, pppoe_password: sub.pppoe_password });
}));

subscribersRouter.post('/:id/credentials', requireRoles('admin', 'super_admin', 'technician'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (!db.prepare(`SELECT id FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) fail(404, 'Subscriber not found');
  const password = strVal(req.body.password, 'password', { max: 100 })
    || `fib${uid().slice(0, 8)}`;
  db.prepare('UPDATE subscribers SET pppoe_password = ?, updated_at = ? WHERE id = ?').run(password, now(), id);
  audit(req.user.id, 'subscriber.reset_credentials', 'subscriber', id, {}, req.ip);
  res.json({ pppoe_password: password });
}));

subscribersRouter.delete('/:id', requireRoles('admin'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const sub = db.prepare(`SELECT id, account_no FROM subscribers WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  db.prepare('DELETE FROM subscribers WHERE id = ?').run(id);
  recomputeSubscriberBalance(id);
  audit(req.user.id, 'subscriber.delete', 'subscriber', id, { account_no: sub.account_no }, req.ip);
  res.json({ ok: true });
}));
