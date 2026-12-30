export class HttpError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

export function fail(status, message, details = null) {
  throw new HttpError(status, message, details);
}

export function requireFields(body, fields) {
  const missing = fields.filter((f) => body[f] === undefined || body[f] === null || body[f] === '');
  if (missing.length) fail(400, `Missing required field(s): ${missing.join(', ')}`);
}

export function intVal(value, field, { min = -Infinity, max = Infinity, def = 0, required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) fail(400, `${field} is required`);
    return def;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) fail(400, `${field} must be an integer`);
  if (n < min || n > max) fail(400, `${field} must be between ${min} and ${max}`);
  return n;
}

export function moneyVal(value, field, { required = false, def = 0, allowNegative = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) fail(400, `${field} is required`);
    return def;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) fail(400, `${field} must be a number`);
  const cents = Math.round(n * 100);
  if (!allowNegative && cents < 0) fail(400, `${field} cannot be negative`);
  return cents;
}

export function enumVal(value, allowed, field, def = null) {
  if (value === undefined || value === null || value === '') return def;
  if (!allowed.includes(value)) fail(400, `${field} must be one of: ${allowed.join(', ')}`);
  return value;
}

export function strVal(value, field, { max = 500, def = '', required = false } = {}) {
  if (value === undefined || value === null) {
    if (required) fail(400, `${field} is required`);
    return def;
  }
  const s = String(value).trim();
  if (required && !s) fail(400, `${field} is required`);
  if (s.length > max) fail(400, `${field} must be ${max} characters or fewer`);
  return s;
}

export function validatePasswordStrength(password) {
  if (password.length < 8) fail(400, 'Password must be at least 8 characters');
  if (!/[A-Z]/.test(password)) fail(400, 'Password must contain an uppercase letter');
  if (!/[a-z]/.test(password)) fail(400, 'Password must contain a lowercase letter');
  if (!/[0-9]/.test(password)) fail(400, 'Password must contain a digit');
  if (!/[^A-Za-z0-9]/.test(password)) fail(400, 'Password must contain a special character');
}

export function boolVal(value, def = 0) {
  if (value === undefined || value === null || value === '') return def;
  return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}

export function paginate(req, defaultLimit = 25, maxLimit = 200) {
  const page = Math.max(1, intVal(req.query.page, 'page', { min: 1, def: 1 }));
  const limit = Math.min(maxLimit, Math.max(1, intVal(req.query.limit, 'limit', { min: 1, def: defaultLimit })));
  return { page, limit, offset: (page - 1) * limit };
}

export function buildWhere(conditions, params) {
  return conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
}

export function dateOnly(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

export function csvResponse(res, filename, headers, rows) {
  const escape = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('\uFEFF' + lines.join('\r\n'));
}
