import { Router } from 'express';
import crypto from 'node:crypto';
import { db, now, hashPassword, getSettings, setSetting, audit, DEFAULT_SETTINGS } from '../db.js';
import { authRequired, adminOnly, publicUser, ROLES } from '../auth.js';
import { asyncHandler, fail, strVal, intVal, enumVal, boolVal, validatePasswordStrength } from '../lib/http.js';
import { tenantWhere } from '../services/tenancy.js';
import { seedDatabase } from '../seed.js';
import { enforcePasswordNotReused, rememberPassword, revokeAllSessions } from '../services/security.js';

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
    if (['security_session_hours', 'security_max_failed_logins', 'security_lockout_minutes', 'security_password_history',
      'billing_due_days', 'dunning_reminder_days', 'dunning_suspend_days', 'monitor_interval_sec',
      'session_timeout_sec', 'fup_warning_pct', 'tax_rate'].includes(key)) {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) fail(400, `${key} must be a non-negative number`);
      if (key.startsWith('security_') && (n < 1 || n > 10000)) fail(400, `${key} must be between 1 and 10000`);
    }
    if (key.endsWith('_enabled') || key.endsWith('_allow_payments') || key.startsWith('allow_') ||
      key === 'require_2fa_admin') {
      if (!['true', 'false', '1', '0', true, false].includes(value)) fail(400, `${key} must be true or false`);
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
  if (existing.role === 'super_admin' && req.user.role !== 'super_admin') fail(403, 'Only a super admin can modify a super admin account');
  const password = String(req.body.password || '');
  if (password) {
    validatePasswordStrength(password);
    enforcePasswordNotReused(id, password);
    rememberPassword(existing);
  }
  const role = enumVal(req.body.role, ROLES, 'role', existing.role);
  if (role === 'super_admin' && req.user.role !== 'super_admin') fail(403, 'Only a super admin can assign super admin role');
  db.prepare(`UPDATE users SET full_name=?, email=?, role=?, active=?, password_hash=? WHERE id=? AND ${tenantWhere(req.tenantId)}`)
    .run(strVal(req.body.full_name ?? existing.full_name, 'full_name', { max: 120, required: true }),
      strVal(req.body.email ?? existing.email, 'email', { max: 150 }),
      role,
      boolVal(req.body.active, existing.active),
      password ? hashPassword(password) : existing.password_hash, id, req.tenantId);
  if (password) revokeAllSessions(id);
  audit(req.user.id, 'user.update', 'user', id, { password_changed: Boolean(password) }, req.ip, req.tenantId);
  res.json({ user: publicUser(db.prepare(`SELECT * FROM users WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId)) });
}));

settingsRouter.delete('/users/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (id === req.user.id) fail(400, 'You cannot delete your own account');
  const u = db.prepare(`SELECT id, username, role FROM users WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!u) fail(404, 'User not found');
  if (u.role === 'super_admin' && req.user.role !== 'super_admin') fail(403, 'Only a super admin can delete a super admin account');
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
    let rows = isSuper ? db.prepare(`SELECT * FROM ${t}`).all() : tenantRowsForTable(t, req.tenantId);
    if (rows !== null) {
      // Tenant exports never include credential material for staff accounts.
      if (!isSuper && t === 'users') {
        rows = rows.map((r) => {
          const { password_hash, two_factor_secret, two_factor_backup_codes, ...safe } = r;
          return { ...safe, two_factor_enabled: r.two_factor_enabled || 0 };
        });
      }
      backup.tables[t] = rows;
    }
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

const RESTORABLE_ROLES = new Set(['admin', 'technician', 'support', 'billing', 'viewer']);

// Tenant-scoped user restore upserts by username and never replaces credentials,
// so a restore cannot lock out current staff or escalate privileges.
function restoreScopedUsers(rows, scopeId) {
  const findByName = db.prepare('SELECT * FROM users WHERE username = ?');
  const insertStmt = db.prepare(`INSERT INTO users (tenant_id, username, full_name, email, role, password_hash, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateStmt = db.prepare('UPDATE users SET full_name = ?, email = ?, role = ?, active = ? WHERE id = ? AND tenant_id = ?');
  for (const row of rows) {
    const username = String(row.username || '').trim().toLowerCase();
    if (!username) fail(400, 'User row is missing username');
    const role = RESTORABLE_ROLES.has(String(row.role)) ? String(row.role) : 'support';
    const fullName = strVal(row.full_name ?? username, 'full_name', { max: 120, required: true });
    const email = strVal(row.email ?? '', 'email', { max: 150 });
    const active = boolVal(row.active, 1);
    const existing = findByName.get(username);
    if (existing) {
      if (Number(existing.tenant_id) !== scopeId) fail(409, 'Backup user conflicts with another organization');
      updateStmt.run(fullName, email, role, active, existing.id, scopeId);
    } else {
      insertStmt.run(scopeId, username, fullName, email, role,
        hashPassword(crypto.randomBytes(32).toString('hex')), active, row.created_at || now());
    }
  }
}

settingsRouter.post('/backup/restore', adminOnly, asyncHandler((req, res) => {
  const body = req.body;
  let backup = body;
  if (body?.version === 2 && body.algorithm === 'aes-256-gcm') {
    const key = crypto.createHash('sha256').update(process.env.ISP_TOKEN_SECRET || getSettings().token_secret || 'isp-backup-key').digest();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(body.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(body.tag, 'base64'));
    try {
      backup = JSON.parse(Buffer.concat([decipher.update(Buffer.from(body.data, 'base64')), decipher.final()]).toString('utf8'));
    } catch {
      fail(400, 'Invalid encrypted backup file');
    }
  }
  if (!backup || backup.version !== 1 || !backup.tables || typeof backup.tables !== 'object' || Array.isArray(backup.tables)) {
    fail(400, 'Invalid backup file');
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
  if (!backup.checksum) fail(400, 'Backup checksum is required');
  const actual = crypto.createHash('sha256').update(JSON.stringify(backup.tables)).digest('hex');
  if (actual !== backup.checksum) fail(400, 'Backup integrity check failed');
  const scopeId = scope !== null ? Number(scope) : null;
  const existingTables = new Set(backupTables());
  // Validate payload before touching any row.
  for (const [t, rows] of Object.entries(backup.tables)) {
    if (!existingTables.has(t)) continue;
    if (!Array.isArray(rows)) fail(400, `Backup table ${t} must be an array`);
    if (scopeId !== null && GLOBAL_TABLES.has(t)) continue;
    const cols = tableColumns(t);
    if (!cols.includes('tenant_id') && !CHILD_TENANT_LINKS[t] && scopeId !== null) continue;
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) fail(400, `Invalid row in backup table ${t}`);
      if (t === 'users' && scopeId !== null && String(row.role) === 'super_admin') {
        fail(403, 'Scoped backup cannot restore super admin accounts');
      }
    }
  }
  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const [t, rows] of Object.entries(backup.tables)) {
      if (!existingTables.has(t)) continue;
      const cols = tableColumns(t);
      if (scopeId !== null) {
        if (GLOBAL_TABLES.has(t)) continue;
        if (t === 'users') {
          restoreScopedUsers(rows, scopeId);
          continue;
        }
        if (cols.includes('tenant_id')) {
          // Prevent primary-key collisions with another tenant's rows.
          if (cols.includes('id') && rows.some((r) => r.id !== undefined && r.id !== null && r.id !== '')) {
            for (const r of rows) {
              if (r.id === undefined || r.id === null || r.id === '') continue;
              const clash = db.prepare(`SELECT tenant_id FROM ${t} WHERE id = ?`).get(r.id);
              if (clash && Number(clash.tenant_id) !== scopeId) fail(409, `Backup row conflicts with another organization in ${t}`);
            }
          }
          db.prepare(`DELETE FROM ${t} WHERE tenant_id = ?`).run(scopeId);
        } else {
          const link = CHILD_TENANT_LINKS[t];
          if (!link) continue;
          db.prepare(`DELETE FROM ${t} WHERE ${link.fk} IN (SELECT id FROM ${link.parent} WHERE tenant_id = ?)`).run(scopeId);
        }
      } else {
        db.prepare(`DELETE FROM ${t}`).run();
      }
      const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((c) => /^[a-z_][a-z0-9_]*$/.test(c) && cols.includes(c));
      if (!keys.length || !rows.length) continue;
      const stmt = db.prepare(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`);
      for (const row of rows) {
        stmt.run(...keys.map((c) => (scopeId !== null && c === 'tenant_id' ? scopeId : (row[c] ?? null))));
      }
    }
    const fkErrors = db.prepare('PRAGMA foreign_key_check').all();
    if (fkErrors.length) fail(400, 'Backup violates referential integrity');
    db.exec('COMMIT;');
  } catch (err) {
    try { db.exec('ROLLBACK;'); } catch { /* ignore rollback failure */ }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  audit(req.user.id, 'backup.restore', 'system', '', { scoped: scopeId !== null }, req.ip, req.tenantId);
  res.json({ ok: true, restored: Object.keys(backup.tables), scope_tenant_id: scopeId });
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
