import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { fail } from '../lib/http.js';
import { getTenant } from './tenancy.js';
import { rateLimit } from './security.js';

export const DEFAULT_API_PLAN = {
  id: null,
  name: 'Default',
  rate_limit_per_min: 120,
  burst_limit: 60,
  monthly_quota: 100000,
};

export function hashApiKey(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

export function extractApiKey(req) {
  const header = req.headers['x-api-key'];
  if (Array.isArray(header) && header.length) return String(header[0]).trim();
  if (header) return String(header).trim();
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token.startsWith('isk_')) return token;
  }
  return null;
}

export function startOfUtcMonth(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).toISOString();
}

export function startOfUtcDay(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
}

function secondsUntilNextUtcMonth() {
  const d = new Date();
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return Math.max(1, Math.ceil((next - Date.now()) / 1000));
}

/**
 * Authenticate external /api/v1 requests by API key, enforce the key's rate plan
 * (per-second burst, per-minute rate and monthly quota) and log usage for analytics.
 */
export function apiKeyAuth(req, res, next) {
  try {
    const raw = extractApiKey(req);
    if (!raw || !raw.startsWith('isk_')) {
      fail(401, 'API key required. Send X-API-Key or Authorization: Bearer isk_...');
    }
    const key = db.prepare(`SELECT k.*, p.name AS plan_name, p.rate_limit_per_min, p.burst_limit,
        p.monthly_quota, p.active AS plan_active
      FROM api_keys k LEFT JOIN api_rate_plans p ON p.id = k.rate_plan_id
      WHERE k.key_hash = ? AND k.active = 1`).get(hashApiKey(raw));
    if (!key) fail(401, 'Invalid or revoked API key');

    const tenant = getTenant(key.tenant_id);
    if (!tenant) fail(403, 'Organization not found');
    if (tenant.status !== 'active') fail(403, 'Organization account is not active');
    if (tenant.subscription_expires_at && Date.parse(tenant.subscription_expires_at) < Date.now()) {
      fail(403, 'Organization subscription has expired');
    }
    if (key.rate_plan_id && (key.plan_active === 0 || !key.plan_name)) {
      fail(403, 'API rate plan is inactive');
    }

    const plan = key.rate_plan_id ? {
      id: key.rate_plan_id,
      name: key.plan_name,
      rate_limit_per_min: Math.max(1, Number(key.rate_limit_per_min) || DEFAULT_API_PLAN.rate_limit_per_min),
      burst_limit: Math.max(1, Number(key.burst_limit) || DEFAULT_API_PLAN.burst_limit),
      monthly_quota: Math.max(1, Number(key.monthly_quota) || DEFAULT_API_PLAN.monthly_quota),
    } : DEFAULT_API_PLAN;

    // Log every authenticated key request, including quota/rate-limit rejections,
    // so operators can see abuse and repeated 429 responses in analytics.
    const startedAt = Date.now();
    res.on('finish', () => {
      try {
        db.prepare(`INSERT INTO api_request_log
          (tenant_id, api_key_id, method, path, status_code, latency_ms, ip_address, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
          key.tenant_id, key.id, req.method, String(req.originalUrl || req.url || '').slice(0, 300),
          res.statusCode, Date.now() - startedAt, String(req.ip || ''), now()
        );
      } catch { /* analytics logging must never break API responses */ }
    });

    const monthStart = startOfUtcMonth();
    const monthCount = db.prepare(
      'SELECT COUNT(*) AS c FROM api_request_log WHERE api_key_id = ? AND created_at >= ?'
    ).get(key.id, monthStart).c;
    if (monthCount >= plan.monthly_quota) {
      res.setHeader('Retry-After', String(secondsUntilNextUtcMonth()));
      res.setHeader('X-RateLimit-Monthly-Limit', String(plan.monthly_quota));
      res.setHeader('X-RateLimit-Monthly-Remaining', '0');
      return res.status(429).json({ error: 'Monthly API quota exceeded for this rate plan' });
    }

    const burst = rateLimit({ key: `api-key:${key.id}:burst`, max: plan.burst_limit, windowMs: 1000 });
    const minute = rateLimit({ key: `api-key:${key.id}:minute`, max: plan.rate_limit_per_min, windowMs: 60000 });
    res.setHeader('X-RateLimit-Limit', String(plan.rate_limit_per_min));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, minute.remaining ?? 0)));
    res.setHeader('X-RateLimit-Monthly-Limit', String(plan.monthly_quota));
    res.setHeader('X-RateLimit-Monthly-Remaining', String(Math.max(0, plan.monthly_quota - monthCount - 1)));
    if (!burst.allowed || !minute.allowed) {
      const retryAfter = !burst.allowed ? burst.retryAfterSec : minute.retryAfterSec;
      res.setHeader('Retry-After', String(Math.max(1, retryAfter || 1)));
      return res.status(429).json({ error: 'API rate limit exceeded for this rate plan' });
    }

    req.apiKey = {
      id: key.id,
      tenant_id: key.tenant_id,
      name: key.name,
      key_prefix: key.key_prefix,
    };
    req.apiPlan = plan;
    req.apiTenant = tenant;
    req.apiKeyMonthCount = monthCount;
    db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(now(), key.id);
    next();
  } catch (err) {
    next(err);
  }
}
