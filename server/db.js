import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMigrator } from './migrations.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = process.env.ISP_DATA_DIR || path.join(ROOT_DIR, 'data');
export const DB_PATH = process.env.ISP_DB_PATH || path.join(DATA_DIR, 'isp.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

export const now = () => new Date().toISOString();
export const uid = (prefix = '') => prefix + crypto.randomBytes(6).toString('hex');

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, hash] = stored.split('$');
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'support',
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  download_mbps INTEGER NOT NULL DEFAULT 10,
  upload_mbps INTEGER NOT NULL DEFAULT 10,
  data_cap_gb INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL DEFAULT 0,
  billing_cycle TEXT NOT NULL DEFAULT 'monthly',
  vlan_id INTEGER,
  burst_ratio REAL NOT NULL DEFAULT 1.5,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nas_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  short_name TEXT NOT NULL UNIQUE,
  ip_address TEXT NOT NULL,
  vendor TEXT NOT NULL DEFAULT 'Generic',
  model TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'bras',
  radius_secret TEXT NOT NULL,
  coa_port INTEGER NOT NULL DEFAULT 3799,
  location TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  last_seen_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_no TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active',
  pppoe_username TEXT NOT NULL UNIQUE,
  pppoe_password TEXT NOT NULL,
  static_ip TEXT,
  mac_address TEXT,
  nas_id INTEGER REFERENCES nas_devices(id) ON DELETE SET NULL,
  connection_type TEXT NOT NULL DEFAULT 'pppoe',
  billing_day INTEGER NOT NULL DEFAULT 1,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL,
  expires_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subscribers_status ON subscribers(status);
CREATE INDEX IF NOT EXISTS idx_subscribers_plan ON subscribers(plan_id);

CREATE TABLE IF NOT EXISTS radius_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL UNIQUE,
  subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
  nas_id INTEGER REFERENCES nas_devices(id) ON DELETE SET NULL,
  username TEXT NOT NULL,
  calling_station_id TEXT NOT NULL DEFAULT '',
  framed_ip_address TEXT NOT NULL DEFAULT '',
  nas_port INTEGER NOT NULL DEFAULT 0,
  start_time TEXT NOT NULL,
  update_time TEXT NOT NULL,
  stop_time TEXT,
  input_octets INTEGER NOT NULL DEFAULT 0,
  output_octets INTEGER NOT NULL DEFAULT 0,
  input_packets INTEGER NOT NULL DEFAULT 0,
  output_packets INTEGER NOT NULL DEFAULT 0,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  terminate_cause TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_status ON radius_sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_subscriber ON radius_sessions(subscriber_id);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  tax_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoices_subscriber ON invoices(subscriber_id);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
CREATE INDEX IF NOT EXISTS idx_invoices_due ON invoices(due_date);

CREATE TABLE IF NOT EXISTS invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price_cents INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reference TEXT NOT NULL UNIQUE,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash',
  reference_no TEXT NOT NULL DEFAULT '',
  received_at TEXT NOT NULL,
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_subscriber ON payments(subscriber_id);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(received_at);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,
  subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'network',
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'open',
  assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_at TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);

CREATE TABLE IF NOT EXISTS ticket_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

CREATE TABLE IF NOT EXISTS inventory_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'ont',
  manufacturer TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  unit_price_cents INTEGER NOT NULL DEFAULT 0,
  stock_qty INTEGER NOT NULL DEFAULT 0,
  min_stock INTEGER NOT NULL DEFAULT 5,
  location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS asset_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  serial_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'assigned',
  assigned_at TEXT NOT NULL,
  returned_at TEXT,
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_assets_subscriber ON asset_assignments(subscriber_id);

CREATE TABLE IF NOT EXISTS network_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'maintenance',
  severity TEXT NOT NULL DEFAULT 'info',
  nas_id INTEGER REFERENCES nas_devices(id) ON DELETE SET NULL,
  affected_area TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_status ON network_events(status);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  channel TEXT NOT NULL DEFAULT 'in_app',
  template TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sent',
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_subscriber ON notifications(subscriber_id);

CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 1440,
  max_sessions INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quota_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  kind TEXT NOT NULL,
  used_gb REAL NOT NULL DEFAULT 0,
  cap_gb REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quota_alerts_sub_period ON quota_alerts(subscriber_id, period);

