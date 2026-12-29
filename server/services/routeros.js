import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';

export function encodeLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  if (len < 0x4000) return Buffer.from([0x80 | (len >>> 8), len & 0xff]);
  if (len < 0x200000) return Buffer.from([0xc0 | (len >>> 16), (len >>> 8) & 0xff, len & 0xff]);
  return Buffer.from([0xe0 | (len >>> 24), (len >>> 16) & 0xff, (len >>> 8) & 0xff, len & 0xff]);
}

export function encodeSentence(words) {
  const parts = [];
  for (const w of words) {
    const buf = Buffer.from(String(w), 'utf8');
    parts.push(encodeLength(buf.length), buf);
  }
  parts.push(Buffer.from([0])); // end of sentence
  return Buffer.concat(parts);
}

export function decodeLength(buf, offset) {
  const first = buf[offset];
  if (first === undefined) return null;
  if (first < 0x80) return { length: first, next: offset + 1 };
  if (first < 0xc0) return { length: ((first & 0x3f) << 8) | buf[offset + 1], next: offset + 2 };
  if (first < 0xe0) return { length: ((first & 0x1f) << 16) | (buf[offset + 1] << 8) | buf[offset + 2], next: offset + 3 };
  return { length: ((first & 0x0f) << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3], next: offset + 4 };
}

export function decodeSentence(buf) {
  const words = [];
  let offset = 0;
  while (offset < buf.length) {
    const lenInfo = decodeLength(buf, offset);
    if (!lenInfo) break;
    const { length, next } = lenInfo;
    if (length === 0) return { words, consumed: next };
    if (next + length > buf.length) return null; // incomplete frame
    words.push(buf.subarray(next, next + length).toString('utf8'));
    offset = next + length;
  }
  return null;
}

export function parseAttributes(words) {
  const attrs = {};
  for (const w of words) {
    if (w.startsWith('=')) {
      const eq = w.indexOf('=', 1);
      if (eq > 1) attrs[w.slice(1, eq)] = w.slice(eq + 1);
    }
  }
  return attrs;
}

/**
 * RouterOS binary API client (TCP 8728 / TLS 8729).
 * Supports both legacy plaintext login and challenge/MD5 login (RouterOS >= 6.43).
 */
export class RouterOSClient {
  constructor({ host, port = 8728, username, password, useTls = false, timeoutMs = 8000 }) {
    this.host = host;
    this.port = Number(port) || (useTls ? 8729 : 8728);
    this.username = username;
    this.password = password;
    this.useTls = Boolean(useTls);
    this.timeoutMs = timeoutMs;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.loggedIn = false;
  }

  async connect() {
    if (this.socket) return;
    this.socket = await new Promise((resolve, reject) => {
      const sock = this.useTls
        ? tls.connect({ host: this.host, port: this.port, rejectUnauthorized: true })
        : net.connect({ host: this.host, port: this.port });
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('RouterOS connection timeout')); }, this.timeoutMs);
      sock.once('connect', () => { clearTimeout(timer); resolve(sock); });
      sock.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
    this.socket.on('data', (chunk) => { this.buffer = Buffer.concat([this.buffer, chunk]); });
    this.socket.on('error', () => {});
    await this.login();
  }

  _nextSentence(timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('RouterOS response timeout')); }, timeoutMs);
      const onData = () => {
        const frame = decodeSentence(this.buffer);
        if (!frame) return;
        this.buffer = this.buffer.subarray(frame.consumed);
        cleanup();
        resolve(frame.words);
      };
      const onClose = () => { cleanup(); reject(new Error('RouterOS connection closed')); };
      const cleanup = () => {
        clearTimeout(timer);
        this.socket?.off('data', onData);
        this.socket?.off('close', onClose);
      };
      this.socket.on('data', onData);
      this.socket.once('close', onClose);
      onData();
    });
  }

  async command(path, words = [], { timeoutMs = this.timeoutMs } = {}) {
    await this.connect();
    const tag = `isp${crypto.randomBytes(4).toString('hex')}`;
    this.socket.write(encodeSentence([path, ...words, `.tag=${tag}`]));
    const rows = [];
    let done = {};
    while (true) {
      const resp = await this._nextSentence(timeoutMs);
      const status = resp[0];
      const attrs = parseAttributes(resp.slice(1));
      if (status === '!re') rows.push(attrs);
      else if (status === '!done') { done = attrs; break; }
      else if (status === '!trap' || status === '!fatal') {
        throw new Error(attrs.message || `RouterOS command failed (${status})`);
      }
    }
    return { rows, done };
  }

  async login() {
    const { rows } = await this.command('/login');
    const challenge = rows[0]?.ret;
    const words = [`=name=${this.username}`];
    if (challenge) {
      const md5 = crypto.createHash('md5');
      md5.update(Buffer.from(challenge, 'hex'));
      md5.update(this.password, 'utf8');
      words.push(`=password=00${md5.digest('hex')}`, `=ret=${challenge}`);
    } else {
      words.push(`=password=${this.password}`);
    }
    await this.command('/login', words);
    this.loggedIn = true;
  }

  close() {
    try { this.socket?.end(); } catch {}
    try { this.socket?.destroy(); } catch {}
    this.socket = null;
    this.loggedIn = false;
    this.buffer = Buffer.alloc(0);
  }
}
