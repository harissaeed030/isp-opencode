import net from 'node:net';
import { execFile } from 'node:child_process';
import { decryptSecret } from '../crypto.js';
import { snmpGet } from '../snmp.js';

export const VENDORS = ['huawei', 'zte', 'vsol'];

export const CAPABILITIES = {
  huawei: {
    discover: 'cli', register: true, provision: true, deactivate: true,
    optical_cli: true, optical_snmp: true, protocols: ['telnet', 'ssh'],
    notes: 'Huawei MA5600/MA5800 CLI (display ont info all / ont add). Optical power via CLI or private MIB OIDs configured in settings.',
  },
  zte: {
    discover: 'cli', register: true, provision: true, deactivate: true,
    optical_cli: true, optical_snmp: true, protocols: ['telnet', 'ssh'],
    notes: 'ZTE C300/C600 CLI (show pon onu info / onu add). Optical power via CLI or private MIB OIDs configured in settings.',
  },
  vsol: {
    discover: 'cli', register: true, provision: true, deactivate: true,
    optical_cli: true, optical_snmp: true, protocols: ['telnet'],
    notes: 'VSOL V1600D series CLI (show ont info / ont add) and SNMP read-only optical statistics.',
  },
};

export const COMMANDS = {
  huawei: {
    discover: 'display ont info all',
    optical: (s, p, o) => `display ont optical-info ${s} ${p} ${o}`,
    provision: (s, p, o, sn, desc) => `ont add ${s} ${p} ${o} sn-auth ${sn} omci ont-lineprofile-id 10 ont-srvprofile-id 10 desc "${desc}"`,
    register: (s, p, o, sn) => `ont confirm ${s} ${p} ${o} sn-auth ${sn}`,
    deactivate: (s, p, o) => `ont deactivate ${s} ${p} ${o}`,
  },
  zte: {
    discover: 'show pon onu info',
    optical: (s, p, o) => `show pon onu optical-info ${s} ${p} ${o}`,
    provision: (s, p, o, sn) => `onu add ${s} ${p} ${o} sn ${sn}`,
    register: (s, p, o, sn) => `onu register ${s} ${p} ${o} sn ${sn}`,
    deactivate: (s, p, o) => `onu disable ${s} ${p} ${o}`,
  },
  vsol: {
    discover: 'show ont info',
    optical: (s, p, o) => `show ont optical-info ${s} ${p} ${o}`,
    provision: (s, p, o, sn) => `ont add ${s} ${p} ${o} ${sn}`,
    register: (s, p, o, sn) => `ont bind ${s} ${p} ${o} ${sn}`,
    deactivate: (s, p, o) => `ont disable ${s} ${p} ${o}`,
  },
};

const NUM = '(-?\\d+(?:\\.\\d+)?)';