CREATE TABLE IF NOT EXISTS quota_overrides (
  subscriber_id INTEGER PRIMARY KEY REFERENCES subscribers(id) ON DELETE CASCADE,
  cap_gb REAL,
  throttled INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ip_pools (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  network TEXT NOT NULL,
  prefix_len INTEGER NOT NULL,
  gateway TEXT,
  nas_id INTEGER REFERENCES nas_devices(id) ON DELETE SET NULL,
  area TEXT NOT NULL DEFAULT '',
  vlan_id INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ip_allocations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pool_id INTEGER NOT NULL REFERENCES ip_pools(id) ON DELETE CASCADE,
  ip_address TEXT NOT NULL UNIQUE,
  subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'free',
  note TEXT NOT NULL DEFAULT '',
  allocated_at TEXT,
  released_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_ip_alloc_pool ON ip_allocations(pool_id);
CREATE INDEX IF NOT EXISTS idx_ip_alloc_sub ON ip_allocations(subscriber_id);

CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  template TEXT NOT NULL DEFAULT 'general',
  segment TEXT NOT NULL DEFAULT '{}',
  recipient_count INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
`;

db.exec(SCHEMA);

export const DEFAULT_SETTINGS = {
  org_name: 'Northstar Fiber',
  org_tagline: 'Internet Service Provider',
  org_email: 'billing@northstarfiber.example',
  org_phone: '+1 (555) 018-2400',
  org_address: '1200 Fiber Way, Suite 400, Portland, OR',
  currency: 'USD',
  currency_symbol: '$',
  tax_rate: '8.5',
  invoice_prefix: 'INV',
  billing_due_days: '14',
  radius_enabled: 'true',
  radius_auth_port: '1812',
  radius_acct_port: '1813',
  radius_bind_host: '0.0.0.0',
  radius_secret: 'northstar-radius-secret',
  session_timeout_sec: '86400',
  dunning_enabled: 'true',
  dunning_reminder_days: '7',
  dunning_suspend_days: '45',
  portal_enabled: 'true',
  portal_allow_payments: 'true',
  fup_enabled: 'true',
  fup_warning_pct: '80',
  fup_throttle_mbps: '2',
  optical_warn_dbm: '-25',
  optical_critical_dbm: '-28',
  monitor_interval_sec: '60',
  comms_whatsapp_enabled: 'false',
  comms_sms_enabled: 'false',
  comms_email_enabled: 'false',
  security_require_2fa_admin: 'false',
  security_session_hours: '168',
  security_max_failed_logins: '5',
  security_lockout_minutes: '15',
  security_password_history: '5',
  gateway_jazzcash_enabled: 'false',
  gateway_easypaisa_enabled: 'false',
  gateway_bank_transfer_enabled: 'false',
  anomaly_enabled: 'true',
  anomaly_z_threshold: '2.5',
  anomaly_cap_multiplier: '3',
  anomaly_auto_throttle: 'false',
};

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  return { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) };
}

export function setSetting(key, value) {
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value));
}

export function audit(userId, action, entityType = '', entityId = '', details = {}, ip = '', tenantId = null) {
  let tenant = tenantId;
  if (!tenant && userId) {
    try { tenant = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(userId)?.tenant_id || null; } catch { /* ignore */ }
  }
  db.prepare(`INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, tenant_id, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    userId ?? null, action, entityType, String(entityId ?? ''), JSON.stringify(details ?? {}), ip, Number(tenant) || 1, now()
  );
}

export function nextNumber(table, column, prefix) {
  const rows = db.prepare(`SELECT ${column} AS value FROM ${table} WHERE ${column} LIKE ?`).all(`${prefix}-%`);
  let max = 0;
  for (const row of rows) {
    const match = String(row.value).match(/(\d+)$/);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${String(max + 1).padStart(5, '0')}`;
}

export function isEmpty() {
  return db.prepare('SELECT COUNT(*) AS c FROM users').get().c === 0;
}

// Backward-compatible, idempotent enterprise schema migrations (run before any query).
export const { runMigrations, migrationStatus, tableExists, columnExists, addColumn } = createMigrator(db, now);
runMigrations();
