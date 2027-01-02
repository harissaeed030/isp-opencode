import { Router } from 'express';
import { db } from '../db.js';
import { authRequired } from '../auth.js';
import { asyncHandler, strVal } from '../lib/http.js';

/**
 * Cross-module quick search. Every query is filtered by the caller's tenant so results can never
 * leak records belonging to another organization.
 */
export const searchRouter = Router();
searchRouter.use(authRequired);

searchRouter.get('/', asyncHandler((req, res) => {
  const q = strVal(req.query.q, 'q', { max: 100 }).trim();
  if (q.length < 2) return res.json({ query: q, groups: [], total: 0 });
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 5);
  const whereFor = (fields, params) => terms.map((term) => {
    const like = `%${term}%`;
    return `(${fields.map((f) => { params.push(like); return `${f} LIKE ?`; }).join(' OR ')})`;
  }).join(' AND ');
  const t = req.tenantId;

  const p1 = [t];
  const subscribers = db.prepare(`SELECT id, account_no, full_name, status, phone, pppoe_username
    FROM subscribers WHERE tenant_id = ? AND ${whereFor(['account_no', 'full_name', 'phone', 'pppoe_username', 'email'], p1)}
    ORDER BY id DESC LIMIT 6`).all(...p1);
  const p2 = [t];
  const invoices = db.prepare(`SELECT i.id, i.number, i.status, i.total_cents, i.paid_cents, s.account_no, s.full_name
    FROM invoices i LEFT JOIN subscribers s ON s.id = i.subscriber_id
    WHERE i.tenant_id = ? AND ${whereFor(['i.number', 's.account_no', 's.full_name'], p2)}
    ORDER BY i.id DESC LIMIT 5`).all(...p2);
  const p3 = [t];
  const tickets = db.prepare(`SELECT id, number, title, status, priority
    FROM tickets WHERE tenant_id = ? AND ${whereFor(['number', 'title', 'description'], p3)}
    ORDER BY id DESC LIMIT 5`).all(...p3);
  const p4 = [t];
  const inventory = db.prepare(`SELECT id, sku, name, category, stock_qty, unit_price_cents
    FROM inventory_items WHERE tenant_id = ? AND ${whereFor(['sku', 'name', 'manufacturer', 'model'], p4)}
    ORDER BY id DESC LIMIT 5`).all(...p4);
  const p5 = [t];
  const kb = db.prepare(`SELECT id, title, slug, summary, status
    FROM kb_articles WHERE tenant_id = ? AND status = 'published' AND ${whereFor(['title', 'summary', 'body', 'tags'], p5)}
    ORDER BY views DESC LIMIT 5`).all(...p5);

  const groups = [
    { type: 'subscribers', label: 'Subscribers', route: 'subscribers', items: subscribers.map((s) => ({
      id: s.id, title: s.full_name, subtitle: `${s.account_no} · ${s.status}`, route: `subscriber:${s.id}`,
    })) },
    { type: 'invoices', label: 'Invoices', route: 'invoices', items: invoices.map((i) => ({
      id: i.id, title: i.number, subtitle: `${i.full_name || '—'} · ${i.status}`, route: 'invoices',
    })) },
    { type: 'tickets', label: 'Support Tickets', route: 'tickets', items: tickets.map((tk) => ({
      id: tk.id, title: `${tk.number} — ${tk.title}`, subtitle: `${tk.status} · ${tk.priority}`, route: 'tickets',
    })) },
    { type: 'inventory', label: 'Inventory', route: 'inventory', items: inventory.map((it) => ({
      id: it.id, title: `${it.sku} — ${it.name}`, subtitle: `${it.stock_qty} in stock`, route: 'inventory',
    })) },
    { type: 'kb', label: 'Knowledge Base', route: 'kb', items: kb.map((a) => ({
      id: a.id, title: a.title, subtitle: a.summary || a.slug, route: 'kb',
    })) },
  ].filter((g) => g.items.length > 0);

  res.json({ query: q, groups, total: groups.reduce((sum, g) => sum + g.items.length, 0) });
}));
