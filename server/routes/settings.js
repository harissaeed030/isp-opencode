import { Router } from 'express';
import crypto from 'node:crypto';
import { db, now, hashPassword, getSettings, setSetting, audit, DEFAULT_SETTINGS } from '../db.js';
import { authRequired, adminOnly, publicUser, ROLES } from '../auth.js';
import { asyncHandler, fail, strVal, intVal, enumVal, boolVal, validatePasswordStrength } from '../lib/http.js';
import { tenantWhere } from '../services/tenancy.js';
import { seedDatabase } from '../seed.js';

export const settingsRouter = Router();
settingsRouter.use(authRequired);

const ALLOWED_SETTINGS = new Set([
  ...Object.keys(DEFAULT_SETTINGS), 'payment_prefix', 'allow_negative_balance', 'low_balance_threshold',
]);
// Never expose credentials or signing material through the settings API.
const SECRET_SETTINGS = new Set(['token_secret', 'radius_secret']);
const superAdminOnly = (req, _res, next) => (req.user?.role === 'super_admin' ? next() : next(new Error('FORBIDDEN')));

function publicSettings() {
  const all = getSettings();
  const out = {};
  for (const [k, v] of Object.entries(all)) {
    if (SECRET_SETTINGS.has(k)) continue;
    out[k] = v;
  }
  out.radius_secret_configured = Boolean(all.radius_secret);
  return out;
}

settingsRouter.get('/settings', (_req, res) => res.json({ settings: publicSettings() }));

settingsRouter.put('/settings', adminOnly, asyncHandler((req, res) => {
  const entries = Object.entries(req.body || {});
  const applied = {};
  for (const [key, value] of entries) {
    if (!ALLOWED_SETTINGS.has(key)) continue;
    if (SECRET_SETTINGS.has(key)) {
      if (req.user.role !== 'super_admin') continue;
      if (value === '' || value === null || value === undefined) continue;
    }
    if (key.startsWith('radius_') && key !== 'radius_enabled' && key.endsWith('_port')) {
      intVal(value, key, { min: 1, max: 65535, required: true });
    }
    setSetting(key, value);
    applied[key] = SECRET_SETTINGS.has(key) ? '***' : value;
  }
  audit(req.user.id, 'settings.update', 'settings', '', applied, req.ip, req.tenantId);
  res.json({ settings: publicSettings() });
}));

// Staff users (tenant-scoped)
settingsRouter.get('/users', adminOnly, asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT * FROM users WHERE ${tenantWhere(req.tenantId)} ORDER BY id`).all(req.tenantId).map(publicUser);
  res.json({ data: rows, roles: ROLES });
}));

settingsRouter.post('/users', adminOnly, asyncHandler((req, res) => {
  const username = strVal(req.body.username, 'username', { max: 60, required: true }).toLowerCase();
  const password = String(req.body.password || '');
  validatePasswordStrength(password);
  const role = enumVal(req.body.role, ROLES, 'role', 'support');
  if (role === 'super_admin' && req.user.role !== 'super_admin') fail(403, 'Only a super admin can create super admin accounts');
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) fail(409, 'Username already exists');
  const r = db.prepare(`INSERT INTO users (tenant_id, username, full_name, email, role, password_hash, active, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.tenantId, username, strVal(req.body.full_name, 'full_name', { max: 120, required: true }),
      strVal(req.body.email, 'email', { max: 150 }), role, hashPassword(password),
      boolVal(req.body.active, 1), now());
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'user.create', 'user', id, { username, role }, req.ip, req.tenantId);
  res.status(201).json({ user: publicUser(db.prepare(`SELECT * FROM users WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) });
}));

settingsRouter.put('/users/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT * FROM users WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'User not found');
  const password = String(req.body.password || '');
  if (password && password.length < 6) fail(400, 'Password must be at least 6 characters');
  const role = enumVal(req.body.role, ROLES, 'role', existing.role);
  if (role === 'super_admin' && req.user.role !== 'super_admin') fail(403, 'Only a super admin can assign super admin role');
  db.prepare(`UPDATE users SET full_name=?, email=?, role=?, active=?, password_hash=? WHERE id=? AND ${tenantWhere(req.tenantId)}`)
    .run(strVal(req.body.full_name ?? existing.full_name, 'full_name', { max: 120, required: true }),
      strVal(req.body.email ?? existing.email, 'email', { max: 150 }),
      role,
      boolVal(req.body.active, existing.active),
      password ? hashPassword(password) : existing.password_hash, id, req.tenantId);
  audit(req.user.id, 'user.update', 'user', id, {}, req.ip, req.tenantId);
  res.json({ user: publicUser(db.prepare(`SELECT * FROM users WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) });
}));

