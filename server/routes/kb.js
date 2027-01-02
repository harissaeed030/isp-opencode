import { Router } from 'express';
import { db, now, audit } from '../db.js';
import { authRequired } from '../auth.js';
import { asyncHandler, fail, intVal, strVal, enumVal, paginate, buildWhere } from '../lib/http.js';
import { requirePermission } from '../services/security.js';
import { tenantWhere } from '../services/tenancy.js';

export const kbRouter = Router();
kbRouter.use(authRequired);

const STATUSES = ['draft', 'published'];

function slugify(text) {
  return String(text || '').toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 90) || `article-${Date.now()}`;
}

function normalizeTags(raw) {
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean).slice(0, 15).join(',');
  return String(raw || '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 15).join(',');
}

function articleRow(id, tenantId) {
  return db.prepare(`SELECT a.*, c.name AS category_name FROM kb_articles a
    LEFT JOIN kb_categories c ON c.id = a.category_id
    WHERE a.id = ? AND ${tenantWhere(tenantId, 'a')}`).get(id, tenantId);
}

kbRouter.get('/categories', asyncHandler((req, res) => {
  const rows = db.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM kb_articles a WHERE a.category_id = c.id AND a.status = 'published') AS article_count
    FROM kb_categories c WHERE ${tenantWhere(req.tenantId, 'c')} ORDER BY c.sort_order, c.name`).all(req.tenantId);
  res.json({ data: rows });
}));

kbRouter.post('/categories', requirePermission('kb.write'), asyncHandler((req, res) => {
  const name = strVal(req.body.name, 'name', { max: 80, required: true });
  const desc = strVal(req.body.description, 'description', { max: 400 });
  const sort = intVal(req.body.sort_order, 'sort_order', { def: 0 });
  const dup = db.prepare(`SELECT id FROM kb_categories WHERE name = ? AND ${tenantWhere(req.tenantId)}`).get(name, req.tenantId);
  if (dup) fail(409, 'Category already exists');
  const r = db.prepare('INSERT INTO kb_categories (tenant_id, name, description, sort_order, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(req.tenantId, name, desc, sort, now());
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'kb.category.create', 'kb_category', id, { name }, req.ip, req.tenantId);
  res.status(201).json({ category: db.prepare(`SELECT * FROM kb_categories WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId) });
}));

kbRouter.put('/categories/:id', requirePermission('kb.write'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT * FROM kb_categories WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'Category not found');
  const name = strVal(req.body.name ?? existing.name, 'name', { max: 80, required: true });
  const dup = db.prepare(`SELECT id FROM kb_categories WHERE name = ? AND id != ? AND ${tenantWhere(req.tenantId)}`).get(name, id, req.tenantId);
  if (dup) fail(409, 'Category already exists');
  db.prepare(`UPDATE kb_categories SET name = ?, description = ?, sort_order = ? WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .run(name, strVal(req.body.description ?? existing.description, 'description', { max: 400 }),
      intVal(req.body.sort_order ?? existing.sort_order, 'sort_order', { def: 0 }), id, req.tenantId);
  audit(req.user.id, 'kb.category.update', 'kb_category', id, { name }, req.ip, req.tenantId);
  res.json({ category: db.prepare(`SELECT * FROM kb_categories WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId) });
}));

kbRouter.delete('/categories/:id', requirePermission('kb.write'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT id, name FROM kb_categories WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'Category not found');
  db.prepare(`UPDATE kb_articles SET category_id = NULL WHERE category_id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  db.prepare(`DELETE FROM kb_categories WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'kb.category.delete', 'kb_category', id, { name: existing.name }, req.ip, req.tenantId);
  res.json({ ok: true });
}));

kbRouter.get('/articles', asyncHandler((req, res) => {
  const { page, limit, offset } = paginate(req, 25, 100);
  const conds = [tenantWhere(req.tenantId, 'a')];
  const params = [req.tenantId];
  const status = strVal(req.query.status, 'status', { max: 20 });
  if (status) { conds.push('a.status = ?'); params.push(enumVal(status, STATUSES, 'status')); }
  if (req.query.category_id) { conds.push('a.category_id = ?'); params.push(intVal(req.query.category_id, 'category_id', { min: 1 })); }
  if (req.query.search) {
    for (const term of String(req.query.search).trim().split(/\s+/).filter(Boolean).slice(0, 6)) {
      const q = `%${term}%`;
      conds.push('(a.title LIKE ? OR a.summary LIKE ? OR a.body LIKE ? OR a.tags LIKE ?)');
      params.push(q, q, q, q);
    }
  }
  const where = buildWhere(conds, params);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM kb_articles a ${where}`).get(...params).c;
  const data = db.prepare(`SELECT a.*, c.name AS category_name FROM kb_articles a
    LEFT JOIN kb_categories c ON c.id = a.category_id ${where}
    ORDER BY a.updated_at DESC, a.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  res.json({ data, total, page, limit, pages: Math.ceil(total / limit) });
}));

kbRouter.get('/search', asyncHandler((req, res) => {
  const q = strVal(req.query.q, 'q', { max: 100 }).trim();
  if (!q) return res.json({ data: [] });
  const params = [req.tenantId];
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 6).map((term) => {
    const like = `%${term}%`;
    params.push(like, like, like, like);
    return '(a.title LIKE ? OR a.summary LIKE ? OR a.body LIKE ? OR a.tags LIKE ?)';
  });
  const rows = db.prepare(`SELECT a.id, a.title, a.slug, a.summary, a.tags, a.views, c.name AS category_name
    FROM kb_articles a LEFT JOIN kb_categories c ON c.id = a.category_id
    WHERE ${tenantWhere(req.tenantId, 'a')} AND a.status = 'published'
      AND ${terms.join(' AND ')}
    ORDER BY a.views DESC, a.updated_at DESC LIMIT 20`).all(...params);
  res.json({ data: rows });
}));

