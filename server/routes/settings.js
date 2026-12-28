import { Router } from 'express';
import { db, now, hashPassword, getSettings, setSetting, audit, DEFAULT_SETTINGS } from '../db.js';
import { authRequired, adminOnly, publicUser, ROLES } from '../auth.js';
import { asyncHandler, fail, strVal, intVal, enumVal, boolVal } from '../lib/http.js';
import { seedDatabase } from '../seed.js';

export const settingsRouter = Router();
settingsRouter.use(authRequired);

const ALLOWED_SETTINGS = new Set([
  ...Object.keys(DEFAULT_SETTINGS), 'payment_prefix', 'allow_negative_balance', 'low_balance_threshold',
]);

settingsRouter.get('/settings', (_req, res) => res.json({ settings: getSettings() }));

settingsRouter.put('/settings', adminOnly, asyncHandler((req, res) => {
  const entries = Object.entries(req.body || {});
  for (const [key, value] of entries) {
    if (!ALLOWED_SETTINGS.has(key)) continue;
    if (key.startsWith('radius_') && key !== 'radius_enabled' && key.endsWith('_port')) {
      intVal(value, key, { min: 1, max: 65535, required: true });
    }
    setSetting(key, value);
  }
  audit(req.user.id, 'settings.update', 'settings', '', Object.fromEntries(entries), req.ip);
  res.json({ settings: getSettings() });
}));

// Staff users
settingsRouter.get('/users', adminOnly, asyncHandler((_req, res) => {
  const rows = db.prepare('SELECT * FROM users ORDER BY id').all().map(publicUser);
  res.json({ data: rows, roles: ROLES });
}));

settingsRouter.post('/users', adminOnly, asyncHandler((req, res) => {
  const username = strVal(req.body.username, 'username', { max: 60, required: true }).toLowerCase();
  const password = String(req.body.password || '');
  if (password.length < 6) fail(400, 'Password must be at least 6 characters');
  const role = enumVal(req.body.role, ROLES, 'role', 'support');
  if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) fail(409, 'Username already exists');
  const r = db.prepare(`INSERT INTO users (username, full_name, email, role, password_hash, active, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(username, strVal(req.body.full_name, 'full_name', { max: 120, required: true }),
      strVal(req.body.email, 'email', { max: 150 }), role, hashPassword(password),
      boolVal(req.body.active, 1), now());
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'user.create', 'user', id, { username, role }, req.ip);
  res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
}));

settingsRouter.put('/users/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!existing) fail(404, 'User not found');
  const password = String(req.body.password || '');
  if (password && password.length < 6) fail(400, 'Password must be at least 6 characters');
  db.prepare('UPDATE users SET full_name=?, email=?, role=?, active=?, password_hash=? WHERE id=?')
    .run(strVal(req.body.full_name ?? existing.full_name, 'full_name', { max: 120, required: true }),
      strVal(req.body.email ?? existing.email, 'email', { max: 150 }),
      enumVal(req.body.role, ROLES, 'role', existing.role),
      boolVal(req.body.active, existing.active),
      password ? hashPassword(password) : existing.password_hash, id);
  audit(req.user.id, 'user.update', 'user', id, {}, req.ip);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
}));

settingsRouter.delete('/users/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  if (id === req.user.id) fail(400, 'You cannot delete your own account');
  const u = db.prepare('SELECT id, username FROM users WHERE id = ?').get(id);
  if (!u) fail(404, 'User not found');
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  audit(req.user.id, 'user.delete', 'user', id, { username: u.username }, req.ip);
  res.json({ ok: true });
}));

// Audit log
settingsRouter.get('/audit', adminOnly, asyncHandler((req, res) => {
  const limit = Math.min(200, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: 100 })));
  const rows = db.prepare(`SELECT a.*, u.username, u.full_name FROM audit_logs a
                           LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?`).all(limit);
  res.json({ data: rows.map((r) => ({ ...r, details: safeJson(r.details) })) });
}));

function safeJson(s) {
  try { return JSON.parse(s); } catch { return {}; }
}

// Backup & restore
const TABLES = ['settings', 'users', 'plans', 'nas_devices', 'subscribers', 'radius_sessions',
  'invoices', 'invoice_items', 'payments', 'tickets', 'ticket_comments', 'audit_logs',
  'inventory_items', 'asset_assignments', 'network_events', 'notifications', 'vouchers',
  'quota_alerts', 'quota_overrides', 'ip_pools', 'ip_allocations', 'announcements'];

settingsRouter.get('/backup', adminOnly, asyncHandler((req, res) => {
  const backup = { version: 1, exported_at: now(), tables: {} };
  for (const t of TABLES) backup.tables[t] = db.prepare(`SELECT * FROM ${t}`).all();
  audit(req.user.id, 'backup.export', 'system', '', { tables: TABLES.length }, req.ip);
  res.setHeader('Content-Disposition', `attachment; filename="isp-backup-${now().slice(0, 10)}.json"`);
  res.json(backup);
}));

settingsRouter.post('/backup/restore', adminOnly, asyncHandler((req, res) => {
  const backup = req.body;
  if (!backup || backup.version !== 1 || !backup.tables) fail(400, 'Invalid backup file');
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    for (const t of TABLES) {
      if (!Array.isArray(backup.tables[t])) continue;
      db.prepare(`DELETE FROM ${t}`).run();
      const cols = Object.keys(backup.tables[t][0] || {});
      if (!cols.length) continue;
      const stmt = db.prepare(`INSERT INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
      for (const row of backup.tables[t]) stmt.run(...cols.map((c) => row[c] ?? null));
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  audit(req.user.id, 'backup.restore', 'system', '', {}, req.ip);
  res.json({ ok: true, restored: Object.keys(backup.tables) });
}));

settingsRouter.post('/system/reset-demo', adminOnly, asyncHandler((req, res) => {
  const result = seedDatabase({ force: true });
  audit(req.user.id, 'system.reset_demo', 'system', '', {}, req.ip);
  res.json({ ok: true, ...result });
}));