export function parseOntOutput(vendor, output) {
  const text = String(output || '');
  const rows = [];
  const seen = new Set();
  const add = (row) => {
    const key = `${row.pon_slot}/${row.pon_port}/${row.ont_id}:${row.serial_no}`;
    if (!seen.has(key) && row.serial_no) { seen.add(key); rows.push(row); }
  };

  if (vendor === 'huawei') {
    // Tabular: "0/1/2  SN12345678  online  -19.2  -1.8"
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(\d+)\/(\d+)\/(\d+)\s+([A-Za-z0-9_-]{6,32})\s+(\w+)(?:\s+(-?\d+(?:\.\d+)?))?(?:\s+(-?\d+(?:\.\d+)?))?/);
      if (m) add({ pon_slot: +m[1], pon_port: +m[2], ont_id: +m[3], serial_no: m[4],
        status: m[5].toLowerCase(), rx_power_dbm: m[6] !== undefined ? +m[6] : null,
        tx_power_dbm: m[7] !== undefined ? +m[7] : null });
    }
    // Key-value blocks
    for (const block of text.split(/(?=\s*ONT ID\s*:)/i)) {
      const id = block.match(/ONT ID\s*:\s*(\d+)\/(\d+)\/(\d+)/i);
      const sn = block.match(/(?:SN|Serial)\s*:\s*([A-Za-z0-9_-]{6,32})/i);
      if (!id || !sn) continue;
      const state = block.match(/Run state\s*:\s*(\w+)/i)?.[1]?.toLowerCase() || 'online';
      const rx = block.match(new RegExp(`Rx (?:optical )?power(?:\\(dBm\\))?\\s*:\\s*${NUM}`, 'i'))?.[1];
      const tx = block.match(new RegExp(`Tx (?:optical )?power(?:\\(dBm\\))?\\s*:\\s*${NUM}`, 'i'))?.[1];
      add({ pon_slot: +id[1], pon_port: +id[2], ont_id: +id[3], serial_no: sn[1], status: state,
        rx_power_dbm: rx !== undefined ? +rx : null, tx_power_dbm: tx !== undefined ? +tx : null });
    }
  } else if (vendor === 'zte') {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/(?:pon\s+)?(\d+)[/-](\d+)[/-](\d+)\s+([A-Za-z0-9_-]{6,32})\s+(\w+)/i);
      if (!m) continue;
      const rx = line.match(new RegExp(`Rx(?:Power)?\\s*[:=]?\\s*${NUM}\\s*dBm`, 'i'))?.[1];
      const tx = line.match(new RegExp(`Tx(?:Power)?\\s*[:=]?\\s*${NUM}\\s*dBm`, 'i'))?.[1];
      add({ pon_slot: +m[1], pon_port: +m[2], ont_id: +m[3], serial_no: m[4], status: m[5].toLowerCase(),
        rx_power_dbm: rx !== undefined ? +rx : null, tx_power_dbm: tx !== undefined ? +tx : null });
    }
  } else if (vendor === 'vsol') {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/(\d+)\/(\d+)\/(\d+)\s+([A-Za-z0-9_-]{6,32})\s+(\w+)/i);
      if (!m) continue;
      const rx = line.match(new RegExp(`Rx\\s*[:=]?\\s*${NUM}\\s*dBm`, 'i'))?.[1];
      const tx = line.match(new RegExp(`Tx\\s*[:=]?\\s*${NUM}\\s*dBm`, 'i'))?.[1];
      add({ pon_slot: +m[1], pon_port: +m[2], ont_id: +m[3], serial_no: m[4], status: m[5].toLowerCase(),
        rx_power_dbm: rx !== undefined ? +rx : null, tx_power_dbm: tx !== undefined ? +tx : null });
    }
  }
  return rows;
}

export function parseOpticalOutput(vendor, output) {
  const rows = parseOntOutput(vendor, output);
  if (rows.length) return rows;
  const text = String(output || '');
  const rx = text.match(new RegExp(`Rx[^\\d-]*${NUM}\\s*dBm`, 'i'))?.[1];
  const tx = text.match(new RegExp(`Tx[^\\d-]*${NUM}\\s*dBm`, 'i'))?.[1];
  return rx !== undefined ? [{ rx_power_dbm: +rx, tx_power_dbm: tx !== undefined ? +tx : null }] : [];
}

function stripIac(data) {
  let out = Buffer.alloc(0);
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0xff) {
      i++;
      if (data[i] === 0xfa) { while (i < data.length && !(data[i] === 0xff && data[i + 1] === 0xf0)) i++; i++; }
      else if (data[i] !== undefined) i++; // skip IAC command byte
      continue;
    }
    out = Buffer.concat([out, Buffer.from([data[i]])]);
  }
  return out.toString('utf8');
}

/** Real Telnet CLI transport used by Huawei/ZTE/VSOL OLT adapters. */
export class TelnetTransport {
  constructor({ host, port = 23, username, password, timeoutMs = 8000, prompt = /[>#]\s*$/ }) {
    Object.assign(this, { host, port, username, password, timeoutMs, prompt });
    this.socket = null;
    this.buffer = '';
  }

  _waitFor(pattern, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (pattern.test(this.buffer)) {
          cleanup();
          resolve(this.buffer);
          return true;
        }
        return false;
      };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`OLT prompt timeout (expected ${pattern})`)); }, timeoutMs);
      const onData = (chunk) => { this.buffer += stripIac(chunk); check(); };
      const onClose = () => { cleanup(); reject(new Error('OLT connection closed')); };
      const cleanup = () => { clearTimeout(timer); this.socket?.off('data', onData); this.socket?.off('close', onClose); };
      this.socket.on('data', onData);
      this.socket.once('close', onClose);
      check();
    });
  }

  async connect() {
    this.socket = net.connect({ host: this.host, port: this.port });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('OLT telnet connection timeout')), this.timeoutMs);
      this.socket.once('connect', () => { clearTimeout(timer); resolve(); });
      this.socket.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
    await this._waitFor(/(?:login|username)\s*[:>]/i);
    this.socket.write(`${this.username}\r\n`);
    await this._waitFor(/password\s*[:>]/i);
    this.socket.write(`${this.password}\r\n`);
    await this._waitFor(this.prompt);
    this.buffer = '';
  }

  async run(command) {
    if (!this.socket) await this.connect();
    this.buffer = '';
    this.socket.write(`${command}\r\n`);
    const output = await this._waitFor(this.prompt);
    const lines = output.split(/\r?\n/).filter((l) => !l.trim().startsWith(command));
    return lines.join('\n');
  }

  close() {
    try { this.socket?.end(); } catch {}
    this.socket = null;
  }
}

