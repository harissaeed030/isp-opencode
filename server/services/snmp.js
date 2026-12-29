import dgram from 'node:dgram';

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

export function encodeSnmpPdu({ pduType = 0xa0, requestId, community, oids }) {
  const varbinds = oids.map((oid) => Buffer.concat([encodeOid(oid), tlv(0x05, Buffer.alloc(0))]));
  const pdu = Buffer.concat([
    encodeInt(requestId), encodeInt(0), encodeInt(0),
    tlv(0x30, Buffer.concat(varbinds)),
  ]);
  const msg = Buffer.concat([
    encodeInt(2), encodeString(community), tlv(pduType, pdu),
  ]);
  return tlv(0x30, msg);
}

function readBer(buf, offset) {
  if (offset + 2 > buf.length) throw new Error('Truncated BER element');
  const type = buf[offset];
  let len = buf[offset + 1];
  let start = offset + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || start + n > buf.length) throw new Error('Unsupported BER length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[start + i];
    start += n;
  }
  if (start + len > buf.length) throw new Error('Truncated BER value');
  return { type, value: buf.subarray(start, start + len), next: start + len };
}

function decodeOid(buf) {
  const parts = [];
  if (!buf.length) return '';
  const first = buf[0];
  parts.push(Math.floor(first / 40), first % 40);
  let n = 0;
  for (let i = 1; i < buf.length; i++) {
    n = (n << 7) | (buf[i] & 0x7f);
    if (!(buf[i] & 0x80)) { parts.push(n); n = 0; }
  }
  return parts.join('.');
}

function decodeValue(type, buf) {
  switch (type) {
    case 0x02: case 0x41: case 0x42: case 0x43: case 0x46: {
      let n = 0n;
      for (const b of buf) n = (n << 8n) | BigInt(b);
      return Number(n);
    }
    case 0x04: return buf.toString('utf8');
    case 0x06: return decodeOid(buf);
    case 0x80: return 'noSuchObject';
    case 0x81: return 'noSuchInstance';
    case 0x82: return 'endOfMibView';
    default: return buf.toString('hex');
  }
}

export function decodeSnmpResponse(buf) {
  const outer = readBer(buf, 0);
  if (outer.type !== 0x30) throw new Error('Invalid SNMP message');
  let el = readBer(outer.value, 0);
  if (el.type !== 0x02) throw new Error('Invalid SNMP version');
  el = readBer(outer.value, el.next);
  if (el.type !== 0x04) throw new Error('Invalid SNMP community');
  const community = el.value.toString('utf8');
  el = readBer(outer.value, el.next);
  if ((el.type & 0xf0) !== 0xa0) throw new Error('Invalid SNMP PDU');
  let cur = readBer(el.value, 0);
  if (cur.type !== 0x02) throw new Error('Invalid request-id');
  const requestId = Number(BigInt('0x' + cur.value.toString('hex')));
  cur = readBer(el.value, cur.next);
  const errorStatus = Number(cur.value[0] || 0);
  cur = readBer(el.value, cur.next);
  const errorIndex = Number(cur.value[0] || 0);
  cur = readBer(el.value, cur.next);
  if (cur.type !== 0x30) throw new Error('Invalid varbind list');
  const varbinds = [];
  let vb = readBer(cur.value, 0);
  while (vb) {
    const oidEl = readBer(cur.value, vb.next);
    const valueEl = readBer(cur.value, oidEl.next);
    varbinds.push({ oid: decodeOid(oidEl.value), type: valueEl.type,
      value: decodeValue(valueEl.type, valueEl.value) });
    vb = valueEl.next < cur.value.length ? readBer(cur.value, valueEl.next) : null;
  }
  return { community, requestId, errorStatus, errorIndex, varbinds };
}

export function snmpRequest({ host, port = 161, community = 'public', oids = [], pduType = 0xa0, timeoutMs = 2000 }) {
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

export const snmpGet = (opts) => snmpRequest({ ...opts, pduType: 0xa0 });
export const snmpGetNext = (opts) => snmpRequest({ ...opts, pduType: 0xa1 });
