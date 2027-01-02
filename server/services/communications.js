import net from 'node:net';
import tls from 'node:tls';
import { db, now, audit, getSettings } from '../db.js';
import { createNotification } from './notifications.js';

const env = (k, d = '') => process.env[k] !== undefined ? process.env[k] : d;

function render(tpl, data) {
  return String(tpl || '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => {
    const v = data?.[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

export async function sendWhatsApp({ to, body }) {
  const token = env('WHATSAPP_ACCESS_TOKEN');
  const phoneId = env('WHATSAPP_PHONE_NUMBER_ID');
  if (!token || !phoneId) throw new Error('WhatsApp Business credentials are not configured');
  const url = `${env('WHATSAPP_API_URL', 'https://graph.facebook.com/v20.0').replace(/\/$/, '')}/${phoneId}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: String(to).replace(/\D/g, ''),
      type: 'text', text: { body: String(body).slice(0, 4096) } }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `WhatsApp API error ${res.status}`);
  return String(data.messages?.[0]?.id || '');
}

export async function sendSms({ to, body, subscriberId = null }) {
  const url = env('SMS_GATEWAY_URL');
  if (!url) throw new Error('SMS_GATEWAY_URL is not configured');
  const apiKey = env('SMS_GATEWAY_API_KEY');
  const sender = env('SMS_GATEWAY_SENDER', getSettings().org_name.slice(0, 11));
  const params = {
    to: String(to).replace(/\D/g, ''), message: body, api_key: apiKey, sender,
    ...(subscriberId ? { subscriber_id: subscriberId } : {}),
  };
  const method = String(env('SMS_GATEWAY_METHOD', 'POST')).toUpperCase();
  const headers = { 'Content-Type': 'application/json' };
  if (env('SMS_GATEWAY_AUTH_HEADER')) headers.Authorization = env('SMS_GATEWAY_AUTH_HEADER');
  let res;
  if (method === 'GET') {
    const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v ?? '')]));
    res = await fetch(`${url}${url.includes('?') ? '&' : '?'}${q}`);
  } else {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(params) });
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`SMS gateway error ${res.status}: ${text.slice(0, 200)}`);
  return text.slice(0, 120);
}

function smtpCommand(socket, cmd, expectCode) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => { cleanup(); reject(new Error('SMTP timeout')); }, 10000);
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      const last = lines[lines.length - 2] || lines[lines.length - 1];
      if (last && new RegExp(`^${expectCode}\\s`).test(last)) {
        cleanup();
        resolve(buffer);
      }
    };
    const onError = (err) => { cleanup(); reject(err); };
    const cleanup = () => { clearTimeout(timer); socket.off('data', onData); socket.off('error', onError); };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.write(`${cmd}\r\n`);
  });
}


function assertSafeEmail(value, label = 'email') {
  const addr = String(value || '').trim();
  if (addr.length > 254 || /[\r\n<>\s]/.test(addr) ||
      !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(addr)) {
    throw new Error(`Invalid ${label} address`);
  }
  return addr;
}

/** Native SMTP sender (implicit TLS on 465 or STARTTLS on 587/25), no external deps. */
export async function sendEmail({ to, subject, body }) {
  const host = env('EMAIL_SMTP_HOST');
  const port = Number(env('EMAIL_SMTP_PORT', '587'));
  const user = env('EMAIL_SMTP_USER');
  const pass = env('EMAIL_SMTP_PASS');
  const from = env('EMAIL_FROM', user || getSettings().org_email);
  if (!host || !from) throw new Error('EMAIL_SMTP_HOST / EMAIL_FROM are not configured');
  const safeFrom = assertSafeEmail(from, 'sender');
  const safeTo = assertSafeEmail(to, 'recipient');
  const secure = port === 465;
  let sock = secure
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SMTP connect timeout')), 10000);
    sock.once(secure ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(); });
    sock.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
  try {
    await smtpCommand(sock, 'EHLO isp-suite.local', '250');
    if (!secure && env('EMAIL_SMTP_STARTTLS', 'true') === 'true') {
      await smtpCommand(sock, 'STARTTLS', '220');
      sock = tls.connect({ socket: sock, servername: host });
      await new Promise((resolve, reject) => {
        sock.once('secureConnect', resolve);
        sock.once('error', reject);
      });
      await smtpCommand(sock, 'EHLO isp-suite.local', '250');
    }
    if (user && pass) {
      await smtpCommand(sock, 'AUTH PLAIN', '334');
      await smtpCommand(sock, Buffer.from(`\0${user}\0${pass}`).toString('base64'), '235');
    }
    await smtpCommand(sock, `MAIL FROM:<${safeFrom}>`, '250');
    await smtpCommand(sock, `RCPT TO:<${safeTo}>`, '250');
    await smtpCommand(sock, 'DATA', '354');
    const safeBody = String(body ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
      .split('\n').map((line) => (line.startsWith('.') ? `.${line}` : line)).join('\r\n');
    const msg = [
      `From: ${safeFrom}`, `To: ${safeTo}`, `Subject: ${String(subject || '').replace(/[\r\n]/g, '')}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', '', safeBody, '.',
    ].join('\r\n');
    await smtpCommand(sock, msg, '250');
    await smtpCommand(sock, 'QUIT', '221');
    return `smtp:${Date.now()}`;
  } finally { sock.destroy(); }
}

export function getTemplate(key) {
  return db.prepare('SELECT * FROM communication_templates WHERE key = ?').get(key);
}

export function upsertTemplate(key, { channel, subject, body, enabled }) {
  const nowTs = now();
  db.prepare(`INSERT INTO communication_templates (key, channel, subject, body, enabled, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET channel=excluded.channel, subject=excluded.subject,
      body=excluded.body, enabled=excluded.enabled, updated_at=excluded.updated_at`)
    .run(key, channel, subject, body, enabled === undefined ? 1 : enabled ? 1 : 0, nowTs);
  return getTemplate(key);
}

export function channelEnabled(channel) {
  const s = getSettings();
  if (channel === 'whatsapp') return s.comms_whatsapp_enabled === 'true' && Boolean(env('WHATSAPP_ACCESS_TOKEN') && env('WHATSAPP_PHONE_NUMBER_ID'));
  if (channel === 'sms') return s.comms_sms_enabled === 'true' && Boolean(env('SMS_GATEWAY_URL'));
  if (channel === 'email') return s.comms_email_enabled === 'true' && Boolean(env('EMAIL_SMTP_HOST'));
  return true;
}

export async function sendTemplate({ channel = 'in_app', template = 'general', tenantId = 1,
  subscriberId = null, destination = '', subject = '', body = '', data = {}, userId = null }) {
  const tpl = getTemplate(template);
  const renderedSubject = subject || render(tpl?.subject || '', data) || template.replace(/_/g, ' ');
  const renderedBody = body || render(tpl?.body || '', data) || '';
  const dest = destination || (data.phone || data.email || '');
  const r = db.prepare(`INSERT INTO message_logs
    (tenant_id, subscriber_id, channel, template, destination, subject, body, status, attempts, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?)`)
    .run(tenantId, subscriberId, channel, template, dest, renderedSubject, renderedBody, now());
  const logId = Number(r.lastInsertRowid);
  try {
    if (!channelEnabled(channel)) {
      if (channel === 'in_app' && subscriberId) {
        createNotification({ subscriberId, template, subject: renderedSubject, body: renderedBody });
        db.prepare("UPDATE message_logs SET status='sent', sent_at=?, attempts=1 WHERE id=?").run(now(), logId);
        return db.prepare('SELECT * FROM message_logs WHERE id = ?').get(logId);
      }
      db.prepare("UPDATE message_logs SET status='skipped', error='Channel disabled or credentials missing' WHERE id=?").run(logId);
      return db.prepare('SELECT * FROM message_logs WHERE id = ?').get(logId);
    }
    let providerId = '';
    if (channel === 'whatsapp') providerId = await sendWhatsApp({ to: dest, body: renderedBody });
    else if (channel === 'sms') providerId = await sendSms({ to: dest, body: renderedBody, subscriberId });
    else if (channel === 'email') providerId = await sendEmail({ to: dest, subject: renderedSubject, body: renderedBody });
    else if (channel === 'in_app' && subscriberId) {
      createNotification({ subscriberId, template, subject: renderedSubject, body: renderedBody });
      providerId = 'in_app';
    }
    db.prepare("UPDATE message_logs SET status='sent', provider_message_id=?, attempts=attempts+1, sent_at=? WHERE id=?")
      .run(providerId, now(), logId);
  } catch (err) {
    db.prepare("UPDATE message_logs SET status='failed', error=?, attempts=attempts+1 WHERE id=?")
      .run(err.message.slice(0, 500), logId);
    audit(userId, 'comms.failed', 'message_log', logId, { channel, template, error: err.message });
  }
  return db.prepare('SELECT * FROM message_logs WHERE id = ?').get(logId);
}

const CHANNEL_FOR_EVENT = {
  payment_received: ['sms'], payment_reminder: ['sms', 'whatsapp'],
  service_expiry: ['whatsapp', 'sms'], disconnection: ['sms'], reconnection: ['sms'],
  complaint: ['email'], quota_warning: ['sms'], quota_exceeded: ['sms'],
  ticket_created: ['email'], ticket_updated: ['email'], password_reset: ['email'],
};

export function dispatchEvent(event, payload) {
  const channels = CHANNEL_FOR_EVENT[event] || ['sms'];
  const s = getSettings();
  const data = {
    name: payload.name || '', invoice: payload.invoice || '', amount: payload.amount || '',
    due_date: payload.due_date || '', plan: payload.plan || '', expiry_date: payload.expiry_date || '',
    reason: payload.reason || '', ticket: payload.ticket || '', status: payload.status || '',
    reference: payload.reference || '', org: s.org_name,
  };
  const jobs = channels.map((channel) => sendTemplate({
    channel, template: event, tenantId: payload.tenantId || 1,
    subscriberId: payload.subscriberId || null,
    destination: channel === 'email' ? payload.email : payload.phone,
    data,
  }));
  return Promise.allSettled(jobs);
}

export async function retryFailedMessages(limit = 20) {
  const rows = db.prepare("SELECT * FROM message_logs WHERE status IN ('failed','queued') ORDER BY id LIMIT ?").all(limit);
  let ok = 0;
  for (const row of rows) {
    const result = await sendTemplate({ channel: row.channel, template: row.template,
      tenantId: row.tenant_id, subscriberId: row.subscriber_id, destination: row.destination,
      subject: row.subject, body: row.body });
    if (result.status === 'sent') ok++;
  }
  return { attempted: rows.length, sent: ok };
}
