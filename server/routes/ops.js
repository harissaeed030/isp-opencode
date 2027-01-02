import { Router } from 'express';
import crypto from 'node:crypto';
import { db, now, audit, nextNumber } from '../db.js';
import { authRequired, adminOnly, requireRoles } from '../auth.js';
import { asyncHandler, fail, strVal, intVal, enumVal, boolVal, requireFields } from '../lib/http.js';
import { startOfUtcMonth, startOfUtcDay } from '../services/api-platform.js';

export const opsRouter = Router();
opsRouter.use(authRequired);


function shapingTarget(targetType, targetId, tenantId) {
  if (targetId === null || targetId === undefined || targetId === '') return null;
  const table = targetType === 'subscriber' ? 'subscribers' : targetType === 'plan' ? 'plans' : targetType === 'zone' ? 'ip_pools' : null;
  if (!table) return null;
  return tenantRef(table, targetId, tenantId, 'Shaping target');
}

function tenantRef(table, id, tenantId, label) {
  if (id === null || id === undefined || id === '') return null;
  const num = intVal(id, 'id', { min: 1 });
  if (!db.prepare(`SELECT id FROM ${table} WHERE id = ? AND tenant_id = ?`).get(num, tenantId)) fail(404, `${label} not found`);
  return num;
}

// --- API rate plans / keys (for external integrations) ---
opsRouter.get('/rate-plans', requireRoles('admin','super_admin','support','billing'), asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM api_rate_plans WHERE tenant_id = ? ORDER BY id DESC').all(req.tenantId) });
}));
opsRouter.post('/rate-plans', adminOnly, asyncHandler((req, res) => {
  requireFields(req.body, ['name']);
  const r = db.prepare(`INSERT INTO api_rate_plans (tenant_id,name,rate_limit_per_min,burst_limit,monthly_quota,active,created_at)
    VALUES (?,?,?,?,?,?,?)`).run(req.tenantId,
    strVal(req.body.name,'name',{max:120,required:true}),
    intVal(req.body.rate_limit_per_min,'rate_limit_per_min',{min:1,def:120}),
    intVal(req.body.burst_limit,'burst_limit',{min:1,def:60}),
    intVal(req.body.monthly_quota,'monthly_quota',{min:1,def:100000}),
    boolVal(req.body.active,1), now());
  res.status(201).json({ data: db.prepare('SELECT * FROM api_rate_plans WHERE id=?').get(Number(r.lastInsertRowid)) });
}));
opsRouter.put('/rate-plans/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id,'id',{min:1,required:true});
  const row = db.prepare('SELECT * FROM api_rate_plans WHERE id=? AND tenant_id=?').get(id, req.tenantId);
  if (!row) fail(404,'Rate plan not found');
  db.prepare(`UPDATE api_rate_plans SET name=?,rate_limit_per_min=?,burst_limit=?,monthly_quota=?,active=? WHERE id=?`)
    .run(strVal(req.body.name,'name',{max:120,def:row.name}), intVal(req.body.rate_limit_per_min,'rate_limit_per_min',{min:1,def:row.rate_limit_per_min}),
      intVal(req.body.burst_limit,'burst_limit',{min:1,def:row.burst_limit}), intVal(req.body.monthly_quota,'monthly_quota',{min:1,def:row.monthly_quota}),
      boolVal(req.body.active,row.active), id);
  res.json({ data: db.prepare('SELECT * FROM api_rate_plans WHERE id=?').get(id) });
}));
opsRouter.delete('/rate-plans/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id,'id',{min:1,required:true});
  db.prepare('DELETE FROM api_rate_plans WHERE id=? AND tenant_id=?').run(id, req.tenantId);
  res.json({ ok: true });
}));

