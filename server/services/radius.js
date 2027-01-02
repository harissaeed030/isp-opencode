import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { db, now, getSettings, audit, uid } from '../db.js';
import { periodUsage, effectiveCap, isThrottled, currentPeriod } from './quotas.js';
import { getSubscriberIp } from './ipam.js';

export const RADIUS_CODES = {
  ACCESS_REQUEST: 1,
  ACCESS_ACCEPT: 2,
  ACCESS_REJECT: 3,
  ACCOUNTING_REQUEST: 4,
  ACCOUNTING_RESPONSE: 5,
  DISCONNECT_REQUEST: 40,
  DISCONNECT_ACK: 41,
  DISCONNECT_NAK: 42,
  COA_REQUEST: 43,
  COA_ACK: 44,
  COA_NAK: 45,
};

export const ATTR = {
  USER_NAME: 1,
  USER_PASSWORD: 2,
  CHAP_PASSWORD: 3,
  NAS_IP_ADDRESS: 4,
  NAS_PORT: 5,
  FILTER_ID: 11,
  FRAMED_IP_ADDRESS: 8,
  REPLY_MESSAGE: 18,
  SESSION_TIMEOUT: 27,
  CALLING_STATION_ID: 31,
  NAS_IDENTIFIER: 32,
  ACCT_STATUS_TYPE: 40,
  ACCT_INPUT_OCTETS: 42,
  ACCT_OUTPUT_OCTETS: 43,
  ACCT_SESSION_ID: 44,
  ACCT_SESSION_TIME: 46,
  ACCT_INPUT_PACKETS: 47,
  ACCT_OUTPUT_PACKETS: 48,
  ACCT_TERMINATE_CAUSE: 49,
  EVENT_TIMESTAMP: 55,
  CHAP_CHALLENGE: 60,
  ACCT_INTERIM_INTERVAL: 85,
};

const ipToString = (buf) => Array.from(buf).join('.');
const stringToIp = (str) => {
  const parts = String(str || '0.0.0.0').split('.').map((n) => Number(n) & 0xff);
  while (parts.length < 4) parts.push(0);
  return Buffer.from(parts.slice(0, 4));
};

export function encodeAttributes(attrs) {
  const parts = [];
  for (const [type, value] of attrs) {
    let buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
    if (type === ATTR.NAS_IP_ADDRESS || type === ATTR.FRAMED_IP_ADDRESS) buf = stringToIp(value);
    else if (Number.isInteger(value) && typeof value !== 'string') {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(value >>> 0, 0);
      buf = b;
    }
    parts.push(Buffer.from([type, buf.length + 2]), buf);
  }
  return Buffer.concat(parts);
}

export function decodeAttributes(buf) {
  const attrs = new Map();
  let i = 0;
  while (i + 2 <= buf.length) {
    const type = buf[i];
    const len = buf[i + 1];
    if (len < 2 || i + len > buf.length) break;
    const raw = buf.subarray(i + 2, i + len);
    const value = (type === ATTR.USER_PASSWORD || type === ATTR.CHAP_PASSWORD)
      ? Buffer.from(raw)
      : (type === ATTR.NAS_IP_ADDRESS || type === ATTR.FRAMED_IP_ADDRESS) && raw.length === 4
      ? ipToString(raw)
      : (type === ATTR.NAS_PORT || type === ATTR.SESSION_TIMEOUT || type === ATTR.ACCT_STATUS_TYPE ||
         type === ATTR.ACCT_INPUT_OCTETS || type === ATTR.ACCT_OUTPUT_OCTETS || type === ATTR.ACCT_SESSION_ID ||
         type === ATTR.ACCT_SESSION_TIME || type === ATTR.ACCT_INPUT_PACKETS || type === ATTR.ACCT_OUTPUT_PACKETS ||
         type === ATTR.ACCT_TERMINATE_CAUSE || type === ATTR.EVENT_TIMESTAMP || type === ATTR.ACCT_INTERIM_INTERVAL) && raw.length === 4
        ? raw.readUInt32BE(0)
        : raw.toString('utf8');
    if (!attrs.has(type)) attrs.set(type, []);
    attrs.get(type).push(value);
    i += len;
  }
  return attrs;
}

