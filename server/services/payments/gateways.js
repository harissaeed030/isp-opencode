import crypto from 'node:crypto';
import { db, now, audit, getSettings } from '../../db.js';
import { fail } from '../../lib/http.js';
import { hmacSha256, sha256, safeEqual } from '../crypto.js';
import { recordPayment } from '../billing.js';

export const PROVIDERS = ['jazzcash', 'easypaisa', 'bank_transfer', 'manual'];

function env(name, def = '') {
  return process.env[name] !== undefined ? process.env[name] : def;
}

export function providerConfig(provider) {
  if (provider === 'jazzcash') {
    return {
      enabled: getSettings().gateway_jazzcash_enabled === 'true' && Boolean(env('JAZZCASH_INTEGRITY_SALT')),
      merchant_id: env('JAZZCASH_MERCHANT_ID'),
      password: env('JAZZCASH_PASSWORD'),
      integrity_salt: env('JAZZCASH_INTEGRITY_SALT'),
      base_url: env('JAZZCASH_BASE_URL', 'https://sandbox.jazzcash.com.pk'),
      checkout_url: env('JAZZCASH_CHECKOUT_URL', 'https://sandbox.jazzcash.com.pk/CustomerPortal/transactionmanagement/merchantform/'),
      inquiry_url: env('JAZZCASH_INQUIRY_URL', 'https://sandbox.jazzcash.com.pk/CustomerPortal/merchantoperations/TransactionInquiry/'),
      success_codes: env('JAZZCASH_SUCCESS_CODES', '000,00,0,0000').split(','),
    };
  }
  if (provider === 'easypaisa') {
    return {
      enabled: getSettings().gateway_easypaisa_enabled === 'true' && Boolean(env('EASYPAISA_INTEGRITY_SALT') || env('EASYPAISA_PUBLIC_KEY')),
      merchant_id: env('EASYPAISA_MERCHANT_ID'),
      integrity_salt: env('EASYPAISA_INTEGRITY_SALT'),
      api_key: env('EASYPAISA_API_KEY'),
      public_key: env('EASYPAISA_PUBLIC_KEY', ''),
      signature_algo: env('EASYPAISA_SIGNATURE_ALGO', 'hmac'),
      base_url: env('EASYPAISA_BASE_URL', 'https://sandbox.easypaisa.com.pk'),
      checkout_url: env('EASYPAISA_CHECKOUT_URL', 'https://sandbox.easypaisa.com.pk/ElectronicPayment/request'),
      success_codes: env('EASYPAISA_SUCCESS_CODES', '0000,00,0,SUCCESS').split(','),
    };
  }
  if (provider === 'bank_transfer') {
    return {
      enabled: getSettings().gateway_bank_transfer_enabled === 'true',
      bank_name: env('BANK_TRANSFER_BANK_NAME', ''),
      account_title: env('BANK_TRANSFER_ACCOUNT_TITLE', ''),
      account_number: env('BANK_TRANSFER_ACCOUNT_NUMBER', ''),
      iban: env('BANK_TRANSFER_IBAN', ''),
    };
  }
  return { enabled: true };
}

export function publicGatewayInfo() {
  return PROVIDERS.map((p) => {
    const c = providerConfig(p);
    return { provider: p, enabled: Boolean(c.enabled),
      ...(p === 'bank_transfer' ? { bank_name: c.bank_name, account_title: c.account_title,
        account_number: c.account_number, iban: c.iban } : { merchant_id: c.merchant_id || '' }) };
  });
}

/** Official JazzCash sorted-field HMAC-SHA256 signature (salt appended as key). */
export function jazzcashSignature(params, salt) {
  if (!salt) throw new Error('JAZZCASH_INTEGRITY_SALT is not configured');
  const sorted = Object.keys(params).filter((k) => !['pp_SecureHash', 'signature'].includes(k) && params[k] !== undefined && params[k] !== null)
    .sort().map((k) => `${k}=${params[k]}`).join('&');
  return hmacSha256(salt, `${sorted}&salt=${salt}`);
}