opsRouter.get('/api-keys', requireRoles('admin','super_admin','support','billing'), asyncHandler((req, res) => {
  const monthStart = startOfUtcMonth();
  const dayStart = startOfUtcDay();
  res.json({ data: db.prepare(`SELECT k.id,k.tenant_id,k.rate_plan_id,k.name,k.key_prefix,k.active,k.last_used_at,k.created_at,
      p.name as plan_name, p.rate_limit_per_min, p.monthly_quota,
      (SELECT COUNT(*) FROM api_request_log l WHERE l.api_key_id=k.id AND l.created_at>=?) AS requests_this_month,
      (SELECT COUNT(*) FROM api_request_log l WHERE l.api_key_id=k.id AND l.created_at>=?) AS requests_today
    FROM api_keys k LEFT JOIN api_rate_plans p ON p.id=k.rate_plan_id WHERE k.tenant_id=? ORDER BY k.id DESC`)
    .all(monthStart, dayStart, req.tenantId) });
}));
opsRouter.post('/api-keys', adminOnly, asyncHandler((req, res) => {
  requireFields(req.body, ['name']);
  let planId = null;
  if (req.body.rate_plan_id) {
    planId = intVal(req.body.rate_plan_id, 'rate_plan_id', { min: 1 });
    const plan = db.prepare('SELECT id FROM api_rate_plans WHERE id = ? AND tenant_id = ?').get(planId, req.tenantId);
    if (!plan) fail(404, 'Rate plan not found');
  }
  const raw = 'isk_' + crypto.randomBytes(24).toString('hex');
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const r = db.prepare(`INSERT INTO api_keys (tenant_id,rate_plan_id,name,key_hash,key_prefix,active,created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(req.tenantId, planId,
      strVal(req.body.name,'name',{max:120,required:true}), hash, raw.slice(0,10), 1, now());
  audit(req.user.id,'api_key.create','api_key',Number(r.lastInsertRowid),{name:req.body.name, rate_plan_id: planId}, req.ip, req.tenantId);
  res.status(201).json({ data: { id: Number(r.lastInsertRowid), key: raw, key_prefix: raw.slice(0,10) }, warning: 'Store this key now; it will not be shown again.' });
}));
opsRouter.delete('/api-keys/:id', adminOnly, asyncHandler((req, res) => {
  const id = intVal(req.params.id,'id',{min:1,required:true});
  const key = db.prepare('SELECT id, name, key_prefix FROM api_keys WHERE id = ? AND tenant_id = ?').get(id, req.tenantId);
  if (!key) fail(404, 'API key not found');
  db.prepare('DELETE FROM api_keys WHERE id=? AND tenant_id=?').run(id, req.tenantId);
  audit(req.user.id,'api_key.delete','api_key',id,{name:key.name, key_prefix:key.key_prefix}, req.ip, req.tenantId);
  res.json({ ok: true });
}));

const analyticsRoles = requireRoles('admin','super_admin','support','billing');

function apiKeysUsageRows(tenantId, monthStart) {
  return db.prepare(`SELECT k.id, k.name, k.key_prefix, k.active, k.last_used_at,
      p.name AS plan_name, p.rate_limit_per_min, p.monthly_quota,
      (SELECT COUNT(*) FROM api_request_log l WHERE l.api_key_id = k.id AND l.created_at >= ?) AS month_requests,
      (SELECT COUNT(*) FROM api_request_log l WHERE l.api_key_id = k.id AND l.created_at >= ?) AS today_requests
    FROM api_keys k LEFT JOIN api_rate_plans p ON p.id = k.rate_plan_id
    WHERE k.tenant_id = ? ORDER BY month_requests DESC, k.id DESC`)
    .all(monthStart, startOfUtcDay(), tenantId);
}

opsRouter.get('/api-analytics', analyticsRoles, asyncHandler((req, res) => {
  const days = Math.min(90, Math.max(1, intVal(req.query.days, 'days', { min: 1, max: 90, def: 14 })));
  const monthStart = startOfUtcMonth();
  const dayStart = startOfUtcDay();
  const fromDate = new Date();
  fromDate.setUTCHours(0, 0, 0, 0);
  fromDate.setUTCDate(fromDate.getUTCDate() - (days - 1));
  const from = fromDate.toISOString();
  const summary = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today_requests,
      COUNT(*) AS period_requests,
      COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS month_requests,
      COALESCE(SUM(CASE WHEN created_at >= ? AND status_code >= 400 THEN 1 ELSE 0 END), 0) AS month_client_errors,
      COALESCE(SUM(CASE WHEN created_at >= ? AND status_code >= 500 THEN 1 ELSE 0 END), 0) AS month_server_errors,
      COALESCE(SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END), 0) AS period_errors,
      CAST(COALESCE(AVG(latency_ms), 0) AS INTEGER) AS avg_latency_ms
    FROM api_request_log WHERE tenant_id = ? AND created_at >= ?`)
    .get(dayStart, monthStart, monthStart, monthStart, req.tenantId, from);
  const daily = db.prepare(`SELECT substr(created_at, 1, 10) AS day,
      COUNT(*) AS requests,
      SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
      CAST(AVG(latency_ms) AS INTEGER) AS avg_latency_ms
    FROM api_request_log WHERE tenant_id = ? AND created_at >= ?
    GROUP BY substr(created_at, 1, 10) ORDER BY day DESC`).all(req.tenantId, from);
  const topPaths = db.prepare(`SELECT method, path, COUNT(*) AS requests,
      SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
      CAST(AVG(latency_ms) AS INTEGER) AS avg_latency_ms
    FROM api_request_log WHERE tenant_id = ? AND created_at >= ?
    GROUP BY method, path ORDER BY requests DESC LIMIT 10`).all(req.tenantId, from);
  res.json({
    generated_at: now(),
    period_days: days,
    summary,
    daily,
    top_paths: topPaths,
    keys: apiKeysUsageRows(req.tenantId, monthStart),
  });
}));