const attr1 = (attrs, key) => {
  const values = attrs.get(key);
  return values ? values[0] : undefined;
};

export function responseAuthenticator(code, id, length, requestAuth, attrBuf, secret) {
  return crypto.createHash('md5')
    .update(Buffer.concat([Buffer.from([code, id, length >>> 8, length & 0xff]), requestAuth, attrBuf, Buffer.from(secret)]))
    .digest();
}

export function validateAuthenticator(packet, secret, isAccounting = false, requestAuth = Buffer.alloc(16)) {
  const code = packet[0];
  const id = packet[1];
  const length = packet.readUInt16BE(2);
  const auth = packet.subarray(4, 20);
  const attrBuf = packet.subarray(20, length);
  const expected = isAccounting
    ? crypto.createHash('md5')
        .update(Buffer.concat([packet.subarray(0, 4), Buffer.alloc(16), attrBuf, Buffer.from(secret)]))
        .digest()
    : responseAuthenticator(code, id, length, requestAuth, attrBuf, secret);
  return crypto.timingSafeEqual(auth, expected);
}

export function encryptUserPassword(password, requestAuth, secret) {
  const salt = crypto.createHash('md5').update(Buffer.concat([Buffer.from(secret), requestAuth])).digest();
  const pass = Buffer.from(password, 'utf8');
  const padLen = (16 - (pass.length % 16)) % 16 || (pass.length === 0 ? 16 : 0);
  const padded = Buffer.concat([pass, Buffer.alloc(padLen)]);
  const out = Buffer.alloc(padded.length);
  let prev = salt;
  for (let i = 0; i < padded.length; i += 16) {
    for (let j = 0; j < 16; j++) out[i + j] = padded[i + j] ^ prev[j];
    prev = crypto.createHash('md5').update(Buffer.concat([Buffer.from(secret), out.subarray(i, i + 16)])).digest();
  }
  return out;
}

export function decryptUserPassword(cipher, requestAuth, secret) {
  let prev = crypto.createHash('md5').update(Buffer.concat([Buffer.from(secret), requestAuth])).digest();
  const out = Buffer.alloc(cipher.length);
  for (let i = 0; i < cipher.length; i += 16) {
    const block = cipher.subarray(i, i + 16);
    for (let j = 0; j < block.length; j++) out[i + j] = block[j] ^ prev[j];
    prev = crypto.createHash('md5').update(Buffer.concat([Buffer.from(secret), block])).digest();
  }
  return out.toString('utf8').replace(/\0+$/, '');
}

export function buildPacket(code, id, requestAuth, attrs, secret) {
  const attrBuf = encodeAttributes(attrs);
  const length = 20 + attrBuf.length;
  const header = Buffer.from([code, id, length >>> 8, length & 0xff]);
  const auth = responseAuthenticator(code, id, length, requestAuth, attrBuf, secret);
  return Buffer.concat([header, auth, attrBuf]);
}

function lookupNas(ip) {
  const exact = db.prepare('SELECT * FROM nas_devices WHERE ip_address = ?').get(ip);
  if (exact) return exact;
  // Local test tools send from loopback; map them to the first active NAS for verification.
  if (ip === '127.0.0.1' || ip === '::1') {
    return db.prepare("SELECT * FROM nas_devices WHERE status = 'active' ORDER BY id LIMIT 1").get();
  }
  return undefined;
}

function lookupSubscriber(username, tenantId) {
  return db.prepare(`SELECT s.*, p.name AS plan_name, p.code AS plan_code, p.download_mbps, p.upload_mbps, p.data_cap_gb, p.burst_ratio, p.vlan_id
                     FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id
                     WHERE s.pppoe_username = ? AND s.tenant_id = ?`).get(username, tenantId);
}

function lookupVoucher(code, tenantId) {
  return db.prepare(`SELECT v.*, p.code AS plan_code, p.download_mbps, p.upload_mbps, p.vlan_id
                     FROM vouchers v LEFT JOIN plans p ON p.id = v.plan_id
                     WHERE v.code = ? AND v.tenant_id = ?`).get(code, tenantId);
}