export function easypaisaSignature(params, cfg) {
  if (cfg.signature_algo === 'rsa') {
    if (!cfg.integrity_salt) throw new Error('EASYPAISA_INTEGRITY_SALT (private key PEM) is required for RSA signing');
    const sorted = Object.keys(params).filter((k) => k !== 'signature' && params[k] !== undefined && params[k] !== null)
      .sort().map((k) => `${k}=${params[k]}`).join('&');
    return crypto.sign('sha256', Buffer.from(sorted), cfg.integrity_salt).toString('base64');
  }
  if (!cfg.integrity_salt) throw new Error('EASYPAISA_INTEGRITY_SALT is not configured');
  return jazzcashSignature(params, cfg.integrity_salt);
}

export function verifyProviderSignature(provider, payload) {
  const cfg = providerConfig(provider);
  if (provider === 'jazzcash') {
    const provided = String(payload.pp_SecureHash || '');
    if (!provided || !cfg.integrity_salt) return false;
    return safeEqual(provided, jazzcashSignature(payload, cfg.integrity_salt));
  }
  if (provider === 'easypaisa') {
    const provided = String(payload.signature || payload.pp_SecureHash || '');
    if (!provided) return false;
    if (cfg.signature_algo === 'rsa' && cfg.public_key) {
      const sorted = Object.keys(payload).filter((k) => !['signature', 'pp_SecureHash'].includes(k) && payload[k] !== undefined && payload[k] !== null)
        .sort().map((k) => `${k}=${payload[k]}`).join('&');
      return crypto.verify('sha256', Buffer.from(sorted), cfg.public_key, Buffer.from(provided, 'base64'));
    }
    return Boolean(cfg.integrity_salt) && safeEqual(provided, easypaisaSignature(payload, cfg));
  }
  return false; // bank_transfer and manual require staff verification, never unsigned auto-settlement
}

function extractFields(provider, payload) {
  if (provider === 'jazzcash') {
    return {
      external_id: String(payload.pp_TxnRefNo || payload.pp_TransactionId || ''),
      amount_cents: Math.round(Number(payload.pp_Amount || 0)),
      currency: String(payload.pp_TxnCurrency || 'PKR'),
      idempotency_key: String(payload.pp_TxnRefNo || sha256(JSON.stringify(payload))),
      status: String(payload.pp_ResponseCode || payload.pp_TxnStatus || ''),
      success: (providerConfig('jazzcash').success_codes).includes(String(payload.pp_ResponseCode ?? '')),
      subscriber_id: Number(payload.pp_MPIN || payload.subscriber_id || 0) || null,
      invoice_id: Number(payload.invoice_id || 0) || null,
    };
  }
  if (provider === 'easypaisa') {
    return {
      external_id: String(payload.transactionId || payload.orderId || ''),
      amount_cents: Math.round(Number(payload.amount || payload.transactionAmount || 0)),
      currency: String(payload.currency || 'PKR'),
      idempotency_key: String(payload.orderId || payload.transactionId || sha256(JSON.stringify(payload))),
      status: String(payload.status || payload.responseCode || ''),
      success: (providerConfig('easypaisa').success_codes).includes(String(payload.status ?? payload.responseCode ?? '')),
      subscriber_id: Number(payload.subscriber_id || 0) || null,
      invoice_id: Number(payload.invoice_id || 0) || null,
    };
  }
  return {};
}