opsRouter.get('/api-keys/:id/usage', analyticsRoles, asyncHandler((req, res) => {
  const id = intVal(req.params.id, 'id', { min: 1, required: true });
  const days = Math.min(90, Math.max(1, intVal(req.query.days, 'days', { min: 1, max: 90, def: 30 })));
  const key = db.prepare(`SELECT k.id, k.name, k.key_prefix, k.active, k.last_used_at, k.created_at,
      k.rate_plan_id, p.name AS plan_name, p.rate_limit_per_min, p.burst_limit, p.monthly_quota, p.active AS plan_active
    FROM api_keys k LEFT JOIN api_rate_plans p ON p.id = k.rate_plan_id
    WHERE k.id = ? AND k.tenant_id = ?`).get(id, req.tenantId);
  if (!key) fail(404, 'API key not found');
  const monthStart = startOfUtcMonth();
  const fromDate = new Date();
  fromDate.setUTCHours(0, 0, 0, 0);
  fromDate.setUTCDate(fromDate.getUTCDate() - (days - 1));
  const from = fromDate.toISOString();
  const summary = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS today_requests,
      COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS month_requests,
      COALESCE(SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END), 0) AS period_errors,
      CAST(COALESCE(AVG(latency_ms), 0) AS INTEGER) AS avg_latency_ms
    FROM api_request_log WHERE api_key_id = ? AND created_at >= ?`)
    .get(startOfUtcDay(), monthStart, id, from);
  const daily = db.prepare(`SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS requests,
      SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END) AS errors,
      CAST(AVG(latency_ms) AS INTEGER) AS avg_latency_ms
    FROM api_request_log WHERE api_key_id = ? AND created_at >= ?
    GROUP BY substr(created_at, 1, 10) ORDER BY day DESC`).all(id, from);
  const recent = db.prepare(`SELECT method, path, status_code, latency_ms, ip_address, created_at
    FROM api_request_log WHERE api_key_id = ? ORDER BY id DESC LIMIT 50`).all(id);
  res.json({
    generated_at: now(),
    key,
    period_days: days,
    summary: { ...summary, monthly_quota: key.monthly_quota || null },
    daily,
    recent,
  });
}));

// --- DNS records ---
opsRouter.get('/dns', requireRoles('admin','super_admin','technician','support'), asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM dns_records WHERE tenant_id=? ORDER BY zone,name').all(req.tenantId) });
}));
opsRouter.post('/dns', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  requireFields(req.body, ['zone','name','value']);
  const r = db.prepare(`INSERT INTO dns_records (tenant_id,zone,name,type,value,ttl,created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(req.tenantId, strVal(req.body.zone,'zone',{max:120,required:true}), strVal(req.body.name,'name',{max:120,required:true}),
      enumVal(req.body.type,['A','AAAA','CNAME','MX','TXT','PTR','NS'],'type','A'),
      strVal(req.body.value,'value',{max:255,required:true}), intVal(req.body.ttl,'ttl',{min:30,def:3600}), now());
  res.status(201).json({ data: db.prepare('SELECT * FROM dns_records WHERE id=?').get(Number(r.lastInsertRowid)) });
}));
opsRouter.put('/dns/:id', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true});
  const row=db.prepare('SELECT * FROM dns_records WHERE id=? AND tenant_id=?').get(id,req.tenantId); if(!row) fail(404,'DNS record not found');
  db.prepare('UPDATE dns_records SET zone=?,name=?,type=?,value=?,ttl=? WHERE id=?').run(
    strVal(req.body.zone,'zone',{max:120,def:row.zone}), strVal(req.body.name,'name',{max:120,def:row.name}),
    enumVal(req.body.type,['A','AAAA','CNAME','MX','TXT','PTR','NS'],'type',row.type),
    strVal(req.body.value,'value',{max:255,def:row.value}), intVal(req.body.ttl,'ttl',{min:30,def:row.ttl}), id);
  res.json({ data: db.prepare('SELECT * FROM dns_records WHERE id=?').get(id) });
}));
opsRouter.delete('/dns/:id', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true});
  db.prepare('DELETE FROM dns_records WHERE id=? AND tenant_id=?').run(id,req.tenantId); res.json({ok:true});
}));

