import crypto from 'node:crypto';
import { getSettings } from '../db.js';

function masterKey() {
  return crypto.createHash('sha256')
    .update(process.env.ISP_TOKEN_SECRET || getSettings().token_secret || 'isp-suite-local-key')
    .digest();
}

export function encryptSecret(value) {
  if (value === null || value === undefined || value === '') return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const ct = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `enc:v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

export function decryptSecret(blob) {
  if (!blob) return '';
  if (!String(blob).startsWith('enc:v1:')) {
    // Legacy plaintext values from older deployments remain readable without breaking.
    return String(blob);
  }
  const parts = String(blob).split(':');
  if (parts.length !== 5) throw new Error('Malformed encrypted secret');
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(parts[2], 'base64'));
  decipher.setAuthTag(Buffer.from(parts[3], 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64')), decipher.final()]).toString('utf8');
}

export const hmacSha256 = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');
export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
export const safeEqual = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = '', out = '';
  for (const b of bytes) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += BASE32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32Decode(input) {
  const clean = String(input || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) bits += BASE32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totpCode(secret, counter = Math.floor(Date.now() / 30000)) {
  const key = base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = (digest.readUInt32BE(offset) & 0x7fffffff) % 1000000;
  return String(binary).padStart(6, '0');
}

export function verifyTotp(secret, code, window = 1) {
  const candidate = String(code || '').replace(/\s|-/g, '');
  if (!/^\d{6}$/.test(candidate) || !secret) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let delta = -window; delta <= window; delta++) {
    if (safeEqual(totpCode(secret, step + delta), candidate)) return true;
  }
  return false;
}

export function generateBackupCodes(count = 8) {
  return Array.from({ length: count }, () => crypto.randomBytes(4).toString('hex').toUpperCase());
}