/** SSH CLI transport using the system `ssh` command (password via sshpass). */
export class SshTransport {
  constructor({ host, port = 22, username, password, timeoutMs = 8000, prompt = /[>#]\s*$/ }) {
    Object.assign(this, { host, port, username, password, timeoutMs, prompt });
  }

  async run(command) {
    const sshpass = process.env.OLT_SSHPASS_PATH || 'sshpass';
    const args = [
      '-p', this.password,
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', `ConnectTimeout=${Math.max(1, Math.ceil(this.timeoutMs / 1000))}`,
      `-P${this.port}`,
      `${this.username}@${this.host}`,
      command,
    ];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('OLT SSH timeout')); }, this.timeoutMs);
      let stdout = '';
      let stderr = '';
      const child = execFile(sshpass, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 }, (err, out, errOut) => {
        clearTimeout(timer);
        if (err) { reject(new Error(errOut || err.message || 'SSH command failed')); return; }
        stdout = out || '';
        stderr = errOut || '';
      });
      child.on('error', (err) => { clearTimeout(timer); reject(new Error(`SSH transport error: ${err.message}`)); });
      // Resolve on process exit (sshpass exits after command completes)
      child.on('exit', () => {
        // Strip the echoed command line from output
        const lines = stdout.split(/\r?\n/).filter((l) => !l.trim().startsWith(command) && l.trim());
        resolve(lines.join('\n'));
      });
    });
  }

  close() { /* sshpass is stateless per command */ }
}

/** Capability-aware OLT adapter. Transport can be injected for tests/mocks. */
export function createOltAdapter(device, transport = null) {
  const vendor = String(device.vendor || '').toLowerCase();
  const caps = CAPABILITIES[vendor];
  if (!caps) throw new Error(`Unsupported OLT vendor: ${device.vendor}`);
  const cmd = COMMANDS[vendor];
  const password = decryptSecret(device.secret_enc);
  const cli = transport || (device.protocol === 'ssh'
    ? new SshTransport({ host: device.host, port: device.port, username: device.username, password, prompt: /[>#]\s*$/ })
    : new TelnetTransport({ host: device.host, port: device.port, username: device.username, password, prompt: /[>#]\s*$/ }));

  const requireCap = (name) => { if (!caps[name]) throw new Error(`${vendor} adapter does not support ${name}`); };

  return {
    vendor,
    capabilities: caps,
    async test() {
      requireCap('discover');
      const out = await cli.run(cmd.discover);
      return { ok: true, discovered: parseOntOutput(vendor, out).length, sample: String(out).slice(0, 500) };
    },
    async discover() {
      requireCap('discover');
      const out = await cli.run(cmd.discover);
      return parseOntOutput(vendor, out);
    },
    async optical({ slot, port, ont_id, serial_no }) {
      if (device.snmp_community && device.optical_oid_template) {
        const oid = device.optical_oid_template.replace(/\{slot\}/g, slot).replace(/\{port\}/g, port).replace(/\{ont\}/g, ont_id);
        const resp = await snmpGet({ host: device.host, port: device.snmp_port || 161,
          community: device.snmp_community, oids: [oid] });
        const raw = Number(resp.varbinds[0]?.value);
        if (Number.isFinite(raw)) {
          const scale = Number(device.optical_scale || 1);
          return { rx_power_dbm: raw / scale, tx_power_dbm: null };
        }
      }
      if (!caps.optical_cli) throw new Error('Optical power is unavailable via CLI for this vendor');
      const out = await cli.run(cmd.optical(slot, port, ont_id));
      return parseOpticalOutput(vendor, out)[0] || {};
    },
    async provision(onu, subscriber) {
      requireCap('provision');
      const desc = subscriber ? `${subscriber.account_no}-${subscriber.full_name}`.replace(/["\r\n]/g, '') : onu.serial_no;
      return cli.run(cmd.provision(onu.pon_slot, onu.pon_port, onu.ont_id, onu.serial_no, desc));
    },
    async register(onu) {
      requireCap('register');
      return cli.run(cmd.register(onu.pon_slot, onu.pon_port, onu.ont_id, onu.serial_no));
    },
    async deactivate(onu) {
      requireCap('deactivate');
      return cli.run(cmd.deactivate(onu.pon_slot, onu.pon_port, onu.ont_id));
    },
    close() { cli.close?.(); },
  };
}