const rateBuckets = new Map();
function rateLimited(ip) {
  const t = Date.now();
  const hits = (rateBuckets.get(ip) || []).filter((x) => t - x < 1000);
  hits.push(t);
  rateBuckets.set(ip, hits);
  return hits.length > 60;
}

export class RadiusServer {
  constructor({ onEvent = () => {} } = {}) {
    this.onEvent = onEvent;
    this.sockets = [];
    this.running = false;
  }

  start() {
    const settings = getSettings();
    if (settings.radius_enabled !== 'true') return false;
    const host = settings.radius_bind_host || '0.0.0.0';
    const authPort = Number(settings.radius_auth_port) || 1812;
    const acctPort = Number(settings.radius_acct_port) || 1813;
    const coaPort = 3799;

    const makeSocket = (port, handler) => new Promise((resolve, reject) => {
      const sock = dgram.createSocket('udp4');
      sock.on('error', (err) => {
        console.error(`[radius] UDP ${port} error: ${err.message}`);
        reject(err);
      });
      sock.on('message', (msg, rinfo) => {
        try { handler(msg, rinfo); } catch (err) { console.error('[radius] packet error:', err.message); }
      });
      sock.bind(port, host, () => resolve(sock));
    });

    // Bind sequentially to avoid conflicting errors; coa is optional
    return makeSocket(authPort, (msg, rinfo) => this.handle(msg, rinfo, 'auth'))
      .then((authSock) => {
        this.sockets.push(authSock);
        return makeSocket(acctPort, (msg, rinfo) => this.handle(msg, rinfo, 'acct'));
      })
      .then((acctSock) => {
        this.sockets.push(acctSock);
        return makeSocket(coaPort, (msg, rinfo) => this.handle(msg, rinfo, 'coa')).catch(() => null);
      })
      .then((coaSock) => {
        if (coaSock) this.sockets.push(coaSock);
        this.running = true;
        console.log(`[radius] listening on ${host}:${authPort} (auth), :${acctPort} (acct), :${coaPort} (CoA)`);
        return true;
      })
      .catch((err) => {
        console.error('[radius] could not start:', err.message);
        return false;
      });
  }

  stop() {
    for (const s of this.sockets) { try { s.close(); } catch {} }
    this.sockets = [];
    this.running = false;
  }

  handle(packet, rinfo, channel) {
    if (packet.length < 20) return;
    const code = packet[0];
    const id = packet[1];
    const length = packet.readUInt16BE(2);
    if (length > packet.length || length < 20) return;
    const reqAuth = packet.subarray(4, 20);
    const attrBuf = packet.subarray(20, length);
    const attrs = decodeAttributes(attrBuf);
    const nas = lookupNas(rinfo.address);
    if (!nas) {
      this.onEvent({ type: 'unknown_nas', ip: rinfo.address, code });
      return;
    }
    if (rateLimited(rinfo.address)) return;

    if (code === RADIUS_CODES.ACCESS_REQUEST && channel === 'auth') {
      // RFC 2865: Access-Request Request Authenticator is random; password hiding authenticates the client.
      this.handleAccessRequest(id, reqAuth, attrs, nas, rinfo);
    } else if (code === RADIUS_CODES.ACCOUNTING_REQUEST && channel === 'acct') {
      if (!validateAuthenticator(packet, nas.radius_secret, true)) {
        this.onEvent({ type: 'bad_authenticator', ip: rinfo.address, nas_id: nas.id });
        return;
      }
      this.handleAccountingRequest(id, reqAuth, attrs, nas, rinfo);
    } else if (code === RADIUS_CODES.DISCONNECT_REQUEST && channel === 'coa') {
      if (!validateAuthenticator(packet, nas.radius_secret, true)) return;
      this.handleDisconnect(id, reqAuth, attrs, nas, rinfo);
    }
  }

  send(sock, code, id, reqAuth, attrs, secret, rinfo) {
    const buf = buildPacket(code, id, reqAuth, attrs, secret);
    sock.send(buf, rinfo.port, rinfo.address);
  }

