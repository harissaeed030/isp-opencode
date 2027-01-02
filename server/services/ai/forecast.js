import { db } from '../../db.js';

/** Ordinary least squares linear regression over equally spaced points. */
export function linearRegression(values) {
  const n = values.length;
  if (n === 0) return { slope: 0, intercept: 0, r2: 0 };
  if (n === 1) return { slope: 0, intercept: values[0], r2: 1 };
  let sumX = 0; let sumY = 0; let sumXY = 0; let sumXX = 0; let sumYY = 0;
  for (let i = 0; i < n; i++) {
    const x = i; const y = Number(values[i]) || 0;
    sumX += x; sumY += y; sumXY += x * y; sumXX += x * x; sumYY += y * y;
  }
  const denom = n * sumXX - sumX * sumX;
  const slope = denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  const ssTot = sumYY - (sumY * sumY) / n;
  let ssRes = 0;
  for (let i = 0; i < n; i++) {
    const y = Number(values[i]) || 0;
    const pred = intercept + slope * i;
    ssRes += (y - pred) ** 2;
  }
  const r2 = ssTot > 0 ? Math.max(0, Math.min(1, 1 - ssRes / ssTot)) : 1;
  return { slope, intercept, r2 };
}

export function project(values, periods = 3) {
  const { slope, intercept, r2 } = linearRegression(values);
  const n = values.length;
  const out = [];
  for (let i = 0; i < periods; i++) {
    out.push(Math.max(0, intercept + slope * (n + i)));
  }
  return { forecast: out, slope, r2: Number(r2.toFixed(3)) };
}

export function lastMonthLabels(count) {
  const out = [];
  const now = new Date();
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

export function nextMonthLabels(fromLabels, count) {
  const last = fromLabels[fromLabels.length - 1] || new Date().toISOString().slice(0, 7);
  const [y, m] = last.split('-').map(Number);
  const out = [];
  for (let i = 1; i <= count; i++) {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** Revenue (billed vs collected) history + forecast for a tenant. Amounts in cents. */
export function forecastRevenue(tenantId, { months = 6, horizon = 3 } = {}) {
  const labels = lastMonthLabels(months);
  const history = labels.map((month) => {
    const billed = db.prepare(`SELECT COALESCE(SUM(total_cents),0) AS v FROM invoices
      WHERE tenant_id = ? AND status != 'void' AND substr(issue_date,1,7) = ?`).get(tenantId, month).v;
    const collected = db.prepare(`SELECT COALESCE(SUM(amount_cents),0) AS v FROM payments
      WHERE tenant_id = ? AND substr(received_at,1,7) = ?`).get(tenantId, month).v;
    return { month, billed_cents: billed, collected_cents: collected };
  });
  const billedFit = project(history.map((h) => h.billed_cents), horizon);
  const collectedFit = project(history.map((h) => h.collected_cents), horizon);
  const futureLabels = nextMonthLabels(labels, horizon);
  const forecast = futureLabels.map((month, i) => ({
    month,
    billed_cents: Math.round(billedFit.forecast[i]),
    collected_cents: Math.round(collectedFit.forecast[i]),
  }));
  return {
    method: 'linear_regression',
    currency: 'cents',
    history,
    forecast,
    confidence: { billed_r2: billedFit.r2, collected_r2: collectedFit.r2 },
    trend: {
      billed_direction: billedFit.slope > 0 ? 'up' : billedFit.slope < 0 ? 'down' : 'flat',
      collected_direction: collectedFit.slope > 0 ? 'up' : collectedFit.slope < 0 ? 'down' : 'flat',
    },
  };
}

/** Daily bandwidth (GB) history + forecast from RADIUS accounting sessions. */
export function forecastBandwidth(tenantId, { days = 14, horizon = 7 } = {}) {
  const today = new Date();
  const history = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i)).toISOString().slice(0, 10);
    const row = db.prepare(`SELECT COALESCE(SUM(input_octets),0) AS rx, COALESCE(SUM(output_octets),0) AS tx
      FROM radius_sessions WHERE tenant_id = ? AND substr(start_time,1,10) = ?`).get(tenantId, day);
    history.push({
      day,
      download_gb: Math.round((row.tx / 1024 ** 3) * 100) / 100,
      upload_gb: Math.round((row.rx / 1024 ** 3) * 100) / 100,
      total_gb: Math.round(((row.rx + row.tx) / 1024 ** 3) * 100) / 100,
    });
  }
  const fit = project(history.map((h) => h.total_gb), horizon);
  const forecast = fit.forecast.map((value, i) => ({
    day: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i + 1)).toISOString().slice(0, 10),
    total_gb: Math.round(value * 100) / 100,
  }));
  return {
    method: 'linear_regression',
    unit: 'GB',
    history,
    forecast,
    confidence: { r2: fit.r2 },
    trend: fit.slope > 0 ? 'up' : fit.slope < 0 ? 'down' : 'flat',
  };
}

