import { db, getSettings, audit } from '../db.js';
import { decorateInvoice } from './billing.js';
import { createNotification, formatMoney } from './notifications.js';
import { dispatchEvent } from './communications.js';

/**
 * Automated collections workflow:
 *  - overdue_reminder after `dunning_reminder_days`
 *  - auto-suspend + suspension_notice after `dunning_suspend_days`
 *  - optionally disconnect active RADIUS sessions for suspended accounts
 */
export function runDunning({ userId = null, dryRun = false, disconnect = null, tenantId = null } = {}) {
  const settings = getSettings();
  const reminderDays = Math.max(0, Number(settings.dunning_reminder_days) || 7);
  const suspendDays = Math.max(reminderDays + 1, Number(settings.dunning_suspend_days) || 45);
  const org = settings.org_name || 'ISP Suite';
  const result = { scanned: 0, reminders: 0, suspensions: 0, disconnected: 0, suspendDays, reminderDays, dryRun };

  const invoices = tenantId
    ? db.prepare("SELECT * FROM invoices WHERE status IN ('unpaid', 'partial') AND tenant_id = ?").all(tenantId)
    : db.prepare("SELECT * FROM invoices WHERE status IN ('unpaid', 'partial')").all();
  for (const inv of invoices) {
    const info = decorateInvoice(inv);
    if (!info.is_overdue) continue;
    const sub = db.prepare('SELECT * FROM subscribers WHERE id = ?').get(inv.subscriber_id);
    if (!sub) continue;
    result.scanned++;
    const balance = formatMoney(inv.total_cents - inv.paid_cents);
    const previousNotice = db.prepare(
      "SELECT id FROM notifications WHERE invoice_id = ? AND template IN ('overdue_reminder', 'suspension_notice') LIMIT 1"
    ).get(inv.id);

    if (info.days_overdue >= suspendDays && sub.status === 'active') {
      result.suspensions++;
      if (dryRun) continue;
      db.prepare("UPDATE subscribers SET status = 'suspended', updated_at = ? WHERE id = ?").run(new Date().toISOString(), sub.id);
      createNotification({
        subscriberId: sub.id,
        invoiceId: inv.id,
        template: 'suspension_notice',
        subject: `Service suspended — ${inv.number}`,
        body: `Hello ${sub.full_name}, invoice ${inv.number} (${balance}) is ${info.days_overdue} days overdue. Service has been suspended until the balance is settled. — ${org}`,
      });
      void dispatchEvent('disconnection', {
        tenantId: sub.tenant_id || 1, subscriberId: sub.id, phone: sub.phone, email: sub.email,
        name: sub.full_name, invoice: inv.number, amount: balance, reason: `invoice ${inv.number} overdue`,
      });
      audit(userId, 'dunning.suspend', 'subscriber', sub.id, { invoice_id: inv.id, days_overdue: info.days_overdue });
      if (typeof disconnect === 'function') {
        const sessions = db.prepare("SELECT id FROM radius_sessions WHERE subscriber_id = ? AND status = 'active'").all(sub.id);
        for (const s of sessions) {
          if (disconnect(s.id)) result.disconnected++;
        }
      }
    } else if (info.days_overdue >= reminderDays && !previousNotice) {
      result.reminders++;
      if (dryRun) continue;
      createNotification({
        subscriberId: sub.id,
        invoiceId: inv.id,
        template: 'overdue_reminder',
        subject: `Overdue invoice ${inv.number}`,
        body: `Hello ${sub.full_name}, invoice ${inv.number} for ${balance} was due on ${inv.due_date} and is now ${info.days_overdue} days overdue. Please settle your account with ${org}.`,
      });
      void dispatchEvent('payment_reminder', {
        tenantId: sub.tenant_id || 1, subscriberId: sub.id, phone: sub.phone, email: sub.email,
        name: sub.full_name, invoice: inv.number, amount: balance, due_date: inv.due_date,
      });
      audit(userId, 'dunning.remind', 'invoice', inv.id, { subscriber_id: sub.id, days_overdue: info.days_overdue });
    }
  }
  return result;
}