// --- DHCP leases ---
opsRouter.get('/dhcp', requireRoles('admin','super_admin','technician','support'), asyncHandler((req, res) => {
  res.json({ data: db.prepare(`SELECT l.*, p.name as pool_name FROM dhcp_leases l LEFT JOIN ip_pools p ON p.id=l.pool_id WHERE l.tenant_id=? ORDER BY l.id DESC LIMIT 500`).all(req.tenantId) });
}));
opsRouter.post('/dhcp', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  requireFields(req.body,['ip_address']);
  const r=db.prepare(`INSERT INTO dhcp_leases (tenant_id,pool_id,mac_address,ip_address,hostname,status,lease_start,lease_end,created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(req.tenantId, tenantRef('ip_pools', req.body.pool_id, req.tenantId, 'IP pool'),
      strVal(req.body.mac_address,'mac_address',{max:40,def:''}), strVal(req.body.ip_address,'ip_address',{max:64,required:true}),
      strVal(req.body.hostname,'hostname',{max:120,def:''}), enumVal(req.body.status,['active','expired','reserved'],'status','active'),
      strVal(req.body.lease_start,'lease_start',{max:40})||now(), strVal(req.body.lease_end,'lease_end',{max:40})||null, now());
  res.status(201).json({ data: db.prepare('SELECT * FROM dhcp_leases WHERE id=?').get(Number(r.lastInsertRowid)) });
}));
opsRouter.delete('/dhcp/:id', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true});
  db.prepare('DELETE FROM dhcp_leases WHERE id=? AND tenant_id=?').run(id,req.tenantId); res.json({ok:true});
}));

// --- Bandwidth shaping rules ---
opsRouter.get('/shaping', requireRoles('admin','super_admin','technician','support'), asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM shaping_rules WHERE tenant_id=? ORDER BY priority,id DESC').all(req.tenantId) });
}));
opsRouter.post('/shaping', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  requireFields(req.body,['name']);
  const r=db.prepare(`INSERT INTO shaping_rules (tenant_id,name,target_type,target_id,download_kbps,upload_kbps,burst_kbps,priority,active,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(req.tenantId, strVal(req.body.name,'name',{max:120,required:true}),
    enumVal(req.body.target_type,['plan','subscriber','zone','global'],'target_type','plan'),
    shapingTarget(req.body.target_type, req.body.target_id, req.tenantId),
    intVal(req.body.download_kbps,'download_kbps',{min:0,def:0}), intVal(req.body.upload_kbps,'upload_kbps',{min:0,def:0}),
    intVal(req.body.burst_kbps,'burst_kbps',{min:0,def:0}), intVal(req.body.priority,'priority',{min:1,max:10,def:5}),
    boolVal(req.body.active,1), now());
  res.status(201).json({ data: db.prepare('SELECT * FROM shaping_rules WHERE id=?').get(Number(r.lastInsertRowid)) });
}));
opsRouter.put('/shaping/:id', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true}); const row=db.prepare('SELECT * FROM shaping_rules WHERE id=? AND tenant_id=?').get(id,req.tenantId); if(!row) fail(404,'Rule not found');
  db.prepare(`UPDATE shaping_rules SET name=?,target_type=?,target_id=?,download_kbps=?,upload_kbps=?,burst_kbps=?,priority=?,active=? WHERE id=?`)
    .run(strVal(req.body.name,'name',{max:120,def:row.name}), enumVal(req.body.target_type,['plan','subscriber','zone','global'],'target_type',row.target_type),
      req.body.target_id === null ? null : (req.body.target_id !== undefined ? shapingTarget(enumVal(req.body.target_type,['plan','subscriber','zone','global'],'target_type',row.target_type), req.body.target_id, req.tenantId) : row.target_id),
      intVal(req.body.download_kbps,'download_kbps',{min:0,def:row.download_kbps}), intVal(req.body.upload_kbps,'upload_kbps',{min:0,def:row.upload_kbps}),
      intVal(req.body.burst_kbps,'burst_kbps',{min:0,def:row.burst_kbps}), intVal(req.body.priority,'priority',{min:1,max:10,def:row.priority}),
      boolVal(req.body.active,row.active), id);
  res.json({ data: db.prepare('SELECT * FROM shaping_rules WHERE id=?').get(id) });
}));
opsRouter.delete('/shaping/:id', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true}); db.prepare('DELETE FROM shaping_rules WHERE id=? AND tenant_id=?').run(id,req.tenantId); res.json({ok:true});
}));

