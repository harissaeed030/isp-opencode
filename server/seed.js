import { db, now, DEFAULT_SETTINGS, setSetting, hashPassword, audit } from './db.js';
import { createInvoiceForSubscriber, recordPayment, monthBounds, addDays } from './services/billing.js';
import { createPool, allocateIp } from './services/ipam.js';
import { evaluateQuotas, setQuotaOverride } from './services/quotas.js';
import { createNotification } from './services/notifications.js';

let seed = 1337;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const isoDaysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();

const FIRST = ['Ava', 'Liam', 'Noah', 'Mia', 'Ethan', 'Sophia', 'Lucas', 'Isabella', 'Mason', 'Amelia',
  'Oliver', 'Harper', 'Elijah', 'Evelyn', 'James', 'Abigail', 'Benjamin', 'Emily', 'Henry', 'Ella',
  'Sebastian', 'Scarlett', 'Jack', 'Grace', 'Owen', 'Chloe', 'Daniel', 'Nora', 'Leo', 'Zoe', 'Mateo', 'Lily'];
const LAST = ['Johnson', 'Martinez', 'Chen', 'Williams', 'Patel', 'Brown', 'Kim', 'Garcia', 'Davis', 'Wilson',
  'Anderson', 'Taylor', 'Thomas', 'Moore', 'Jackson', 'Martin', 'Lee', 'Thompson', 'White', 'Harris',
  'Clark', 'Lewis', 'Walker', 'Hall', 'Young', 'Allen', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams'];
const CITIES = ['Portland', 'Beaverton', 'Gresham', 'Hillsboro', 'Lake Oswego', 'Tigard', 'Milwaukie'];
const STREETS = ['Maple Ave', 'Cedar St', 'Pine Blvd', 'Oak Ln', 'Birch Way', 'Willow Dr', 'Sunset Rd'];
const NAS_TYPES = ['bras', 'olt', 'router', 'olt', 'bras', 'switch'];

export function seedDatabase({ force = false } = {}) {
  const existing = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (existing > 0 && !force) return { seeded: false, reason: 'Database already contains data' };

  const wipe = () => {
    for (const t of ['audit_logs', 'notifications', 'announcements', 'ip_allocations', 'ip_pools',
      'quota_overrides', 'quota_alerts', 'network_events', 'asset_assignments', 'inventory_items',
      'purchase_return_items', 'purchase_returns', 'grn_items', 'goods_received_notes', 'supplier_payments',
      'purchase_order_items', 'purchase_orders', 'suppliers', 'stock_transfer_items', 'stock_transfers',
      'inventory_alerts', 'inventory_movements', 'inventory_serials', 'inventory_stock',
      'vouchers', 'ticket_comments', 'tickets', 'payments', 'invoice_items', 'invoices',
      'radius_sessions', 'subscribers', 'nas_devices', 'plans', 'users']) {
      db.prepare(`DELETE FROM ${t}`).run();
      db.prepare(`DELETE FROM sqlite_sequence WHERE name = ?`).run(t);
    }
  };
  if (force) wipe();

  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) setSetting(k, v);
  setSetting('payment_prefix', 'PAY');

  // Users
  const insertUser = db.prepare(`INSERT INTO users (username, full_name, email, role, password_hash, active, created_at, last_login_at)
                                 VALUES (?, ?, ?, ?, ?, 1, ?, ?)`);
  const users = [
    ['admin', 'Alex Rivera', 'admin@northstarfiber.example', 'admin', 'admin123'],
    ['billing', 'Jamie Foster', 'billing@northstarfiber.example', 'billing', 'billing123'],
    ['support', 'Casey Nguyen', 'support@northstarfiber.example', 'support', 'support123'],
    ['tech', 'Morgan Ellis', 'tech@northstarfiber.example', 'technician', 'tech123'],
  ];
  const userIds = users.map(([username, name, email, role, pass]) =>
    Number(insertUser.run(username, name, email, role, hashPassword(pass), isoDaysAgo(400), isoDaysAgo(rand() * 3)).lastInsertRowid)
  );

  // Plans
  const planData = [
    ['Fiber Starter', 'STARTER-10', 'Affordable entry-level fiber for browsing and streaming.', 10, 5, 100, 2900, 1.5, 10],
    ['Fiber Home', 'HOME-25', 'Reliable home plan for multiple devices and HD streaming.', 25, 10, 250, 4900, 1.5, 20],
    ['Fiber Home Plus', 'HOME-50', 'Fast symmetrical-ready fiber for busy households.', 50, 20, 500, 6900, 2, 30],
    ['Fiber Pro', 'PRO-100', 'Low-latency gigabit-class access for remote work and gaming.', 100, 50, 1000, 9900, 2, 40],
    ['Business 200', 'BIZ-200', 'Dedicated SLA, static IP option and priority support.', 200, 100, 0, 17900, 2, 50],
    ['Enterprise 500', 'ENT-500', 'High-throughput connectivity with custom routing.', 500, 250, 0, 34900, 1.5, 60],
  ];
  const insertPlan = db.prepare(`INSERT INTO plans (name, code, description, download_mbps, upload_mbps, data_cap_gb,
                                 price_cents, billing_cycle, vlan_id, burst_ratio, active, created_at, updated_at)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, 'monthly', ?, ?, 1, ?, ?)`);
  const planIds = planData.map(([name, code, desc, dl, ul, cap, price, burst, vlan]) =>
    Number(insertPlan.run(name, code, desc, dl, ul, cap, price, vlan, burst, isoDaysAgo(420), isoDaysAgo(30)).lastInsertRowid)
  );

  // NAS devices
  const nasData = [
    ['Core BRAS — Portland', 'PDX-BRAS-01', '10.10.0.1', 'MikroTik', 'CCR2116', 'bras', 'Downtown POP'],
    ['Westside OLT', 'PDX-OLT-02', '10.10.0.2', 'Huawei', 'MA5800-X2', 'olt', 'Beaverton POP'],
    ['Eastside OLT', 'PDX-OLT-03', '10.10.0.3', 'Ubiquiti', 'OLT-8', 'olt', 'Gresham POP'],
    ['Hillsboro Edge Router', 'HIO-RTR-01', '10.10.0.4', 'Cisco', 'ASR 1001-X', 'router', 'Hillsboro POP'],
    ['South Metro BRAS', 'PDX-BRAS-02', '10.10.0.5', 'Juniper', 'MX204', 'bras', 'Tigard POP'],
    ['Aggregation Switch', 'PDX-SW-01', '10.10.0.6', 'Edgecore', 'AS7326-56X', 'switch', 'Core DC'],
  ];
  const insertNas = db.prepare(`INSERT INTO nas_devices (name, short_name, ip_address, vendor, model, type, radius_secret,
                                coa_port, location, status, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 3799, ?, ?, ?, ?)`);
  const nasIds = nasData.map(([name, short, ip, vendor, model, type, location], i) =>
    Number(insertNas.run(name, short, ip, vendor, model, type, DEFAULT_SETTINGS.radius_secret, location,
      i === 5 ? 'maintenance' : 'active', isoDaysAgo(rand() * 0.2), isoDaysAgo(400)).lastInsertRowid)
  );

  // Subscribers
  const insertSub = db.prepare(`INSERT INTO subscribers
    (account_no, full_name, company, email, phone, address, city, plan_id, status, pppoe_username, pppoe_password,
     static_ip, mac_address, nas_id, connection_type, billing_day, balance_cents, joined_at, expires_at, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  const statuses = [...Array(24).fill('active'), 'suspended', 'suspended', 'pending', 'pending', 'expired', 'expired'];
  const companies = ['', '', '', '', 'Northwest Studio', 'Cascade Labs', 'Greenleaf Coffee', 'Harbor Logistics', 'Summit Design'];
  const subIds = [];
  for (let i = 0; i < 30; i++) {
    const first = FIRST[i % FIRST.length];
    const last = LAST[(i * 7 + 3) % LAST.length];
    const fullName = `${first} ${last}`;
    const acc = `NS-${String(1001 + i)}`;
    const pppoe = `ns${1001 + i}`;
    const planIdx = i < 6 ? 0 : i < 13 ? 1 : i < 20 ? 2 : i < 26 ? 3 : i < 29 ? 4 : 5;
    const status = statuses[i];
    const joinedDays = Math.floor(20 + rand() * 480);
    const staticIp = planIdx >= 4 && i % 2 === 0 ? `203.0.113.${20 + i}` : null;
    const mac = Array.from({ length: 6 }, () => Math.floor(rand() * 256).toString(16).padStart(2, '0')).join(':');
    const expires = status === 'expired' ? isoDaysAgo(15).slice(0, 10) : null;
    const id = Number(insertSub.run(
      acc, fullName, pick(companies), `${pppoe}@example.com`, `+1 (503) 555-${String(1000 + i * 17).slice(-4)}`,
      `${101 + i * 4} ${pick(STREETS)}`, pick(CITIES), planIds[planIdx], status, pppoe, `fiber${1000 + i}`,
      staticIp, mac, nasIds[i % 5], 'pppoe', (i % 26) + 1, 0, isoDaysAgo(joinedDays), expires,
      i % 5 === 0 ? 'Prefers email notifications.' : '', isoDaysAgo(joinedDays), isoDaysAgo(rand() * 10)
    ).lastInsertRowid);
    subIds.push(id);
  }

  // Invoices & payments for last 3 months
  const current = monthBounds();
  const months = [];
  for (let m = 2; m >= 0; m--) {
    const d = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - m, 1));
    const y = d.getUTCFullYear();
    const mo = d.getUTCMonth();
    months.push({
      label: `${y}-${String(mo + 1).padStart(2, '0')}`,
      start: new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 10),
      end: new Date(Date.UTC(y, mo + 1, 0)).toISOString().slice(0, 10),
    });
  }
  const methods = ['cash', 'bank_transfer', 'mobile_money', 'card'];

  for (const m of months) {
    for (let i = 0; i < subIds.length; i++) {
      const sub = db.prepare('SELECT * FROM subscribers WHERE id = ?').get(subIds[i]);
      if (sub.status === 'pending') continue;
      if (m.label !== current.label && rand() < 0.08) continue;
      const issue = m.start;
      const due = addDays(issue, 14);
      const inv = createInvoiceForSubscriber(sub.id, m.start, m.end, { issue_date: issue, due_date: due });
      const r = rand();
      if (m.label !== current.label ? r < 0.9 : r < 0.58) {
        const amount = r < 0.05 ? Math.round(inv.total_cents * 0.5) : inv.total_cents;
        recordPayment({
          subscriberId: sub.id,
          invoiceId: inv.id,
          amountCents: amount,
          method: pick(methods),
          referenceNo: `TXN-${Math.floor(rand() * 900000 + 100000)}`,
          receivedAt: addDays(issue, Math.floor(rand() * 18)),
          userId: pick(userIds),
        });
      }
    }
  }

  // Extra ad-hoc payments / credits
  for (let i = 0; i < 5; i++) {
    const sid = pick(subIds);
    recordPayment({ subscriberId: sid, amountCents: 2500, method: 'mobile_money', notes: 'Service credit', userId: pick(userIds) });
  }

  // RADIUS sessions (active + historical)
  const insertSession = db.prepare(`INSERT INTO radius_sessions
    (session_id, subscriber_id, nas_id, username, calling_station_id, framed_ip_address, nas_port,
     start_time, update_time, stop_time, input_octets, output_octets, input_packets, output_packets,
     duration_sec, status, terminate_cause) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const GB = 1024 ** 3;
  for (const subId of subIds) {
    const sub = db.prepare('SELECT * FROM subscribers WHERE id = ?').get(subId);
    if (sub.status !== 'active') continue;
    const count = 1 + Math.floor(rand() * 3);
    for (let s = 0; s < count; s++) {
      const isActive = s === 0 && rand() < 0.55;
      const nowMs = Date.now();
      const monthStart = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), 1);
      let startMs = nowMs - (isActive ? Math.floor(rand() * 36 + 2) : Math.floor(rand() * 60 + 40)) * 3600000;
      // Keep demo traffic inside the current billing month so FUP/quota views always have data,
      // even on the first days of a month when recent sessions would otherwise fall in the prior month.
      if (startMs < monthStart) {
        startMs = monthStart + Math.floor(rand() * Math.max(1, nowMs - monthStart));
      }
      const duration = Math.floor((isActive ? nowMs - startMs : (2 + rand() * 20) * 3600000) / 1000);
      const input = Math.floor(rand() * 18 * GB);
      const output = Math.floor(rand() * 60 * GB);
      const sid = `RAD-${sub.pppoe_username}-${String(s + 1).padStart(3, '0')}`;
      insertSession.run(sid, sub.id, pick(nasIds), sub.pppoe_username,
        sub.mac_address, sub.static_ip || `100.64.${Math.floor(rand() * 255)}.${Math.floor(rand() * 254 + 1)}`,
        Math.floor(rand() * 2000 + 1), new Date(startMs).toISOString(), now(), isActive ? null : new Date(startMs + duration * 1000).toISOString(),
        input, output, Math.floor(input / 900), Math.floor(output / 900), duration,
        isActive ? 'active' : 'stopped', isActive ? null : pick(['User-Request', 'Idle-Timeout', 'Admin-Reset']));
    }
  }

  // Tickets
  const ticketData = [
    ['Slow speeds during evening peak', 'Customer reports throughput dropping below 5 Mbps after 7 PM.', 'network', 'high', 'in_progress', 0],
    ['PPPoE authentication failure', 'Unable to connect since this morning; router shows PAP rejection.', 'network', 'urgent', 'open', 4],
    ['Request static IP for office', 'Would like a static IP block on the Business 200 plan.', 'installation', 'medium', 'open', 5],
    ['Duplicate charge on invoice', 'Card was charged twice for last month.', 'billing', 'high', 'resolved', 1],
    ['ONT blinking red', 'Optical terminal shows LOS alarm after storm.', 'hardware', 'urgent', 'in_progress', 4],
    ['Plan upgrade to Fiber Pro', 'Customer wants to move from Home 50 to Pro 100 mid-cycle.', 'billing', 'low', 'waiting', 1],
    ['Wi-Fi dead zone in bedroom', 'Signal drops in far corner of the house.', 'hardware', 'low', 'open', 3],
    ['Invoice address update', 'Update billing address on account.', 'billing', 'low', 'resolved', 1],
    ['Fiber drop relocation', 'Moving service to a new address in the same city.', 'installation', 'medium', 'in_progress', 4],
    ['Intermittent packet loss', 'Ping spikes and ~3% loss to gateway.', 'network', 'high', 'open', 3],
    ['Suspension review request', 'Customer paid after due date and requests reactivation.', 'billing', 'medium', 'waiting', 1],
    ['Router firmware assistance', 'Need help configuring bridge mode on customer router.', 'hardware', 'low', 'closed', 3],
  ];
  const insertTicket = db.prepare(`INSERT INTO tickets
    (number, subscriber_id, title, description, category, priority, status, assigned_to, created_by,
     due_at, resolved_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertComment = db.prepare('INSERT INTO ticket_comments (ticket_id, user_id, body, created_at) VALUES (?, ?, ?, ?)');
  ticketData.forEach(([title, desc, category, priority, status, assignee], i) => {
    const created = isoDaysAgo(Math.floor(rand() * 20) + 1);
    const due = addDays(created.slice(0, 10), priority === 'urgent' ? 1 : priority === 'high' ? 3 : 7);
    const tid = Number(insertTicket.run(`TKT-${String(1001 + i)}`, subIds[(i * 3) % subIds.length], title, desc,
      category, priority, status, userIds[assignee % userIds.length], userIds[2], due,
      ['resolved', 'closed'].includes(status) ? isoDaysAgo(rand() * 3) : null, created, isoDaysAgo(rand() * 2)).lastInsertRowid);
    insertComment.run(tid, userIds[2], 'Logged by support desk; customer contacted.', created);
    if (status !== 'open') insertComment.run(tid, userIds[assignee % userIds.length], 'Assigned to field team for diagnostics and follow-up.', isoDaysAgo(rand()));
  });

  // CPE Inventory & assigned assets
  const items = [
    ['ONT-GPON-1G', 'GPON ONT 1GE', 'ont', 'Huawei', 'HG8010H', 6500, 34, 10, 'Warehouse A'],
    ['ONT-GPON-4G', 'GPON ONT 4GE + Wi-Fi', 'ont', 'ZTE', 'F7607P', 11500, 18, 8, 'Warehouse A'],
    ['RTR-WIFI6-AX', 'Wi-Fi 6 Dual-Band Router', 'router', 'MikroTik', 'hAP ax3', 14900, 22, 6, 'Warehouse B'],
    ['RTR-EDGE-1G', 'Edge Gigabit Router', 'router', 'Ubiquiti', 'EdgeRouter X', 8900, 9, 5, 'Warehouse B'],
    ['SW-8P-POE', '8-Port PoE Switch', 'switch', 'TP-Link', 'TL-SG108PE', 7900, 12, 4, 'Warehouse B'],
    ['CBL-SC-50M', 'SC/APC Drop Fiber 50m', 'cable', 'Corning', 'Drop-50', 2200, 85, 20, 'Fiber Room'],
    ['ADP-12V-2A', '12V 2A Power Adapter', 'adapter', 'Mean Well', 'LRS-12', 1400, 40, 15, 'Warehouse A'],
    ['ONT-XGS-PON', '10G XGS-PON ONT', 'ont', 'Nokia', 'XS-010X-Q', 24500, 3, 5, 'Warehouse A'],
  ];
  const insertItem = db.prepare(`INSERT INTO inventory_items
    (sku, name, category, manufacturer, model, unit_price_cents, stock_qty, min_stock, location, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`);
  const seedWh = db.prepare('SELECT id FROM warehouses WHERE tenant_id = 1 ORDER BY is_default DESC, id LIMIT 1').get();
  const seedWarehouseId = seedWh?.id || Number(db.prepare(`INSERT INTO warehouses (tenant_id, code, name, type, is_default, active, created_at, updated_at)
    VALUES (1, 'MAIN', 'Main Warehouse', 'main', 1, 1, ?, ?)`).run(now(), now()).lastInsertRowid);
  const insertStock = db.prepare(`INSERT OR IGNORE INTO inventory_stock
    (tenant_id, warehouse_id, item_id, quantity, avg_cost_cents, updated_at) VALUES (1, ?, ?, ?, ?, ?)`);
  const linkItemWh = db.prepare('UPDATE inventory_items SET default_warehouse_id = ?, cost_cents = ? WHERE id = ?');
  const itemIds = items.map(([sku, name, cat, mfr, model, price, qty, min, loc]) => {
    const id = Number(insertItem.run(sku, name, cat, mfr, model, price, qty, min, loc, isoDaysAgo(180), isoDaysAgo(rand() * 10)).lastInsertRowid);
    linkItemWh.run(seedWarehouseId, price, id);
    insertStock.run(seedWarehouseId, id, qty, price, now());
    return id;
  });
  const insertAsset = db.prepare(`INSERT INTO asset_assignments
    (tenant_id, item_id, subscriber_id, warehouse_id, serial_number, status, assigned_at, returned_at, notes) VALUES (1, ?, ?, ?, ?, ?, ?, ?, '')`);
  const insertSeedSerial = db.prepare(`INSERT OR IGNORE INTO inventory_serials
    (tenant_id, item_id, warehouse_id, serial_number, status, assignment_id, created_at, updated_at) VALUES (1, ?, ?, ?, 'assigned', ?, ?, ?)`);
  for (let i = 0; i < 14; i++) {
    const itemId = itemIds[i % 4];
    const serial = `SN-${String(100000 + i * 733)}-${pick(['A', 'B', 'C'])}`;
    const assignedAt = isoDaysAgo(Math.floor(rand() * 120) + 2);
    const aid = Number(insertAsset.run(itemId, subIds[i], seedWarehouseId, serial, 'assigned', assignedAt, null).lastInsertRowid);
    insertSeedSerial.run(itemId, seedWarehouseId, serial, aid, assignedAt, now());
  }

  // Network maintenance & incidents
  const insertEvent = db.prepare(`INSERT INTO network_events
    (title, description, type, severity, nas_id, affected_area, starts_at, ends_at, status, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const dayISO = (offset) => new Date(Date.now() + offset * 86400000).toISOString();
  const events = [
    ['Scheduled fiber splice — Beaverton', 'Planned splice work on the Beaverton feeder. Expect up to 20 minutes of intermittent connectivity.', 'maintenance', 'warning', nasIds[1], 'Beaverton', dayISO(2), dayISO(2 + 0.02), 'scheduled'],
    ['Core router firmware upgrade', 'Upgrading BRAS-01 to the latest stable firmware for improved PPPoE session capacity.', 'upgrade', 'info', nasIds[0], '', dayISO(5), dayISO(5 + 0.03), 'scheduled'],
    ['Hillsboro OLT power event', 'Brief power fluctuation affected customers on OLT-02. Service restored after generator switchover.', 'outage', 'critical', nasIds[1], 'Hillsboro', isoDaysAgo(6), isoDaysAgo(6 - 0.01), 'resolved'],
    ['Lake Oswego latency investigation', 'Elevated latency observed during peak hours; engineering is monitoring upstream peering.', 'incident', 'warning', nasIds[2], 'Lake Oswego', isoDaysAgo(1), null, 'active'],
    ['Gresham drop cable replacement', 'Replaced damaged drop fiber for multiple households along Cedar St.', 'maintenance', 'info', nasIds[3], 'Gresham', isoDaysAgo(12), isoDaysAgo(12 - 0.02), 'resolved'],
  ];
  events.forEach(([title, desc, type, severity, nasId, area, start, end, status]) =>
    insertEvent.run(title, desc, type, severity, nasId, area, start, end, status, userIds[3], isoDaysAgo(Math.floor(rand() * 15) + 1), isoDaysAgo(rand() * 3))
  );

  // Hotspot vouchers
  const insertVoucher = db.prepare(`INSERT INTO vouchers
    (code, plan_id, duration_minutes, max_sessions, used_count, status, expires_at, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (let i = 0; i < 8; i++) {
    const code = `VCH-NSF-${String(4820 + i * 37)}-${String(1000 + i * 13)}`;
    const used = i < 3;
    insertVoucher.run(code, planIds[i % 3], 1440, 1, used ? 1 : 0, used ? 'used' : 'active',
      dayISO(30).slice(0, 10), 'Guest access batch', isoDaysAgo(10));
  }

  // Sample customer notifications (in addition to automatic payment receipts)
  const insertNotification = db.prepare(`INSERT INTO notifications
    (subscriber_id, invoice_id, channel, template, subject, body, status, created_at, sent_at)
    VALUES (?, ?, 'in_app', ?, ?, ?, 'sent', ?, ?)`);
  for (let i = 0; i < 8; i++) {
    const sid = subIds[i];
    const inv = db.prepare('SELECT * FROM invoices WHERE subscriber_id = ? ORDER BY id DESC LIMIT 1').get(sid);
    const t = isoDaysAgo(rand() * 18 + 1);
    if (inv && !db.prepare("SELECT id FROM notifications WHERE subscriber_id = ? AND template = 'overdue_reminder'").get(sid)) {
      insertNotification.run(sid, inv.id, 'overdue_reminder', `Friendly reminder — invoice ${inv.number}`,
        `Hello, invoice ${inv.number} for ${(inv.total_cents / 100).toFixed(2)} is due on ${inv.due_date}. Thank you for choosing Northstar Fiber.`, t, t);
    }
    if (!db.prepare("SELECT id FROM notifications WHERE subscriber_id = ? AND template = 'maintenance'").get(sid)) {
      insertNotification.run(sid, null, 'maintenance', 'Scheduled network maintenance',
        'We will perform routine fiber maintenance in your area. Expect brief intermittent connectivity.', t, t);
    }
  }

  // IPAM pools & allocations
  const poolPortland = createPool({ name: 'PPPoE Pool — Portland', cidr: '100.64.10.0/24',
    gateway: '100.64.10.1', nas_id: nasIds[0], area: 'Portland', vlan_id: 10, notes: 'Residential PPPoE pool', userId: 1 });
  const poolWest = createPool({ name: 'PPPoE Pool — Westside', cidr: '100.64.20.0/24',
    gateway: '100.64.20.1', nas_id: nasIds[1], area: 'Beaverton', vlan_id: 20, notes: 'Westside PPPoE pool', userId: 1 });
  const poolStatic = createPool({ name: 'Business Static Block', cidr: '203.0.113.0/27',
    gateway: '203.0.113.1', nas_id: nasIds[0], area: 'Portland', notes: 'Static IP assignments for business customers', userId: 1 });
  const pools = [poolPortland, poolWest, poolStatic];
  for (let i = 0; i < subIds.length; i++) {
    const sub = db.prepare('SELECT * FROM subscribers WHERE id = ?').get(subIds[i]);
    if (sub.status !== 'active') continue;
    try {
      allocateIp({
        pool_id: i >= 26 && i % 2 === 0 ? poolStatic.id : (i % 2 === 0 ? poolPortland.id : poolWest.id),
        subscriber_id: sub.id, note: 'Provisioned during installation', userId: 1,
      });
    } catch { /* ignore conflicts on demo data */ }
  }
  for (let i = 0; i < 4; i++) {
    try { allocateIp({ pool_id: poolStatic.id, status: 'reserved', note: 'Held for future business installs', userId: 1 }); } catch {}
  }

  // Broadcast announcements
  const announcementData = [
    ['Upcoming fiber maintenance — Beaverton & Hillsboro',
      'Our field team will perform scheduled fiber splice work on Tuesday between 01:00 and 03:00 PST. Brief interruptions may occur.',
      'maintenance', { city: 'Beaverton' }],
    ['New online payment options available',
      'You can now pay invoices directly from the customer portal using card, bank transfer or mobile money. Receipts are sent instantly.',
      'announcement', { status: 'active' }],
    ['Welcome to Northstar Fiber',
      'Thank you for choosing Northstar Fiber. Your PPPoE credentials and self-service portal are ready to use.',
      'welcome', {}],
  ];
  const insertAnnouncement = db.prepare(`INSERT INTO announcements
    (subject, body, template, segment, recipient_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)`);
  for (const [subject, body, template, segment] of announcementData) {
    const segJson = JSON.stringify(segment);
    const conds = []; const params = [];
    if (segment.status) { conds.push('status = ?'); params.push(segment.status); }
    if (segment.city) { conds.push('LOWER(city) = LOWER(?)'); params.push(segment.city); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const targets = db.prepare(`SELECT id FROM subscribers ${where}`).all(...params);
    const ts = isoDaysAgo(Math.floor(rand() * 20) + 1);
    insertAnnouncement.run(subject, body, template, segJson, targets.length, ts);
    for (const t of targets) createNotification({ subscriberId: t.id, template, subject, body });
  }

  // Fair Usage Policy: sample overrides + evaluated alerts/notifications
  const overrideSub = db.prepare("SELECT id FROM subscribers WHERE status = 'active' ORDER BY id LIMIT 1").get();
  if (overrideSub) setQuotaOverride({ subscriberId: overrideSub.id, capGb: 50, throttled: false,
    reason: 'Custom low-cap trial plan', userId: 1 });
  evaluateQuotas({ apply: true, userId: 1 });

  audit(1, 'system.seed', 'system', '', { subscribers: subIds.length, invoices: db.prepare('SELECT COUNT(*) AS c FROM invoices').get().c });
  return { seeded: true, users: 4, plans: planIds.length, nas: nasIds.length, subscribers: subIds.length,
    inventory: itemIds.length, vouchers: 8, ip_pools: pools.length, announcements: announcementData.length };
}
