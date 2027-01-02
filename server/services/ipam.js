import { db, now, audit } from '../db.js';
import { fail } from '../lib/http.js';

const MAX_HOSTS = 1024;
const maskFor = (prefix) => (prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0);
const broadcastOf = (network, prefix) => ((network | (~maskFor(prefix) >>> 0)) >>> 0);

export function ipToInt(ip) {
  const parts = String(ip || '').trim().split('.');
  if (parts.length !== 4) fail(400, 'Invalid IPv4 address');
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) fail(400, 'Invalid IPv4 address');
  return ((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0;
}

export function intToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

export function parseCidr(cidr) {
  const [ip, prefixStr] = String(cidr || '').trim().split('/');
  const prefix = Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) fail(400, 'CIDR prefix must be between /8 and /30');
  const mask = maskFor(prefix);
  const network = (ipToInt(ip) & mask) >>> 0;
  const broadcast = broadcastOf(network, prefix);
  const hostCount = broadcast - network - 1;
  if (hostCount > MAX_HOSTS) fail(400, `Pool too large (max ${MAX_HOSTS} usable addresses; use /22 or smaller)`);
  return {
    network, broadcast, prefix, mask,
    hostStart: network + 1, hostEnd: broadcast - 1,
    cidr: `${intToIp(network)}/${prefix}`,
  };
}

export function poolHosts(pool, gateway) {
  const gw = gateway ? ipToInt(gateway) : null;
  const hosts = [];
  for (let n = pool.hostStart; n <= pool.hostEnd; n++) {
    if (n === gw) continue;
    hosts.push(intToIp(n));
  }
  return hosts;
}