// --- TR-069 devices ---
opsRouter.get('/tr069', requireRoles('admin','super_admin','technician','support'), asyncHandler((req, res) => {
  res.json({ data: db.prepare(`SELECT d.*, s.account_no, s.full_name FROM tr069_devices d LEFT JOIN subscribers s ON s.id=d.subscriber_id WHERE d.tenant_id=? ORDER BY d.id DESC`).all(req.tenantId) });
}));
opsRouter.post('/tr069', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  requireFields(req.body,['serial_number']);
  const r=db.prepare(`INSERT INTO tr069_devices (tenant_id,subscriber_id,serial_number,oui,product_class,manufacturer,connection_request_url,status,config_profile,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(req.tenantId, tenantRef('subscribers', req.body.subscriber_id, req.tenantId, 'Subscriber'),
    strVal(req.body.serial_number,'serial_number',{max:120,required:true}), strVal(req.body.oui,'oui',{max:20,def:''}),
    strVal(req.body.product_class,'product_class',{max:80,def:''}), strVal(req.body.manufacturer,'manufacturer',{max:80,def:''}),
    strVal(req.body.connection_request_url,'connection_request_url',{max:255,def:''}), 'pending',
    JSON.stringify(req.body.config_profile || {}), now());
  res.status(201).json({ data: db.prepare('SELECT * FROM tr069_devices WHERE id=?').get(Number(r.lastInsertRowid)) });
}));
opsRouter.post('/tr069/:id/provision', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true}); const row=db.prepare('SELECT * FROM tr069_devices WHERE id=? AND tenant_id=?').get(id,req.tenantId); if(!row) fail(404,'Device not found');
  // Real provisioning record: mark provisioned and store config profile snapshot; actual ACS push happens via external ACS when configured.
  const profile = { ...(JSON.parse(row.config_profile||'{}')||{}), ...(req.body?.config_profile||{}), provisioned_at: now() };
  db.prepare("UPDATE tr069_devices SET status='provisioned', config_profile=?, last_inform_at=? WHERE id=?").run(JSON.stringify(profile), now(), id);
  audit(req.user.id,'tr069.provision','tr069_device',id,{serial:row.serial_number}, req.ip);
  res.json({ data: db.prepare('SELECT * FROM tr069_devices WHERE id=?').get(id), message: 'Provisioning profile saved. Connect ACS to push config to device.' });
}));
opsRouter.delete('/tr069/:id', requireRoles('admin','super_admin','technician'), asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true}); db.prepare('DELETE FROM tr069_devices WHERE id=? AND tenant_id=?').run(id,req.tenantId); res.json({ok:true});
}));

// --- Email-to-ticket rules + ingest ---
opsRouter.get('/email-ticket-rules', requireRoles('admin','super_admin','support'), asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM email_ticket_rules WHERE tenant_id=? ORDER BY id DESC').all(req.tenantId) });
}));
opsRouter.post('/email-ticket-rules', adminOnly, asyncHandler((req, res) => {
  requireFields(req.body,['mailbox']);
  const r=db.prepare(`INSERT INTO email_ticket_rules (tenant_id,mailbox,match_subject,default_category,default_priority,active,created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(req.tenantId, strVal(req.body.mailbox,'mailbox',{max:120,required:true}), strVal(req.body.match_subject,'match_subject',{max:200,def:''}),
      enumVal(req.body.default_category,['support','billing','network','sales','other'],'default_category','support'),
      enumVal(req.body.default_priority,['low','medium','high','urgent'],'default_priority','medium'), boolVal(req.body.active,1), now());
  res.status(201).json({ data: db.prepare('SELECT * FROM email_ticket_rules WHERE id=?').get(Number(r.lastInsertRowid)) });
}));
opsRouter.post('/email-ticket-rules/ingest', adminOnly, asyncHandler((req, res) => {
  // Real ingestion endpoint: accepts parsed email payload (from webhook/mail bridge) and creates ticket.
  requireFields(req.body,['from','subject','body']);
  const from = strVal(req.body.from,'from',{max:200,required:true});
  const subject = strVal(req.body.subject,'subject',{max:200,required:true});
  const body = strVal(req.body.body,'body',{max:5000,required:true});
  const rules = db.prepare('SELECT * FROM email_ticket_rules WHERE tenant_id=? AND active=1').all(req.tenantId);
  const rule = rules.find((r) => !r.match_subject || subject.toLowerCase().includes(String(r.match_subject).toLowerCase())) || null;
  const number = nextNumber('tickets', 'number', 'TKT');
  const r = db.prepare(`INSERT INTO tickets (tenant_id,number,subscriber_id,title,description,category,priority,status,created_at,updated_at)
    VALUES (?,?,NULL,?,?,?,?, 'open',?,?)`).run(req.tenantId, number, subject.slice(0,180), `From: ${from}\n\n${body}`,
    rule?.default_category || 'support', rule?.default_priority || 'medium', now(), now());
  audit(req.user.id,'ticket.email_ingest','ticket',Number(r.lastInsertRowid),{from,subject}, req.ip);
  res.status(201).json({ ok:true, ticket_id: Number(r.lastInsertRowid), number, rule_id: rule?.id || null });
}));
opsRouter.delete('/email-ticket-rules/:id', adminOnly, asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true}); db.prepare('DELETE FROM email_ticket_rules WHERE id=? AND tenant_id=?').run(id,req.tenantId); res.json({ok:true});
}));