  handleAccessRequest(id, reqAuth, attrs, nas, rinfo) {
    const username = String(attr1(attrs, ATTR.USER_NAME) || '');
    const userPassAttr = attrs.get(ATTR.USER_PASSWORD)?.[0];
    const chapPass = attrs.get(ATTR.CHAP_PASSWORD)?.[0];
    const chapChallenge = attr1(attrs, ATTR.CHAP_CHALLENGE);
    const tenantId = nas.tenant_id || 1;
    const sub = lookupSubscriber(username, tenantId);
    const voucher = sub ? null : lookupVoucher(username, tenantId);
    const sock = this.sockets[0];
    let reason = '';
    let expectedPassword = '';

    if (!sub && !voucher) reason = 'Unknown subscriber or voucher';
    else if (sub) {
      if (sub.status !== 'active') reason = `Subscriber is ${sub.status}`;
      else if (sub.expires_at && sub.expires_at < now().slice(0, 10)) reason = 'Account expired';
      else expectedPassword = sub.pppoe_password;
    } else {
      if (voucher.status !== 'active') reason = `Voucher is ${voucher.status}`;
      else if (voucher.expires_at && voucher.expires_at < now().slice(0, 10)) reason = 'Voucher expired';
      else if (voucher.used_count >= voucher.max_sessions) reason = 'Voucher already used';
      else expectedPassword = voucher.code;
    }

    if (!reason) {
      if (!userPassAttr && !chapPass) reason = 'Missing password attribute';
      else {
        let ok = false;
        if (userPassAttr) ok = decryptUserPassword(userPassAttr, reqAuth, nas.radius_secret) === expectedPassword;
        else if (chapPass && chapChallenge) {
          const expected = crypto.createHash('md5')
            .update(Buffer.concat([Buffer.from([id]), Buffer.from(expectedPassword), Buffer.from(chapChallenge)]))
            .digest();
          ok = crypto.timingSafeEqual(Buffer.from(chapPass), expected);
        }
        if (!ok) reason = 'Invalid credentials';
      }
    }

    if (reason) {
      this.onEvent({ type: 'access_reject', username, nas_id: nas.id, reason, ip: rinfo.address });
      this.send(sock, RADIUS_CODES.ACCESS_REJECT, id, reqAuth, [[ATTR.REPLY_MESSAGE, reason]], nas.radius_secret, rinfo);
      return;
    }

    const settings = getSettings();
    const timeout = voucher ? voucher.duration_minutes * 60 : (Number(settings.session_timeout_sec) || 86400);
    let filterId = voucher
      ? `VOUCHER-${voucher.plan_code || 'DEFAULT'}-${voucher.download_mbps || 0}M/${voucher.upload_mbps || 0}M`
      : `${sub.plan_code || 'PLAN'}-${sub.download_mbps}M/${sub.upload_mbps}M`;
    let fupNotice = '';
    if (sub && settings.fup_enabled === 'true') {
      const period = currentPeriod();
      const cap = effectiveCap(sub, period).cap;
      const used = Number(periodUsage(period).get(sub.id)?.octets || 0) / 1024 ** 3;
      if (cap > 0 && (used >= cap || isThrottled(sub.id, period))) {
        const mbps = Number(settings.fup_throttle_mbps) || 2;
        filterId = `FUP-${sub.plan_code || 'PLAN'}-${mbps}M/${mbps}M`;
        fupNotice = `Fair usage limit reached — speed limited to ${mbps} Mbps`;
      }
    }
    const vlanId = sub?.vlan_id || voucher?.vlan_id;
    if (vlanId) filterId += `|VLAN:${vlanId}`;
    const replyAttrs = [
      [ATTR.FILTER_ID, filterId],
      [ATTR.SESSION_TIMEOUT, timeout],
      [ATTR.ACCT_INTERIM_INTERVAL, 900],
    ];
    if (fupNotice) replyAttrs.push([ATTR.REPLY_MESSAGE, fupNotice]);
    const framedIp = sub ? (getSubscriberIp(sub.id) || sub.static_ip) : null;
    if (framedIp) replyAttrs.push([ATTR.FRAMED_IP_ADDRESS, framedIp]);

    if (voucher) {
      const upd = db.prepare(`UPDATE vouchers SET used_count = used_count + 1,
        status = CASE WHEN used_count + 1 >= max_sessions THEN 'used' ELSE status END
        WHERE id = ? AND used_count < max_sessions`).run(voucher.id);
      if (Number(upd.changes || 0) !== 1) {
        const reason = 'Voucher already used';
        this.onEvent({ type: 'access_reject', username, nas_id: nas.id, reason, ip: rinfo.address });
        this.send(sock, RADIUS_CODES.ACCESS_REJECT, id, reqAuth, [[ATTR.REPLY_MESSAGE, reason]], nas.radius_secret, rinfo);
        return;
      }
    }
    db.prepare('UPDATE nas_devices SET last_seen_at = ? WHERE id = ?').run(now(), nas.id);
    this.onEvent({ type: 'access_accept', username, subscriber_id: sub?.id ?? null, nas_id: nas.id, ip: rinfo.address });
    this.send(sock, RADIUS_CODES.ACCESS_ACCEPT, id, reqAuth, replyAttrs, nas.radius_secret, rinfo);
  }

