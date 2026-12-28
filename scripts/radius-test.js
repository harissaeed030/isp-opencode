import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { db, getSettings } from '../server/db.js';
import {
  RADIUS_CODES, ATTR, encryptUserPassword, buildPacket, decodeAttributes, validateAuthenticator,
} from '../server/services/radius.js';

function send(sock, code, id, attrs, secret, port, rinfoAuth = Buffer.alloc(16), accounting = false) {
  const attrBuf = Buffer.from([...attrs].reduce((acc, [t, v]) => {
    let buf = Buffer.isBuffer(v) ? v : Buffer.from(String(v));
    if (t === ATTR.NAS_IP_ADDRESS || t === ATTR.FRAMED_IP_ADDRESS) buf = Buffer.from(String(v).split('.').map(Number));
    else if (Number.isInteger(v) && typeof v !== 'string') { buf = Buffer.alloc(4); buf.writeUInt32BE(v >>> 0); }
    return [...acc, t, buf.length + 2, ...buf];
  }, []));
  const length = 20 + attrBuf.length;
  const header = Buffer.from([code, id, length >>> 8, length & 0xff]);
  let auth;
  if (accounting) {
    auth = crypto.createHash('md5').update(Buffer.concat([header, Buffer.alloc(16), attrBuf, Buffer.from(secret)])).digest();
  } else if (code === RADIUS_CODES.ACCESS_REQUEST) {
    auth = crypto.randomBytes(16);
  } else {
    auth = crypto.createHash('md5').update(Buffer.concat([header, rinfoAuth, attrBuf, Buffer.from(secret)])).digest();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('RADIUS timeout')), 3000);
    sock.once('message', (msg) => {
      clearTimeout(timer);
      resolve({ code: msg[0], attrs: decodeAttributes(msg.subarray(20, msg.readUInt16BE(2))), valid: accounting
        ? validateAuthenticator(msg, secret, false, auth)
        : validateAuthenticator(msg, secret, false, rinfoAuth) });
    });
    sock.send(Buffer.concat([header, auth, attrBuf]), port, '127.0.0.1');
  });
}

async function main() {
  const settings = getSettings();
  const nas = db.prepare('SELECT * FROM nas_devices WHERE status = ? ORDER BY id LIMIT 1').get('active');
  const sub = db.prepare("SELECT * FROM subscribers WHERE status = 'active' AND pppoe_username LIKE 'ns%' ORDER BY id LIMIT 1").get();
  if (!nas || !sub) { console.error('Need active NAS and subscriber in database'); process.exit(1); }
  const secret = nas.radius_secret;
  const authPort = Number(settings.radius_auth_port);
  const acctPort = Number(settings.radius_acct_port);
  const sock = dgram.createSocket('udp4');
  const id = Math.floor(Math.random() * 200) + 10;
  const sessionId = `TEST-${Date.now()}`;
  const common = [[ATTR.USER_NAME, sub.pppoe_username], [ATTR.NAS_IP_ADDRESS, nas.ip_address], [ATTR.NAS_PORT, 42]];

  try {
    // 1. Access-Accept with valid PAP password
    const accept = await new Promise((resolve, reject) => {
      const reqAuth = crypto.randomBytes(16);
      const attrs = [...common, [ATTR.USER_PASSWORD, encryptUserPassword(sub.pppoe_password, reqAuth, secret)],
        [ATTR.CALLING_STATION_ID, sub.mac_address || 'AA:BB:CC:DD:EE:FF']];
      const attrBuf = Buffer.from(attrs.flatMap(([t, v]) => {
        let b = Buffer.isBuffer(v) ? v : Buffer.from(String(v));
        if (t === ATTR.NAS_IP_ADDRESS) b = Buffer.from(nas.ip_address.split('.').map(Number));
        else if (Number.isInteger(v) && typeof v !== 'string') { b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); }
        return [t, b.length + 2, ...b];
      }));
      const length = 20 + attrBuf.length;
      const header = Buffer.from([1, id, length >>> 8, length & 0xff]);
      const packet = Buffer.concat([header, reqAuth, attrBuf]);
      const timer = setTimeout(() => reject(new Error('Auth timeout — is the server running?')), 3000);
      sock.once('message', (msg) => {
        clearTimeout(timer);
        resolve({ code: msg[0], valid: validateAuthenticator(msg, secret, false, reqAuth), attrs: decodeAttributes(msg.subarray(20, msg.readUInt16BE(2))) });
      });
      sock.send(packet, authPort, '127.0.0.1');
    });
    console.log('Access-Request (valid PAP) ->', accept.code === 2 ? 'Access-Accept' : `code ${accept.code}`,
      'authenticator:', accept.valid ? 'OK' : 'INVALID', 'Filter-Id:', accept.attrs.get(ATTR.FILTER_ID)?.[0]);

    // 2. Access-Reject with wrong password
    const reject = await new Promise((resolve, reject) => {
      const reqAuth = crypto.randomBytes(16);
      const attrs = [...common, [ATTR.USER_PASSWORD, encryptUserPassword('wrong-password', reqAuth, secret)]];
      const attrBuf = Buffer.from(attrs.flatMap(([t, v]) => {
        let b = Buffer.isBuffer(v) ? v : Buffer.from(String(v));
        if (t === ATTR.NAS_IP_ADDRESS) b = Buffer.from(nas.ip_address.split('.').map(Number));
        else if (Number.isInteger(v) && typeof v !== 'string') { b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); }
        return [t, b.length + 2, ...b];
      }));
      const length = 20 + attrBuf.length;
      const header = Buffer.from([1, id + 1, length >>> 8, length & 0xff]);
      const timer = setTimeout(() => reject(new Error('Auth timeout')), 3000);
      sock.once('message', (msg) => {
        clearTimeout(timer);
        resolve({ code: msg[0], valid: validateAuthenticator(msg, secret, false, reqAuth), attrs: decodeAttributes(msg.subarray(20, msg.readUInt16BE(2))) });
      });
      sock.send(Buffer.concat([header, reqAuth, attrBuf]), authPort, '127.0.0.1');
    });
    console.log('Access-Request (bad password) ->', reject.code === 3 ? 'Access-Reject' : `code ${reject.code}`,
      'message:', reject.attrs.get(ATTR.REPLY_MESSAGE)?.[0]);

    // 3. Accounting Start / Interim / Stop
    for (const [statusType, label, bytes] of [[1, 'Start', 0], [3, 'Interim-Update', 2 * 1024 ** 3], [2, 'Stop', 5 * 1024 ** 3]]) {
      const res = await send(sock, RADIUS_CODES.ACCOUNTING_REQUEST, id + statusType,
        [...common, [ATTR.ACCT_SESSION_ID, sessionId], [ATTR.ACCT_STATUS_TYPE, statusType],
          [ATTR.ACCT_INPUT_OCTETS, Math.floor(bytes / 4)], [ATTR.ACCT_OUTPUT_OCTETS, bytes],
          [ATTR.ACCT_SESSION_TIME, statusType * 60]], secret, acctPort, Buffer.alloc(16), true);
      console.log(`Accounting ${label} ->`, res.code === 5 ? 'Accounting-Response' : `code ${res.code}`, 'authenticator:', res.valid ? 'OK' : 'INVALID');
    }

    const session = db.prepare('SELECT * FROM radius_sessions WHERE session_id = ?').get(sessionId);
    console.log('Session stored:', session ? `${session.status}, ${(session.output_octets / 1024 ** 3).toFixed(1)} GB down` : 'NOT FOUND');
  } finally {
    sock.close();
    db.close();
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
