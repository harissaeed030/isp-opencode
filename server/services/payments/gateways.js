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
  const invoice = invoiceId ? db.prepare('SELECT * FROM invoices WHERE id = ? AND subscriber_id = ?').get(invoiceId, subscriberId) : null;
  if (invoiceId && !invoice) fail(404, 'Invoice not found');
  const key = idempotencyKey || crypto.randomUUID();
  const existing = db.prepare('SELECT * FROM gateway_transactions WHERE provider = ? AND idempotency_key = ?').get(provider, key);
  if (existing) return { transaction: existing, form: buildForm(provider, existing, cfg) };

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
  // Replay protection: reject webhooks older than 5 minutes if a timestamp is present
  const ts = payload.timestamp || payload.pp_TxnDateTime || payload.transactionDateTime || payload.created_at;
  if (ts) {
    const tsMs = Date.parse(String(ts));
    if (!Number.isNaN(tsMs) && Date.now() - tsMs > 5 * 60 * 1000) {
      audit(null, 'gateway.replay_old', 'gateway', provider, { timestamp: ts }, '');
      fail(401, 'Webhook timestamp too old — possible replay attack');
    }
  }
  const f = extractFields(provider, payload);
  if (!f.external_id || !f.amount_cents) fail(400, 'Missing transaction identifier or amount');
  const existing = db.prepare('SELECT * FROM gateway_transactions WHERE provider = ? AND external_id = ?')
    .get(provider, f.external_id);
  if (existing) {
    if (existing.amount_cents !== f.amount_cents || existing.currency !== f.currency) {
      fail(409, 'Gateway amount/currency mismatch against existing transaction');
    }
    if (existing.status === 'verified') return { duplicate: true, transaction: existing };
    if (!f.success) {
      db.prepare("UPDATE gateway_transactions SET status='failed', updated_at=? WHERE id=?").run(now(), existing.id);
      return { duplicate: false, transaction: db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(existing.id) };
    }
    return settleTransaction(existing, userId);
  }
  const sub = db.prepare('SELECT id, tenant_id FROM subscribers WHERE account_no = ?')
    .get(String(payload.pp_BillReference || payload.orderId || ''));
  const subTenantId = sub?.tenant_id ?? 1;
  const r = db.prepare(`INSERT INTO gateway_transactions
    (tenant_id, provider, external_id, idempotency_key, subscriber_id, invoice_id, amount_cents, currency,
     status, signature_valid, raw_payload, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?)`)
    .run(subTenantId, provider, f.external_id, f.idempotency_key, f.subscriber_id || sub?.id || null,
      f.invoice_id, f.amount_cents, f.currency, JSON.stringify(payload), now(), now());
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
  const payment = recordPayment({
    subscriberId: tx.subscriber_id,
    invoiceId: tx.invoice_id,
    amountCents: tx.amount_cents,
    method: tx.provider,
    referenceNo: tx.external_id,
    notes: `Verified ${tx.provider} gateway settlement`,
    userId,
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
  const sub = db.prepare('SELECT id FROM subscribers WHERE id = ? AND tenant_id = ?').get(subscriberId, tenantId);
  if (!sub) fail(404, 'Subscriber not found');
  const payment = recordPayment({ subscriberId, invoiceId, amountCents: Math.round(Number(amountCents)),
    method: 'bank_transfer', referenceNo: String(reference || ''), notes: 'Verified bank transfer', userId });
  let tx = gatewayTxId ? db.prepare('SELECT * FROM gateway_transactions WHERE id = ? AND tenant_id = ?').get(gatewayTxId, tenantId) : null;
  if (!tx) {
    const key = `bank:${reference || payment.reference}`;
    tx = db.prepare('SELECT * FROM gateway_transactions WHERE provider = ? AND idempotency_key = ?').get('bank_transfer', key);
  }
  if (!tx) {
    const r = db.prepare(`INSERT INTO gateway_transactions
      (tenant_id, provider, external_id, idempotency_key, subscriber_id, invoice_id, amount_cents, currency,
       status, signature_valid, verified_at, created_at, updated_at)
      VALUES (?, 'bank_transfer', ?, ?, ?, ?, ?, ?, 'verified', 0, ?, ?, ?)`)
      .run(tenantId, String(reference || payment.reference), `bank:${reference || payment.reference}`,
        subscriberId, payment.invoice_id, payment.amount_cents, getSettings().currency, now(), now(), now());
    tx = db.prepare('SELECT * FROM gateway_transactions WHERE id = ?').get(Number(r.lastInsertRowid));
  } else {
    db.prepare("UPDATE gateway_transactions SET status='verified', verified_at=?, updated_at=? WHERE id=?").run(now(), now(), tx.id);
  }
  db.prepare(`INSERT INTO reconciliation_entries (tenant_id, gateway_transaction_id, payment_id, status, note, created_at)
    VALUES (?, ?, ?, 'matched', 'Manual bank verification', ?)`).run(tenantId, tx.id, payment.id, now());
  audit(userId, 'gateway.bank_reconcile', 'payment', payment.id, { reference });
  return { payment, transaction: tx };
}