kbRouter.get('/articles/:id', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const row = articleRow(id, req.tenantId);
  if (!row) fail(404, 'Article not found');
  res.json({ article: row });
}));

kbRouter.post('/articles', requirePermission('kb.write'), asyncHandler((req, res) => {
  const title = strVal(req.body.title, 'title', { max: 200, required: true });
  const summary = strVal(req.body.summary, 'summary', { max: 500 });
  const body = strVal(req.body.body, 'body', { max: 30000, required: true });
  const tags = normalizeTags(req.body.tags);
  const status = enumVal(req.body.status, STATUSES, 'status', 'published');
  let categoryId = req.body.category_id ? intVal(req.body.category_id, 'category_id', { min: 1 }) : null;
  if (categoryId && !db.prepare(`SELECT id FROM kb_categories WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(categoryId, req.tenantId)) {
    fail(400, 'Category not found');
  }
  let slug = strVal(req.body.slug, 'slug', { max: 100 }) || slugify(title);
  let existing = db.prepare(`SELECT id FROM kb_articles WHERE slug = ? AND ${tenantWhere(req.tenantId)}`).get(slug, req.tenantId);
  if (existing) {
    if (req.body.slug) fail(409, 'Slug already exists');
    slug = `${slug}-${Date.now().toString(36)}`;
  }
  const ts = now();
  const r = db.prepare(`INSERT INTO kb_articles
    (tenant_id, category_id, title, slug, summary, body, tags, status, author_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(req.tenantId, categoryId || null, title, slug, summary, body, tags, status, req.user.id, ts, ts);
  const id = Number(r.lastInsertRowid);
  audit(req.user.id, 'kb.article.create', 'kb_article', id, { title, status }, req.ip, req.tenantId);
  res.status(201).json({ article: articleRow(id, req.tenantId) });
}));

kbRouter.put('/articles/:id', requirePermission('kb.write'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT * FROM kb_articles WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'Article not found');
  const title = strVal(req.body.title ?? existing.title, 'title', { max: 200, required: true });
  const body = strVal(req.body.body ?? existing.body, 'body', { max: 30000, required: true });
  let categoryId = req.body.category_id !== undefined
    ? (req.body.category_id ? intVal(req.body.category_id, 'category_id', { min: 1 }) : null)
    : existing.category_id;
  if (categoryId && !db.prepare(`SELECT id FROM kb_categories WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(categoryId, req.tenantId)) {
    fail(400, 'Category not found');
  }
  let slug = strVal(req.body.slug ?? existing.slug, 'slug', { max: 100 }) || existing.slug;
  if (slug !== existing.slug) {
    const dup = db.prepare(`SELECT id FROM kb_articles WHERE slug = ? AND id != ? AND ${tenantWhere(req.tenantId)}`).get(slug, id, req.tenantId);
    if (dup) fail(409, 'Slug already exists');
  }
  db.prepare(`UPDATE kb_articles SET category_id = ?, title = ?, slug = ?, summary = ?, body = ?, tags = ?, status = ?, updated_at = ?
    WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .run(categoryId || null, title, slug,
      strVal(req.body.summary ?? existing.summary, 'summary', { max: 500 }), body,
      req.body.tags !== undefined ? normalizeTags(req.body.tags) : existing.tags,
      enumVal(req.body.status, STATUSES, 'status', existing.status),
      now(), id, req.tenantId);
  audit(req.user.id, 'kb.article.update', 'kb_article', id, { title }, req.ip, req.tenantId);
  res.json({ article: articleRow(id, req.tenantId) });
}));

kbRouter.delete('/articles/:id', requirePermission('kb.write'), asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const existing = db.prepare(`SELECT id, title FROM kb_articles WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  if (!existing) fail(404, 'Article not found');
  db.prepare(`DELETE FROM kb_articles WHERE id = ? AND ${tenantWhere(req.tenantId)}`).run(id, req.tenantId);
  audit(req.user.id, 'kb.article.delete', 'kb_article', id, { title: existing.title }, req.ip, req.tenantId);
  res.json({ ok: true });
}));

kbRouter.post('/articles/:id/feedback', asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const exists = db.prepare(`SELECT id FROM kb_articles WHERE id = ? AND ${tenantWhere(req.tenantId)} AND status = 'published'`).get(id, req.tenantId);
  if (!exists) fail(404, 'Article not found');
  const helpful = req.body.helpful === true || req.body.helpful === 1 || req.body.helpful === 'true';
  db.prepare(helpful
    ? `UPDATE kb_articles SET helpful_count = helpful_count + 1 WHERE id = ? AND ${tenantWhere(req.tenantId)}`
    : `UPDATE kb_articles SET not_helpful_count = not_helpful_count + 1 WHERE id = ? AND ${tenantWhere(req.tenantId)}`)
    .run(id, req.tenantId);
  const row = db.prepare(`SELECT helpful_count, not_helpful_count FROM kb_articles WHERE id = ? AND ${tenantWhere(req.tenantId)}`).get(id, req.tenantId);
  res.json({ ok: true, ...row });
}));