export function createCheckout(provider, { tenantId, subscriberId, invoiceId = null, amountCents, idempotencyKey = null }) {
  if (!PROVIDERS.includes(provider)) fail(400, 'Unsupported payment provider');
  const cfg = providerConfig(provider);
  if (!cfg.enabled) fail(400, `${provider} is not enabled (configure merchant environment variables)`);
  if (!Number.isInteger(amountCents) || amountCents <= 0) fail(400, 'Amount must be positive integer cents');
  const sub = db.prepare('SELECT * FROM subscribers WHERE id = ? AND tenant_id = ?').get(subscriberId, tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  const invoice = invoiceId ? db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ? AND tenant_id = ?').get(invoiceId, subscriberId, tenantId) : null;
  if (invoiceId && !invoice) fail(404, 'Invoice not found');
  if (invoice) {
    if (['paid', 'void'].includes(invoice.status)) fail(400, 'Invoice is not payable');
    const due = Number(invoice.total_cents || 0) - Number(invoice.paid_cents || 0);
    if (due <= 0) fail(400, 'Invoice has no outstanding balance');
    if (amountCents > due) fail(400, `Amount exceeds invoice balance (${(due / 100).toFixed(2)})`);
  } else {
    const bal = Math.max(0, Number(sub.balance_cents || 0));
    if (bal <= 0) fail(400, 'No outstanding balance to pay');
    if (amountCents > bal) fail(400, 'Amount exceeds outstanding balance');
  }
  const key = idempotencyKey || crypto.randomUUID();
  const existing = db.prepare('SELECT * FROM gateway_transactions WHERE provider = ? AND idempotency_key = ? AND tenant_id = ?').get(provider, key, tenantId);
  if (existing) {
    if (existing.subscriber_id !== subscriberId) fail(409, 'Idempotency key was already used for another subscriber');
    return { transaction: existing, form: buildForm(provider, existing, cfg) };
  }

  const externalId = `${provider.toUpperCase()}-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  const r = db.prepare(`INSERT INTO gateway_transactions
    (tenant_id, provider, external_id, idempotency_key, subscriber_id, invoice_id, amount_cents, currency, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
    .run(tenantId, provider, externalId, key, subscriberId, invoice?.id ?? null, amountCents,
      provider === 'bank_transfer' ? getSettings().currency : 'PKR', now(), now());
  const tx = db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(Number(r.lastInsertRowid));
  return { transaction: tx, form: buildForm(provider, tx, cfg) };
}

function buildForm(provider, tx, cfg) {
  const sub = db.prepare('SELECT account_no, full_name, phone, email FROM subscribers WHERE id = ?').get(tx.subscriber_id);
  if (provider === 'jazzcash') {
    const fields = {
      pp_MerchantID: cfg.merchant_id,
      pp_Password: cfg.password,
      pp_TxnRefNo: tx.external_id,
      pp_Amount: String(tx.amount_cents),
      pp_TxnCurrency: 'PKR',
      pp_TxnDateTime: now().replace(/[-:T]/g, '').slice(0, 14),
      pp_BillReference: tx.invoice_id ? `INV-${tx.invoice_id}` : sub.account_no,
      pp_Description: `ISP billing ${sub.account_no}`,
      pp_CustomerID: sub.account_no,
      pp_MobileNumber: sub.phone.replace(/\D/g, '').slice(-10),
      pp_Email: sub.email,
      pp_SecureHash: '',
    };
    fields.pp_SecureHash = jazzcashSignature(fields, cfg.integrity_salt);
    return { action: cfg.checkout_url, method: 'POST', fields };
  }
  if (provider === 'easypaisa') {
    const fields = {
      merchantId: cfg.merchant_id,
      orderId: tx.external_id,
      amount: String((tx.amount_cents / 100).toFixed(2)),
      currency: 'PKR',
      customerName: sub.full_name,
      customerEmail: sub.email,
      customerMobile: sub.phone.replace(/\D/g, '').slice(-10),
      description: `ISP billing ${sub.account_no}`,
      signature: '',
    };
    fields.signature = easypaisaSignature(fields, cfg);
    return { action: cfg.checkout_url.replace(' ', ''), method: 'POST', fields };
  }
  return { action: '', method: 'NONE', instructions: {
    bank_name: cfg.bank_name, account_title: cfg.account_title,
    account_number: cfg.account_number, iban: cfg.iban, reference: tx.external_id,
  } };
}

/** Idempotent, signature-verified webhook settlement with replay protection. */
export function handleWebhook(provider, payload, userId = null) {
  if (!PROVIDERS.includes(provider)) fail(400, 'Unsupported provider');
  if (provider === 'bank_transfer' || provider === 'manual') fail(403, 'Manual/bank payments require staff verification');
  if (!verifyProviderSignature(provider, payload)) {
    audit(null, 'gateway.invalid_signature', 'gateway', provider, {}, '');
    fail(401, 'Invalid gateway signature');
  }
  // Replay protection: a signed timestamp is mandatory and must be recent.
  const ts = payload.timestamp || payload.pp_TxnDateTime || payload.transactionDateTime || payload.created_at;
  const tsMs = ts ? Date.parse(String(ts)) : NaN;
  if (Number.isNaN(tsMs)) {
    audit(null, 'gateway.missing_timestamp', 'gateway', provider, {}, '');
    fail(401, 'Webhook timestamp is required');
  }
  if (Math.abs(Date.now() - tsMs) > 5 * 60 * 1000) {
    audit(null, 'gateway.replay_old', 'gateway', provider, { timestamp: ts }, '');
    fail(401, 'Webhook timestamp too old — possible replay attack');
  }
  const f = extractFields(provider, payload);
  if (!f.external_id || !f.amount_cents) fail(400, 'Missing transaction identifier or amount');
  const existing = db.prepare('SELECT * FROM gateway_transactions WHERE provider = ? AND external_id = ?')
    .get(provider, f.external_id);
  if (existing) {
    if (existing.amount_cents !== f.amount_cents || existing.currency !== f.currency) {
      fail(409, 'Gateway amount/currency mismatch against existing transaction');
    }
    if (f.invoice_id) {
      const inv = db.prepare('SELECT id FROM invoices WHERE id = ? AND subscriber_id = ? AND tenant_id = ?')
        .get(f.invoice_id, existing.subscriber_id, existing.tenant_id);
      if (!inv) fail(400, 'Invoice does not belong to the transaction subscriber');
    }
    if (existing.status === 'verified') return { duplicate: true, transaction: existing };
    if (!f.success) {
      db.prepare("UPDATE gateway_transactions SET status='failed', updated_at=? WHERE id=?").run(now(), existing.id);
      return { duplicate: false, transaction: db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(existing.id) };
    }
    return settleTransaction(existing, userId);
  }
  const billRef = String(payload.pp_BillReference || payload.orderId || '');
  let sub = billRef ? db.prepare('SELECT id, tenant_id FROM subscribers WHERE account_no = ?').get(billRef) : null;
  if (!sub && f.subscriber_id) sub = db.prepare('SELECT id, tenant_id FROM subscribers WHERE id = ?').get(f.subscriber_id);
  if (!sub) fail(400, 'Cannot resolve subscriber for gateway webhook');
  if (f.subscriber_id && Number(f.subscriber_id) !== Number(sub.id)) {
    fail(400, 'Subscriber does not match gateway reference');
  }
  const tenantId = sub.tenant_id || 1;
  let invoiceId = f.invoice_id;
  if (invoiceId) {
    const inv = db.prepare('SELECT id FROM invoices WHERE id = ? AND subscriber_id = ? AND tenant_id = ?').get(invoiceId, sub.id, tenantId);
    if (!inv) fail(400, 'Invoice does not belong to the subscriber');
  }
  const r = db.prepare(`INSERT INTO gateway_transactions
    (tenant_id, provider, external_id, idempotency_key, subscriber_id, invoice_id, amount_cents, currency,
     status, signature_valid, raw_payload, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?)`)
    .run(tenantId, provider, f.external_id, f.idempotency_key, sub.id, invoiceId || null,
      f.amount_cents, f.currency, JSON.stringify(payload), now(), now());
  const tx = db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(Number(r.lastInsertRowid));
  if (!f.success) {
    db.prepare("UPDATE gateway_transactions SET status='failed', updated_at=? WHERE id=?").run(now(), tx.id);
    return { duplicate: false, transaction: db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(tx.id) };
  }
  return settleTransaction(tx, userId);
}

export function settleTransaction(tx, userId = null) {
  if (tx.status === 'verified') return { duplicate: true, transaction: tx };
  if (!tx.subscriber_id) fail(400, 'Cannot settle payment without a linked subscriber');
  const sub = db.prepare('SELECT id, balance_cents FROM subscribers WHERE id = ? AND tenant_id = ?').get(tx.subscriber_id, tx.tenant_id || 1);
  if (!sub) fail(404, 'Subscriber not found for this transaction');
  if (tx.invoice_id) {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ? AND tenant_id = ?').get(tx.invoice_id, tx.subscriber_id, tx.tenant_id || 1);
    if (!inv) fail(404, 'Invoice not found for this transaction');
    const due = Number(inv.total_cents || 0) - Number(inv.paid_cents || 0);
    if (due <= 0 || tx.amount_cents > due) fail(400, 'Transaction amount does not match invoice balance');
  } else if (tx.amount_cents > Math.max(0, Number(sub.balance_cents || 0)) + 1) {
    fail(400, 'Transaction amount exceeds subscriber balance');
  }
  const payment = recordPayment({
    subscriberId: tx.subscriber_id,
    invoiceId: tx.invoice_id,
    amountCents: tx.amount_cents,
    method: tx.provider,
    referenceNo: tx.external_id,
    notes: `Verified ${tx.provider} gateway settlement`,
    userId,
    tenantId: tx.tenant_id || 1,
  });
  db.prepare("UPDATE gateway_transactions SET status='verified', signature_valid=1, verified_at=?, updated_at=? WHERE id=?")
    .run(now(), now(), tx.id);
  db.prepare(`INSERT INTO reconciliation_entries (tenant_id, gateway_transaction_id, payment_id, status, note, created_at)
    VALUES (?, ?, ?, 'matched', ?, ?)`)
    .run(tx.tenant_id, tx.id, payment.id, `Auto-matched ${tx.provider} callback`, now());
  audit(userId, 'gateway.settle', 'gateway_transaction', tx.id, { provider: tx.provider, external_id: tx.external_id, payment_id: payment.id });
  return { duplicate: false, transaction: db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(tx.id), payment };
}

export function reconcileBankPayment({ tenantId, subscriberId, invoiceId = null, amountCents, reference, gatewayTxId = null, userId = null }) {
  const sub = db.prepare('SELECT id, balance_cents FROM subscribers WHERE id = ? AND tenant_id = ?').get(subscriberId, tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  const amount = Math.round(Number(amountCents));
  if (!Number.isInteger(amount) || amount <= 0) fail(400, 'Amount must be positive integer cents');
  const ref = String(reference || '').trim();
  if (!ref && !gatewayTxId) fail(400, 'Bank reference is required');
  const key = `bank:${ref}`;
  let tx = gatewayTxId
    ? db.prepare('SELECT * FROM gateway_transactions WHERE id = ? AND tenant_id = ?').get(gatewayTxId, tenantId)
    : db.prepare("SELECT * FROM gateway_transactions WHERE provider = 'bank_transfer' AND idempotency_key = ? AND tenant_id = ?").get(key, tenantId);
  if (tx && tx.status === 'verified') {
    const existingPayment = db.prepare(`SELECT p.* FROM payments p JOIN reconciliation_entries r ON r.payment_id = p.id
      WHERE r.gateway_transaction_id = ? AND r.tenant_id = ? ORDER BY r.id DESC LIMIT 1`).get(tx.id, tenantId);
    return { duplicate: true, payment: existingPayment || null, transaction: tx };
  }
  if (invoiceId) {
    const inv = db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ? AND tenant_id = ?').get(invoiceId, subscriberId, tenantId);
    if (!inv) fail(404, 'Invoice not found for this subscriber');
    if (['paid', 'void'].includes(inv.status)) fail(400, 'Invoice is already settled or void');
    const due = Number(inv.total_cents || 0) - Number(inv.paid_cents || 0);
    if (due <= 0 || amount > due) fail(400, 'Amount exceeds invoice balance');
  } else if (amount > Math.max(0, Number(sub.balance_cents || 0)) + 1) {
    fail(400, 'Amount exceeds subscriber balance');
  }
  if (tx && Number(tx.amount_cents) !== amount) fail(400, 'Reconciliation amount does not match the pending transaction');
  const payment = recordPayment({ subscriberId, invoiceId, amountCents: amount,
    method: 'bank_transfer', referenceNo: ref || tx?.external_id || '', notes: 'Verified bank transfer', userId, tenantId });
  if (!tx) {
    const r = db.prepare(`INSERT INTO gateway_transactions
      (tenant_id, provider, external_id, idempotency_key, subscriber_id, invoice_id, amount_cents, currency,
       status, signature_valid, verified_at, created_at, updated_at)
      VALUES (?, 'bank_transfer', ?, ?, ?, ?, ?, ?, 'verified', 0, ?, ?, ?)`)
      .run(tenantId, ref || payment.reference, key, subscriberId, payment.invoice_id, payment.amount_cents, getSettings().currency || 'USD', now(), now(), now());
    tx = db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(Number(r.lastInsertRowid));
  } else {
    db.prepare("UPDATE gateway_transactions SET status='verified', verified_at=?, updated_at=? WHERE id=?").run(now(), now(), tx.id);
  }
  db.prepare(`INSERT INTO reconciliation_entries (tenant_id, gateway_transaction_id, payment_id, status, note, created_at)
    VALUES (?, ?, ?, 'matched', 'Manual bank verification', ?)`).run(tenantId, tx.id, payment.id, now());
  audit(userId, 'gateway.bank_reconcile', 'payment', payment.id, { reference: ref });
  return { payment, transaction: tx };
}