// --- WhatsApp chatbot intents + webhook reply ---
opsRouter.get('/chatbot/intents', requireRoles('admin','super_admin','support','billing'), asyncHandler((req, res) => {
  res.json({ data: db.prepare('SELECT * FROM chatbot_intents WHERE tenant_id=? ORDER BY id DESC').all(req.tenantId) });
}));
opsRouter.post('/chatbot/intents', adminOnly, asyncHandler((req, res) => {
  requireFields(req.body,['intent','pattern','response']);
  const r=db.prepare(`INSERT INTO chatbot_intents (tenant_id,intent,pattern,response,active,created_at) VALUES (?,?,?,?,?,?)`)
    .run(req.tenantId, strVal(req.body.intent,'intent',{max:80,required:true}), strVal(req.body.pattern,'pattern',{max:300,required:true}),
      strVal(req.body.response,'response',{max:1000,required:true}), boolVal(req.body.active,1), now());
  res.status(201).json({ data: db.prepare('SELECT * FROM chatbot_intents WHERE id=?').get(Number(r.lastInsertRowid)) });
}));
opsRouter.delete('/chatbot/intents/:id', adminOnly, asyncHandler((req, res) => {
  const id=intVal(req.params.id,'id',{min:1,required:true}); db.prepare('DELETE FROM chatbot_intents WHERE id=? AND tenant_id=?').run(id,req.tenantId); res.json({ok:true});
}));
opsRouter.post('/chatbot/reply', asyncHandler((req, res) => {
  // Real rule-based reply engine; can be called by WhatsApp webhook bridge.
  const message = strVal(req.body.message,'message',{max:1000,required:true}).toLowerCase();
  const intents = db.prepare('SELECT * FROM chatbot_intents WHERE tenant_id=? AND active=1 ORDER BY id').all(req.tenantId);
  let matched = null;
  for (const it of intents) {
    const parts = String(it.pattern).toLowerCase().split('|').map((s)=>s.trim()).filter(Boolean);
    if (parts.some((p)=> message.includes(p))) { matched = it; break; }
  }
  const reply = matched?.response || 'Shukriya. Hamara support agent jald aap se rabta karega. Apna account number bhej dein.';
  audit(req.user?.id || null,'chatbot.reply','chatbot_intent',matched?.id || null,{matched: matched?.intent || null}, req.ip);
  res.json({ reply, intent: matched?.intent || 'fallback' });
}));