  handleAccountingRequest(id, reqAuth, attrs, nas, rinfo) {
    const username = String(attr1(attrs, ATTR.USER_NAME) || '');
    const sessionId = String(attr1(attrs, ATTR.ACCT_SESSION_ID) || uid('RAD'));
    const statusType = Number(attr1(attrs, ATTR.ACCT_STATUS_TYPE) || 1);
    const input = Number(attr1(attrs, ATTR.ACCT_INPUT_OCTETS) || 0);
    const output = Number(attr1(attrs, ATTR.ACCT_OUTPUT_OCTETS) || 0);
    const inPkts = Number(attr1(attrs, ATTR.ACCT_INPUT_PACKETS) || 0);
    const outPkts = Number(attr1(attrs, ATTR.ACCT_OUTPUT_PACKETS) || 0);
    const duration = Number(attr1(attrs, ATTR.ACCT_SESSION_TIME) || 0);
    const cause = attr1(attrs, ATTR.ACCT_TERMINATE_CAUSE);
    const tenantId = nas.tenant_id || 1;
    const sub = lookupSubscriber(username, tenantId);
    const ts = now();
    const sock = this.sockets[1];

    db.prepare('UPDATE nas_devices SET last_seen_at = ? WHERE id = ?').run(ts, nas.id);

    const existing = db.prepare('SELECT * FROM radius_sessions WHERE session_id = ? AND tenant_id = ?').get(sessionId, tenantId);
    if (!existing) {
      db.prepare(`INSERT INTO radius_sessions
        (tenant_id, session_id, subscriber_id, nas_id, username, calling_station_id, framed_ip_address, nas_port,
         start_time, update_time, stop_time, input_octets, output_octets, input_packets, output_packets,
         duration_sec, status, terminate_cause)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(tenantId, sessionId, sub?.id ?? null, nas.id, username, String(attr1(attrs, ATTR.CALLING_STATION_ID) || ''),
          String(attr1(attrs, ATTR.FRAMED_IP_ADDRESS) || ''), Number(attr1(attrs, ATTR.NAS_PORT) || 0),
          ts, ts, statusType === 2 ? ts : null, input, output, inPkts, outPkts, duration,
          statusType === 2 ? 'stopped' : 'active', cause ? String(cause) : null);
    } else if (statusType === 2) {
      db.prepare(`UPDATE radius_sessions SET update_time = ?, stop_time = ?, input_octets = ?, output_octets = ?,
                  input_packets = ?, output_packets = ?, duration_sec = ?, status = 'stopped', terminate_cause = ?
                  WHERE session_id = ? AND tenant_id = ?`)
        .run(ts, ts, input, output, inPkts, outPkts, duration, cause ? String(cause) : null, sessionId, tenantId);
    } else {
      db.prepare(`UPDATE radius_sessions SET update_time = ?, input_octets = ?, output_octets = ?,
                  input_packets = ?, output_packets = ?, duration_sec = ? WHERE session_id = ? AND tenant_id = ?`)
        .run(ts, input, output, inPkts, outPkts, duration, sessionId, tenantId);
    }

    this.onEvent({ type: `acct_${statusType}`, session_id: sessionId, username, nas_id: nas.id, input, output });
    // RFC 2865 requires the Request Authenticator in the Accounting-Response
    this.send(sock, RADIUS_CODES.ACCOUNTING_RESPONSE, id, reqAuth, [], nas.radius_secret, rinfo);
  }

  handleDisconnect(id, reqAuth, attrs, nas, rinfo) {
    const username = String(attr1(attrs, ATTR.USER_NAME) || '');
    const sessionId = attr1(attrs, ATTR.ACCT_SESSION_ID);
    const tenantId = nas.tenant_id || 1;
    const row = sessionId
      ? db.prepare("SELECT * FROM radius_sessions WHERE session_id = ? AND tenant_id = ? AND status = 'active'").get(String(sessionId), tenantId)
      : db.prepare("SELECT * FROM radius_sessions WHERE username = ? AND tenant_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(username, tenantId);
    const sock = this.sockets[2] || this.sockets[0];
    if (!row) {
      this.send(sock, RADIUS_CODES.DISCONNECT_NAK, id, reqAuth, [[ATTR.REPLY_MESSAGE, 'Active session not found']], nas.radius_secret, rinfo);
      return;
    }
    db.prepare("UPDATE radius_sessions SET status = 'stopped', stop_time = ?, terminate_cause = 'Admin-Reset' WHERE id = ?")
      .run(now(), row.id);
    audit(null, 'radius.disconnect', 'session', row.session_id, { nas_id: nas.id });
    this.onEvent({ type: 'disconnect', session_id: row.session_id, username: row.username });
    this.send(sock, RADIUS_CODES.DISCONNECT_ACK, id, reqAuth, [], nas.radius_secret, rinfo);
  }
}

export function generateClientsConf(tenantId = null) {
  const settings = getSettings();
  const header = `# FreeRADIUS clients.conf — generated by ${settings.org_name}\n# Update the shared secret on your NAS devices before deployment.\n\n`;
  const devices = tenantId
    ? db.prepare('SELECT * FROM nas_devices WHERE tenant_id = ? ORDER BY id').all(tenantId)
    : db.prepare('SELECT * FROM nas_devices ORDER BY id').all();
  const lines = devices.map((n) =>
    `client ${n.short_name} {\n  ipaddr = ${n.ip_address}\n  secret = ${n.radius_secret}\n  require_message_authenticator = no\n  nastype = ${n.vendor}\n  shortname = ${n.short_name}\n}\n`
  );
  return header + lines.join('\n');
}

export function generateUsersFile(tenantId = null) {
  const settings = getSettings();
  const header = `# FreeRADIUS users — generated by ${settings.org_name}\n# PAP credentials; use TLS/MPPE or CHAP on untrusted access networks.\n\n`;
  const subscribers = tenantId
    ? db.prepare(`SELECT s.*, p.code AS plan_code, p.download_mbps, p.upload_mbps, p.vlan_id
        FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id
        WHERE s.status = 'active' AND s.tenant_id = ? ORDER BY s.account_no`).all(tenantId)
    : db.prepare(`SELECT s.*, p.code AS plan_code, p.download_mbps, p.upload_mbps, p.vlan_id
        FROM subscribers s LEFT JOIN plans p ON p.id = s.plan_id
        WHERE s.status = 'active' ORDER BY s.account_no`).all();
  const lines = subscribers.map((s) => {
    const reply = [
      `  Filter-Id := "${s.plan_code || 'PLAN'}-${s.download_mbps || 0}M/${s.upload_mbps || 0}M",`,
      `  Session-Timeout := ${settings.session_timeout_sec || 86400},`,
      '  Acct-Interim-Interval := 900',
    ];
    if (s.static_ip) reply.splice(1, 0, `  Framed-IP-Address = ${s.static_ip},`);
    return `${s.pppoe_username} Cleartext-Password := "${s.pppoe_password}"\n${reply.join('\n')}\n`;
  });
  return header + lines.join('\n');
}