settingsRouter.delete('/users/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (id === req.user.id) fail(400, 'You cannot delete your own account');
  const u = db.prepare(`SELECT id, username FROM users WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!u) fail(404, 'User not found');
  db.prepare(`DELETE FROM users WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'user.delete', 'user', id, { username: u.username }, req.ip, req.tenantId);
  res.json({ ok: true });
}));

// Audit log
settingsRouter.get('/audit', adminOnly, asyncHandler((req, res) => {
  const limit = Math.min(200, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: 100 })));
  const rows = req.user.role === 'super_admin'
    ? db.prepare(`SELECT a.*, u.username, u.full_name FROM audit_logs a
        LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?`).all(limit)
    : db.prepare(`SELECT a.*, u.username, u.full_name FROM audit_logs a
        LEFT JOIN users u ON u.id = a.user_id WHERE a.tenant_id = ? ORDER BY a.id DESC LIMIT ?`).all(req.tenantId, limit);
  res.json({ data: rows.map((r) => ({ ...r, details: safeJson(r.details) })) });
}));

function safeJson(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

// Backup & restore — derived from SQLite catalog so new tables are always included.
// Tenant admins only ever export/restore their own organization's data.
const GLOBAL_TABLES = new Set([
  'tenants', 'tenant_plans', 'currencies', 'exchange_rates', 'permissions',
  'communication_templates', 'settings', 'schema_migrations', 'sqlite_sequence',
]);
// Child tables without their own tenant_id are scoped through their parent.
const CHILD_TENANT_LINKS = {
  monitor_samples: { parent: 'monitor_targets', fk: 'target_id' },
  stock_transfer_items: { parent: 'stock_transfers', fk: 'transfer_id' },
  purchase_order_items: { parent: 'purchase_orders', fk: 'purchase_order_id' },
  grn_items: { parent: 'goods_received_notes', fk: 'grn_id' },
  purchase_return_items: { parent: 'purchase_returns', fk: 'return_id' },
};

function backupTables() {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((r) => r.name);
}
function tableColumns(t) {
  return db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
}
function tableHasColumn(t, c) { return tableColumns(t).includes(c); }

function tenantRowsForTable(t, tenantId) {
  const cols = tableColumns(t);
  if (GLOBAL_TABLES.has(t)) return null;
  if (cols.includes('tenant_id')) {
    return db.prepare(`SELECT * FROM ${t} WHERE tenant_id = ?`).all(tenantId);
  }
  const link = CHILD_TENANT_LINKS[t];
  if (link) {
    return db.prepare(`SELECT * FROM ${t} WHERE ${link.fk} IN (SELECT id FROM ${link.parent} WHERE tenant_id = ?)`).all(tenantId);
  }
  return null; // unknown global/shared table: excluded from tenant backups
}

settingsRouter.get('/backup', adminOnly, asyncHandler((req, res) => {
  const isSuper = req.user.role === 'super_admin';
  const allTables = backupTables();
  const backup = {
    version: 1, exported_at: now(), scope_tenant_id: isSuper ? null : req.tenantId,
    checksum: '', tables: {},
  };
  for (const t of allTables) {
    const rows = isSuper ? db.prepare(`SELECT * FROM ${t}`).all() : tenantRowsForTable(t, req.tenantId);
    if (rows !== null) backup.tables[t] = rows;
  }
  backup.checksum = crypto.createHash('sha256').update(JSON.stringify(backup.tables)).digest('hex');
  const encrypted = boolVal(req.query.encrypted, 0);
  audit(req.user.id, 'backup.export', 'system', '', { tables: Object.keys(backup.tables).length, encrypted, scoped: !isSuper }, req.ip, req.tenantId);
  res.setHeader('Content-Disposition', `attachment; filename="isp-backup-${now().slice(0, 10)}.json"`);
  if (!encrypted) return res.json(backup);
  const payload = Buffer.from(JSON.stringify(backup), 'utf8');
  const iv = crypto.randomBytes(12);
  const key = crypto.createHash('sha256').update(process.env.ISP_TOKEN_SECRET || getSettings().token_secret || 'isp-backup-key').digest();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
  res.json({ version: 2, algorithm: 'aes-256-gcm', iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: ct.toString('base64') });
}));

settingsRouter.post('/backup/restore', adminOnly, asyncHandler((req, res) => {
  const body = req.body;
  let backup = body;
  if (body?.version === 2 && body.algorithm === 'aes-256-gcm') {
    const key = crypto.createHash('sha256').update(process.env.ISP_TOKEN_SECRET || getSettings().token_secret || 'isp-backup-key').digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(body.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(body.tag, 'base64'));
    backup = JSON.parse(Buffer.concat([decipher.update(Buffer.from(body.data, 'base64')), decipher.final()]).toString('utf8'));
  }
  if (!backup || backup.version !== 1 || !backup.tables) fail(400, 'Invalid backup file');
  if (backup.checksum) {
    const actual = crypto.createHash('sha256').update(JSON.stringify(backup.tables)).digest('hex');
    if (actual !== backup.checksum) fail(400, 'Backup integrity check failed');
  }
  const isSuper = req.user.role === 'super_admin';
  const scope = backup.scope_tenant_id ?? null;
  if (scope !== null) {
    if (!Number.isInteger(Number(scope)) || Number(scope) !== req.tenantId) {
      fail(403, 'This backup belongs to a different organization');
    }
  } else if (!isSuper) {
    fail(403, 'Only a super admin can restore a full platform backup');
  }
  const existingTables = new Set(backupTables());
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    for (const [t, rows] of Object.entries(backup.tables)) {
      if (!existingTables.has(t) || !Array.isArray(rows)) continue;
      if (scope !== null) {
        if (GLOBAL_TABLES.has(t)) continue;
        const cols = tableColumns(t);
        if (cols.includes('tenant_id')) {
          db.prepare(`DELETE FROM ${t} WHERE tenant_id = ?`).run(scope);
        } else {
          const link = CHILD_TENANT_LINKS[t];
          if (!link) continue;
          db.prepare(`DELETE FROM ${t} WHERE ${link.fk} IN (SELECT id FROM ${link.parent} WHERE tenant_id = ?)`).run(scope);
        }
      } else {
        db.prepare(`DELETE FROM ${t}`).run();
      }
      const tableCols = tableColumns(t);
      const cols = Object.keys(rows[0] || {}).filter((c) => /^[a-z_][a-z0-9_]*$/.test(c) && tableCols.includes(c));
      if (!cols.length) continue;
      const stmt = db.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
      for (const row of rows) {
        stmt.run(...cols.map((c) => {
          if (scope !== null && c === 'tenant_id') return scope;
          return row[c] ?? null;
        }));
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  audit(req.user.id, 'backup.restore', 'system', '', { scoped: scope !== null }, req.ip, req.tenantId);
  res.json({ ok: true, restored: Object.keys(backup.tables), scope_tenant_id: scope });
}));

settingsRouter.post('/system/reset-demo', superAdminOnly, asyncHandler((req, res) => {
  if (process.env.ISP_ALLOW_DEMO_RESET !== '1') {
    fail(403, 'Demo reset is disabled. Set ISP_ALLOW_DEMO_RESET=1 to enable destructive reset on non-production data.');
  }
  if (req.body?.confirmation !== 'RESET DEMO DATA') fail(400, 'Confirmation phrase "RESET DEMO DATA" is required');
  const result = seedDatabase({ force: true });
  audit(req.user.id, 'system.reset_demo', 'system', '', {}, req.ip);
  res.json({ ok: true, ...result });
}));
