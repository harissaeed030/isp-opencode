import { db, now, getSettings } from '../db.js';
import { dispatchEvent } from './communications.js';

export const NOTIFICATION_TEMPLATES = [
  'invoice_due', 'overdue_reminder', 'suspension_notice', 'payment_received',
  'maintenance', 'general', 'announcement', 'welcome', 'quota_warning', 'quota_exceeded',
];

export function createNotification({ subscriberId, invoiceId = null, template = 'general', subject, body = '', channel = 'in_app', status = 'sent', tenantId = null }) {
  if (!subscriberId) return null;
  const ts = now();
  const tenant = Number(tenantId) || Number(db.prepare('SELECT tenant_id FROM subscribers WHERE id = ?').get(subscriberId)?.tenant_id) || 1;
  const result = db.prepare(`INSERT INTO notifications
    (tenant_id, subscriber_id, invoice_id, channel, template, subject, body, status, created_at, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(tenant, subscriberId, invoiceId ?? null, channel, template, String(subject || ''), String(body || ''), status, ts, status === 'sent' ? ts : null);
  return db.prepare('SELECT * FROM notifications WHERE id = ?').get(Number(result.lastInsertRowid));
}

export function formatMoney(cents) {
  const s = getSettings();
  return `${s.currency_symbol || '$'}${(Number(cents || 0) / 100).toFixed(2)}`;
}

export function sendPaymentReceipt(payment) {
  const sub = db.prepare('SELECT id, full_name FROM subscribers WHERE id = ?').get(payment.subscriber_id);
  if (!sub) return;
  createNotification({
    subscriberId: sub.id,
    invoiceId: payment.invoice_id,
    template: 'payment_received',
    subject: `Payment received — ${payment.reference}`,
    body: `Thank you, ${sub.full_name}. We received ${formatMoney(payment.amount_cents)} via ${payment.method.replace(/_/g, ' ')}. Reference: ${payment.reference}.`,
  });
  const subFull = db.prepare('SELECT phone, email, tenant_id FROM subscribers WHERE id = ?').get(sub.id);
  void dispatchEvent('payment_received', {
    tenantId: subFull?.tenant_id || 1, subscriberId: sub.id, phone: subFull?.phone, email: subFull?.email,
    name: sub.full_name, invoice: payment.invoice_id || '', amount: formatMoney(payment.amount_cents),
    reference: payment.reference,
  });
}
