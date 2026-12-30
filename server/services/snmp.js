import dgram from 'node:dgram';
import { execFile } from 'node:child_process';

function berLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) { bytes.unshift(n & 0xff); n >>>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(type, content) {
  return Buffer.concat([Buffer.from([type]), berLength(content.length), content]);
}

function encodeInt(value) {
  let n = BigInt(value);
  const bytes = [];
  do { bytes.unshift(Number(n & 0xffn)); n >>= 8n; } while (n > 0n);
  if (bytes.length === 0) bytes.push(0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
}

function encodeOid(oid) {
  const parts = String(oid).replace(/^\./, '').split('.').map(Number);
  if (parts.length < 2 || parts.some((n) => !Number.isInteger(n) || n < 0)) throw new Error(`Invalid OID: ${oid}`);
  const bytes = [parts[0] * 40 + parts[1]];
  for (const sub of parts.slice(2)) {
    if (sub < 128) bytes.push(sub);
    else {
      const chunks = [];
      let n = sub;
      do { chunks.unshift(n & 0x7f); n >>>= 7; } while (n > 0);
      for (let i = 0; i < chunks.length - 1; i++) chunks[i] |= 0x80;
      bytes.push(...chunks);
    }
  }
  return tlv(0x06, Buffer.from(bytes));
}

function encodeString(s) {
  return tlv(0x04, Buffer.from(String(s), 'utf8'));
}

function encodeNull() { return Buffer.from([0x05, 0x00]); }

function decodeLength(buf, offset) {
  const first = buf[offset];
  if (first < 0x80) return { length: first, size: 1 };
  const n = first & 0x7f;
  let length = 0;
  for (let i = 0; i < n; i++) length = (length << 8) | buf[offset + 1 + i];
  return { length, size: 1 + n };
}

function decodeTlv(buf, offset) {
  const type = buf[offset];
  const { length, size } = decodeLength(buf, offset + 1);
  const start = offset + 1 + size;
  return { type, length, start, end: start + length, value: buf.slice(start, start + length) };
}

function decodeInt(buf) {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  const bits = BigInt(buf.length * 8);
  const max = 1n << (bits - 1n);
  if (n >= max) n -= 1n << bits;
  return Number(n);
}

function decodeOid(buf) {
  if (!buf.length) return '';
  const parts = [Math.floor(buf[0] / 40), buf[0] % 40];
  let value = 0;
  for (let i = 1; i < buf.length; i++) {
    value = (value << 7) | (buf[i] & 0x7f);
    if ((buf[i] & 0x80) === 0) { parts.push(value); value = 0; }
  }
  return parts.join('.');
}

function decodeValue(tlvObj) {
  switch (tlvObj.type) {
    case 0x02: return decodeInt(tlvObj.value);
    case 0x04: return tlvObj.value.toString('utf8');
    case 0x05: return null;
    case 0x06: return decodeOid(tlvObj.value);
    case 0x40: return tlvObj.value.toString('hex'); // IpAddress
    case 0x41: case 0x42: case 0x43: case 0x46: case 0x47: return decodeInt(tlvObj.value);
    case 0x80: case 0x81: case 0x82: return null;
    default: return tlvObj.value.toString('hex');
  }
}

export function encodeSnmpPdu({ pduType = 0xa0, requestId = 1, community = 'public', version = 1, oids = [] }) {
  const varbinds = oids.map((oid) => tlv(0x30, Buffer.concat([encodeOid(oid), encodeNull()])));
  const pdu = tlv(pduType, Buffer.concat([
    encodeInt(requestId),
    encodeInt(0), // error-status
    encodeInt(0), // error-index
    tlv(0x30, Buffer.concat(varbinds)),
  ]));
  return tlv(0x30, Buffer.concat([
    encodeInt(version),
    encodeString(community),
    pdu,
  ]));
}

export function decodeSnmpResponse(buffer) {
  const msg = decodeTlv(buffer, 0);
  let off = msg.start;
  const version = decodeTlv(buffer, off); off = version.end;
  const community = decodeTlv(buffer, off); off = community.end;
  const pdu = decodeTlv(buffer, off);
  let p = pdu.start;
  const requestId = decodeTlv(buffer, p); p = requestId.end;
  const errorStatus = decodeTlv(buffer, p); p = errorStatus.end;
  const errorIndex = decodeTlv(buffer, p); p = errorIndex.end;
  const varbindList = decodeTlv(buffer, p);
  p = varbindList.start;
  const varbinds = [];
  while (p < varbindList.end) {
    const vb = decodeTlv(buffer, p);
    let inner = vb.start;
    const oid = decodeTlv(buffer, inner); inner = oid.end;
    const value = decodeTlv(buffer, inner);
    varbinds.push({ oid: decodeOid(oid.value), value: decodeValue(value), type: value.type });
    p = vb.end;
  }
  return {
    version: decodeInt(version.value),
    community: community.value.toString('utf8'),
    requestId: decodeInt(requestId.value),
    errorStatus: decodeInt(errorStatus.value),
    errorIndex: decodeInt(errorIndex.value),
    varbinds,
  };
}

function snmpV2cRequest({ host, port = 161, community = 'public', oids = [], pduType = 0xa0, timeoutMs = 2000 }) {
  const requestId = Math.floor(Math.random() * 2147483647);
  const packet = encodeSnmpPdu({ pduType, requestId, community, oids });
  const sock = dgram.createSocket('udp4');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { sock.close(); reject(new Error('SNMP timeout')); }, timeoutMs);
    sock.once('message', (msg) => {
      clearTimeout(timer);
      sock.close();
      try {
        const resp = decodeSnmpResponse(msg);
        if (resp.requestId !== requestId) return reject(new Error('SNMP request-id mismatch'));
        if (resp.errorStatus !== 0) return reject(new Error(`SNMP error ${resp.errorStatus}`));
        resolve(resp);
      } catch (err) { reject(err); }
    });
    sock.once('error', (err) => { clearTimeout(timer); sock.close(); reject(err); });
    sock.send(packet, port, host);
  });
}