export function createPool({ name, cidr, gateway = '', nas_id = null, area = '', vlan_id = null, notes = '', userId = null, tenantId = 1 }) {
  const p = parseCidr(cidr);
  const gw = gateway ? ipToInt(gateway) : null;
  if (gw !== null && (gw < p.hostStart || gw > p.hostEnd)) fail(400, 'Gateway must be a usable host inside the subnet');
  const existing = db.prepare('SELECT id FROM ip_pools WHERE tenant_id = ? AND name = ?').get(tenantId, name);
  if (existing) fail(409, 'IP pool name already exists');
  for (const row of db.prepare('SELECT id, name, network, prefix_len FROM ip_pools WHERE tenant_id = ?').all(tenantId)) {
    const other = { network: row.network, broadcast: broadcastOf(row.network, row.prefix_len) };
    if (p.network <= other.broadcast && p.broadcast >= other.network) fail(409, `Subnet overlaps with pool "${row.name}"`);
  }
  const ts = now();
  const r = db.prepare(`INSERT INTO ip_pools
    (tenant_id, name, network, prefix_len, gateway, nas_id, area, vlan_id, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tenantId, name, p.network, p.prefix, gateway || intToIp(p.network + 1), nas_id || null, area, vlan_id ?? null, notes, ts);
  const id = Number(r.lastInsertRowid);
  const insert = db.prepare(`INSERT INTO ip_allocations (tenant_id, pool_id, ip_address, status, allocated_at, released_at)
    VALUES (?, ?, ?, 'free', NULL, NULL)`);
  for (const ip of poolHosts(p, gateway || intToIp(p.network + 1))) insert.run(tenantId, id, ip);
  audit(userId, 'ipam.pool.create', 'ip_pool', id, { name, cidr: p.cidr }, '', tenantId);
  return db.prepare('SELECT * FROM ip_pools WHERE id = ?').get(id);
}

export function poolStats(pool) {
  const rows = db.prepare('SELECT status, COUNT(*) AS c FROM ip_allocations WHERE pool_id = ? GROUP BY status').all(pool.id);
  const counts = Object.fromEntries(rows.map((r) => [r.status, r.c]));
  const total = rows.reduce((a, r) => a + r.c, 0);
  const used = (counts.allocated || 0) + (counts.reserved || 0);
  return {
    ...pool,
    cidr: `${intToIp(pool.network)}/${pool.prefix_len}`,
    broadcast: intToIp(broadcastOf(pool.network, pool.prefix_len)),
    total, allocated: counts.allocated || 0, reserved: counts.reserved || 0,
    free: counts.free || 0, used, utilization: total ? Number(((used / total) * 100).toFixed(1)) : 0,
  };
}

export function allocateIp({ pool_id, ip_address = '', subscriber_id = null, status = '', note = '', userId = null, reassign = false, tenantId = null }) {
  const pool = tenantId
    ? db.prepare('SELECT * FROM ip_pools WHERE id = ? AND tenant_id = ?').get(pool_id, tenantId)
    : db.prepare('SELECT * FROM ip_pools WHERE id = ?').get(pool_id);
  if (!pool) fail(404, 'IP pool not found');
  const effectiveTenant = Number(pool.tenant_id) || Number(tenantId) || 1;
  const parsed = parseCidr(`${intToIp(pool.network)}/${pool.prefix_len}`);
  let chosen = ip_address ? String(ip_address).trim() : null;
  if (chosen) {
    const n = ipToInt(chosen);
    if (n < parsed.hostStart || n > parsed.hostEnd) fail(400, 'IP address is outside the pool range');
    if (pool.gateway && chosen === pool.gateway) fail(400, 'Cannot allocate the pool gateway address');
    const taken = db.prepare('SELECT * FROM ip_allocations WHERE ip_address = ? AND pool_id = ?').get(chosen, pool.id);
    if (taken && taken.status !== 'free') fail(409, `IP address ${chosen} is already ${taken.status}`);
  }
  let sub = null;
  if (subscriber_id) {
    sub = db.prepare('SELECT id, account_no, static_ip FROM subscribers WHERE id = ? AND tenant_id = ?').get(subscriber_id, effectiveTenant);
    if (!sub) fail(404, 'Subscriber not found');
    const prior = db.prepare("SELECT * FROM ip_allocations WHERE subscriber_id = ? AND status != 'free'").get(subscriber_id);
    if (prior && prior.ip_address !== chosen) {
      if (!reassign) fail(409, `Subscriber already holds ${prior.ip_address}; release it first or pass reassign=true`);
      releaseAllocation(prior.id, userId, effectiveTenant);
    }
  }
  const row = chosen
    ? db.prepare('SELECT * FROM ip_allocations WHERE ip_address = ?').get(chosen)
    : db.prepare("SELECT * FROM ip_allocations WHERE pool_id = ? AND status = 'free' ORDER BY ip_address LIMIT 1").get(pool_id)
      || db.prepare("SELECT * FROM ip_allocations WHERE pool_id = ? AND ip_address != ? AND status = 'free' ORDER BY ip_address LIMIT 1")
        .get(pool_id, pool.gateway || '');
  if (!row) fail(409, 'No free IP addresses in this pool');
  const finalStatus = status || (sub ? 'allocated' : 'reserved');
  if (!['allocated', 'reserved'].includes(finalStatus)) fail(400, 'status must be allocated or reserved');
  db.prepare(`UPDATE ip_allocations SET subscriber_id = ?, status = ?, note = ?, allocated_at = ?, released_at = NULL WHERE id = ?`)
    .run(sub?.id ?? null, finalStatus, note, now(), row.id);
  if (sub) db.prepare('UPDATE subscribers SET static_ip = ?, updated_at = ? WHERE id = ?').run(row.ip_address, now(), sub.id);
  audit(userId, 'ipam.allocate', 'ip_allocation', row.id, { ip: row.ip_address, subscriber_id: sub?.id ?? null }, '', effectiveTenant);
  return db.prepare(`SELECT a.*, p.name AS pool_name, s.account_no, s.full_name
    FROM ip_allocations a JOIN ip_pools p ON p.id = a.pool_id
    LEFT JOIN subscribers s ON s.id = a.subscriber_id WHERE a.id = ?`).get(row.id);
}

export function releaseAllocation(id, userId = null, tenantId = null) {
  const row = tenantId
    ? db.prepare('SELECT * FROM ip_allocations WHERE id = ? AND tenant_id = ?').get(id, tenantId)
    : db.prepare('SELECT * FROM ip_allocations WHERE id = ?').get(id);
  if (!row) fail(404, 'IP allocation not found');
  if (row.status === 'free') fail(400, 'IP address is already free');
  db.prepare(`UPDATE ip_allocations SET subscriber_id = NULL, status = 'free', note = '', allocated_at = NULL, released_at = ? WHERE id = ?`)
    .run(now(), id);
  if (row.subscriber_id) {
    db.prepare('UPDATE subscribers SET static_ip = NULL, updated_at = ? WHERE id = ? AND static_ip = ?')
      .run(now(), row.subscriber_id, row.ip_address);
  }
  audit(userId, 'ipam.release', 'ip_allocation', id, { ip: row.ip_address }, '', row.tenant_id || null);
  return db.prepare('SELECT * FROM ip_allocations WHERE id = ?').get(id);
}

export function getSubscriberIp(subscriberId) {
  const row = db.prepare("SELECT ip_address FROM ip_allocations WHERE subscriber_id = ? AND status = 'allocated' LIMIT 1").get(subscriberId);
  return row?.ip_address || null;
}