/** Churn-risk scoring based on billing, engagement, and support signals. */
export function churnRisk(tenantId, { limit = 25 } = {}) {
  const rows = db.prepare(`SELECT s.id, s.account_no, s.full_name, s.status, s.expires_at, s.balance_cents,
      (SELECT COUNT(*) FROM invoices i WHERE i.subscriber_id = s.id AND i.status IN ('unpaid','partial') AND i.due_date < date('now')) AS overdue_invoices,
      (SELECT COALESCE(SUM(i.total_cents - i.paid_cents),0) FROM invoices i WHERE i.subscriber_id = s.id AND i.status IN ('unpaid','partial')) AS outstanding_cents,
      (SELECT COUNT(*) FROM tickets t WHERE t.subscriber_id = s.id AND t.status NOT IN ('resolved','closed')) AS open_tickets,
      (SELECT COUNT(*) FROM radius_sessions rs WHERE rs.subscriber_id = s.id AND rs.start_time >= datetime('now','-30 days')) AS sessions_30d
    FROM subscribers s WHERE s.tenant_id = ?`).all(tenantId);

  const scored = rows.map((r) => {
    let score = 0;
    const reasons = [];
    if (r.status === 'suspended' || r.status === 'expired') { score += 30; reasons.push(`account ${r.status}`); }
    if (r.status === 'pending') { score += 15; reasons.push('pending activation'); }
    if (r.overdue_invoices > 0) { score += Math.min(30, r.overdue_invoices * 12); reasons.push(`${r.overdue_invoices} overdue invoice(s)`); }
    if (r.outstanding_cents > 0) { score += 10; reasons.push(`outstanding ${(r.outstanding_cents / 100).toFixed(2)}`); }
    if (r.open_tickets > 0) { score += Math.min(15, r.open_tickets * 5); reasons.push(`${r.open_tickets} open ticket(s)`); }
    if (r.sessions_30d === 0) { score += 15; reasons.push('no RADIUS session in 30 days'); }
    if (r.expires_at) {
      const daysLeft = Math.ceil((Date.parse(r.expires_at) - Date.now()) / 86400000);
      if (daysLeft >= 0 && daysLeft <= 7) { score += 10; reasons.push(`expires in ${daysLeft} day(s)`); }
      if (daysLeft < 0) { score += 20; reasons.push('subscription expired'); }
    }
    score = Math.min(100, score);
    const level = score >= 60 ? 'high' : score >= 30 ? 'medium' : 'low';
    return { ...r, risk_score: score, risk_level: level, reasons };
  }).sort((a, b) => b.risk_score - a.risk_score);
  return { method: 'weighted_signals', total_subscribers: rows.length,
    high_risk: scored.filter((r) => r.risk_level === 'high').length,
    medium_risk: scored.filter((r) => r.risk_level === 'medium').length,
    subscribers: scored.slice(0, limit) };
}

/** Inventory stock forecast using 30-day assignment velocity. */
export function forecastInventory(tenantId) {
  const items = db.prepare(`SELECT i.id, i.sku, i.name, i.category, i.stock_qty, i.min_stock, i.unit_price_cents,
      (SELECT COUNT(*) FROM asset_assignments a WHERE a.item_id = i.id AND a.tenant_id = i.tenant_id
        AND a.assigned_at >= datetime('now','-30 days')) AS assigned_30d
    FROM inventory_items i WHERE i.tenant_id = ? ORDER BY i.id`).all(tenantId);
  const rows = items.map((it) => {
    const monthlyUsage = Number(it.assigned_30d) || 0;
    const dailyUsage = monthlyUsage / 30;
    const daysToStockout = dailyUsage > 0 ? Math.round(it.stock_qty / dailyUsage) : null;
    let risk = 'ok';
    if (it.stock_qty <= 0) risk = 'critical';
    else if (it.stock_qty <= it.min_stock || (daysToStockout !== null && daysToStockout < 7)) risk = 'critical';
    else if (daysToStockout !== null && daysToStockout < 14) risk = 'warning';
    const target = Math.max(it.min_stock * 2, monthlyUsage * 2);
    const reorderQty = Math.max(0, Math.ceil(target - it.stock_qty));
    return { ...it, monthly_usage: monthlyUsage, days_to_stockout: daysToStockout, risk_level: risk, suggested_reorder_qty: reorderQty };
  }).sort((a, b) => {
    const order = { critical: 0, warning: 1, ok: 2 };
    return order[a.risk_level] - order[b.risk_level] || (a.days_to_stockout ?? 9999) - (b.days_to_stockout ?? 9999);
  });
  return { method: 'consumption_velocity', total_items: rows.length,
    critical: rows.filter((r) => r.risk_level === 'critical').length,
    warning: rows.filter((r) => r.risk_level === 'warning').length,
    items: rows };
}
