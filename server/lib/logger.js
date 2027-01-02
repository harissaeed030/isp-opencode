import crypto from 'node:crypto';

const SECRET_KEY_RE = /(secret|password|passwd|token|authorization|api[_-]?key|credential|cookie|private[_-]?key)/i;

export function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[redacted]' : redact(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) return `${value.slice(0, 2000)}…`;
  return value;
}

function write(level, msg, fields = {}) {
  if (process.env.ISP_LOG_SILENT === '1') return;
  const entry = { ts: new Date().toISOString(), level, msg, ...redact(fields) };
  const line = JSON.stringify(entry);
  if (level === 'error' || level === 'fatal') process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const logger = {
  debug: (msg, fields) => { if (process.env.ISP_LOG_LEVEL === 'debug') write('debug', msg, fields); },
  info: (msg, fields) => write('info', msg, fields),
  warn: (msg, fields) => write('warn', msg, fields),
  error: (msg, fields) => write('error', msg, fields),
  child(base = {}) {
    return {
      debug: (msg, fields) => logger.debug(msg, { ...base, ...fields }),
      info: (msg, fields) => logger.info(msg, { ...base, ...fields }),
      warn: (msg, fields) => logger.warn(msg, { ...base, ...fields }),
      error: (msg, fields) => logger.error(msg, { ...base, ...fields }),
    };
  },
};

/**
 * Assigns/propagates a request id and emits one structured access log per request.
 * Sensitive request bodies/headers are never logged.
 */
export function requestContext() {
  return (req, res, next) => {
    const incoming = String(req.headers['x-request-id'] || '').slice(0, 120);
    req.id = incoming && /^[a-zA-Z0-9._-]+$/.test(incoming) ? incoming : crypto.randomUUID();
    res.setHeader('X-Request-Id', req.id);
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      if (req.path.startsWith('/api/health')) return;
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
      logger[level]('http_request', {
        request_id: req.id,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration_ms: Math.round(ms * 10) / 10,
        user_id: req.user?.id || null,
        tenant_id: req.tenantId || req.user?.tenant_id || null,
        ip: req.ip,
      });
    });
    next();
  };
}