function parseSnmpGetOutput(stdout) {
  // Typical: iso.3.6.1.2.1.1.1.0 = STRING: "..."  or = INTEGER: 123
  const lines = String(stdout).trim().split(/\r?\n/).filter(Boolean);
  const varbinds = [];
  for (const line of lines) {
    const m = line.match(/^([^\s=]+)\s*=\s*([A-Za-z0-9-]+):\s*(.*)$/) || line.match(/^([^\s=]+)\s*=\s*(.*)$/);
    if (!m) { varbinds.push({ oid: '', value: line, type: 0x04 }); continue; }
    const oidRaw = m[1].replace(/^iso/, '1');
    const rawVal = (m[3] ?? m[2] ?? '').trim().replace(/^"|"$/g, '');
    const num = Number(rawVal);
    varbinds.push({ oid: oidRaw, value: Number.isFinite(num) && rawVal !== '' && /^-?\d+(\.\d+)?$/.test(rawVal) ? num : rawVal, type: 0x04 });
  }
  return { varbinds };
}

function snmpV3Request({ host, port = 161, oids = [], timeoutMs = 2000, v3 = {} }) {
  // Uses system snmpget (net-snmp). This provides real SNMPv3 support where available.
  const bin = process.env.SNMPGET_PATH || 'snmpget';
  const user = v3.username || 'snmpuser';
  const level = v3.securityLevel || 'authPriv'; // noAuthNoPriv|authNoPriv|authPriv
  const authProto = v3.authProtocol || 'SHA';
  const privProto = v3.privProtocol || 'AES';
  const authPass = v3.authPassword || '';
  const privPass = v3.privPassword || '';
  const args = ['-v3', '-l', level, '-u', user, '-t', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '-r', '0'];
  if (level !== 'noAuthNoPriv') args.push('-a', authProto, '-A', authPass);
  if (level === 'authPriv') args.push('-x', privProto, '-X', privPass);
  args.push(`${host}:${port}`, ...oids);
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs + 1000, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr?.trim() || err.message || 'snmpget failed'));
      resolve(parseSnmpGetOutput(stdout));
    });
  });
}

export function snmpRequest(opts) {
  const version = Number(opts.version ?? 1); // 0=v1,1=v2c,3=v3
  if (version === 3) return snmpV3Request(opts);
  return snmpV2cRequest(opts);
}

export const snmpGet = (opts) => snmpRequest({ ...opts, pduType: 0xa0 });
export const snmpGetNext = (opts) => snmpRequest({ ...opts, pduType: 0xa1 });
