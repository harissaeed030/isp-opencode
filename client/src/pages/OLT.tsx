import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Cable, Plus, Radar, RefreshCw, Save, Trash2 } from 'lucide-react';
import { api, dateTime } from '../api';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

const blank = { name: '', vendor: 'huawei', model: '', host: '', port: 23, username: 'admin', password: '',
  snmp_community: 'public', snmp_port: 161, optical_oid_template: '', optical_scale: 1 };
export default function OLT() {
  const toast = useToast();
  const [tab, setTab] = useState<'devices' | 'onu' | 'optical' | 'faults'>('devices');
  const [capabilities, setCapabilities] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);
  const [onu, setOnu] = useState<any[]>([]);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [faults, setFaults] = useState<any[]>([]);
  const [subs, setSubs] = useState<any[]>([]);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState<any>(blank);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [c, d, o, a, f, s] = await Promise.all([
        api<any>('/olt/capabilities'), api<any>('/olt/devices'), api<any>('/olt/onu?limit=100'),
        api<any>('/olt/optical-alerts'), api<any>('/olt/faults'), api<any>('/subscribers?limit=500'),
      ]);
      setCapabilities(c.capabilities); setDevices(d.data); setOnu(o.data); setAlerts(a.data); setFaults(f.data); setSubs(s.data);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<any>, ok: string) => {
    try { const r = await fn(); if (ok) toast(ok); load(); return r; }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const save = async () => {
    await run(() => api(form.id ? `/olt/devices/${form.id}` : '/olt/devices', {
      method: form.id ? 'PUT' : 'POST', body: form,
    }), form.id ? 'OLT updated' : 'OLT added');
    setModal(false); setForm(blank);
  };
  const deviceAction = (id: number, act: string) => run(async () => {
    setBusy(id);
    const r = await api<any>(`/olt/devices/${id}/${act}`, { method: 'POST' });
    toast(`${act}: ${act === 'discover' ? `${r.discovered} ONUs discovered` : `${r.polled} polled, ${r.alerts} alerts`}`);
    return r;
  }, '').finally(() => setBusy(null));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Huawei / ZTE / VSOL OLT & ONU</h1>
        <p className="page-desc">Vendor-capability-aware CLI automation, SNMP optical power polling, alerting and fiber fault tracking.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={() => { setForm(blank); setModal(true); }}><Plus size={15} /> Add OLT</button>
    </div>

    <div className="tabs">
      {(['devices', 'onu', 'optical', 'faults'] as const).map((t) => <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
        {t === 'devices' ? `OLT Devices (${devices.length})` : t === 'onu' ? `ONU Inventory (${onu.length})` : t === 'optical' ? `Optical Alerts (${alerts.length})` : `Fiber Faults (${faults.length})`}
      </button>)}
    </div>

    {tab === 'devices' && <>
      <div className="grid grid-3" style={{ marginBottom: 18 }}>
        {Object.entries(capabilities || {}).map(([vendor, cap]: [string, any]) => <div className="card" key={vendor}>
          <div className="card-header"><div className="card-title" style={{ textTransform: 'uppercase' }}>{vendor}</div><Badge value={cap.optical_snmp ? 'active' : 'pending'} label="SNMP + CLI" /></div>
          <div className="card-body"><p className="cell-sub" style={{ margin: '0 0 10px' }}>{cap.notes}</p>
            <div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>{Object.entries(cap).filter(([k]) => !['notes', 'protocols'].includes(k)).map(([k, v]) =>
              <span key={k} className="badge badge-neutral" style={{ fontSize: 10 }}>{k}: {String(v)}</span>)}</div>
          </div>
        </div>)}
      </div>
      <div className="card"><div className="card-header"><div className="card-title"><Cable size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Optical Line Terminals</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Vendor / Model</th><th>Management</th><th>Status</th><th>SNMP</th><th className="text-right">Actions</th></tr></thead>
          <tbody>{devices.map((d) => <tr key={d.id}>
            <td><div className="cell-strong">{d.name}</div><div className="cell-sub">{d.username}</div></td>
            <td>{d.vendor.toUpperCase()} <span className="cell-sub">{d.model}</span></td>
            <td className="mono">{d.host}:{d.port}</td>
            <td><Badge value={d.status === 'online' ? 'active' : d.status === 'offline' ? 'suspended' : 'pending'} /></td>
            <td className="cell-sub">{d.snmp_community ? `v2c · ${d.optical_oid_template || 'CLI fallback'}` : 'CLI only'}</td>
            <td className="text-right"><div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
              <button className="btn btn-sm" disabled={busy === d.id} onClick={() => deviceAction(d.id, 'discover')}><Radar size={13} /> Discover ONUs</button>
              <button className="btn btn-sm" disabled={busy === d.id} onClick={() => deviceAction(d.id, 'poll-optical')}><Activity size={13} /> Poll Optical</button>
              <button className="btn btn-sm btn-ghost" onClick={() => { setForm({ ...d, password: '' }); setModal(true); }}>Edit</button>
              <button className="btn btn-sm btn-ghost" onClick={() => window.confirm('Delete this OLT?') && run(() => api(`/olt/devices/${d.id}`, { method: 'DELETE' }), 'OLT deleted')}><Trash2 size={13} /></button>
            </div></td>
          </tr>)}
          {!devices.length && <tr><td colSpan={6}><Empty text="No OLT devices configured" /></td></tr>}</tbody>
        </table></div>
      </div>
    </>}

    {tab === 'onu' && <div className="card"><div className="card-header"><div className="card-title">ONU / ONT Registry</div><div className="card-subtitle">Discovered units, optical readings and subscriber mapping</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Serial</th><th>OLT</th><th>PON Slot/Port/ID</th><th>Subscriber</th><th>Rx / Tx (dBm)</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
        <tbody>{onu.map((o) => <tr key={o.id}>
          <td className="mono cell-strong">{o.serial_no}</td>
          <td className="cell-sub">{o.olt_name} <span className="mono">({o.olt_vendor})</span></td>
          <td className="mono">{o.pon_slot}/{o.pon_port}/{o.ont_id}</td>
          <td className="cell-sub">{o.account_no ? `${o.account_no} · ${o.subscriber_name}` : 'Unassigned'}</td>
          <td className="mono">{o.rx_power_dbm != null ? o.rx_power_dbm.toFixed(1) : '—'} / {o.tx_power_dbm != null ? o.tx_power_dbm.toFixed(1) : '—'}</td>
          <td><Badge value={o.status === 'provisioned' ? 'active' : o.status === 'deactivated' ? 'expired' : 'pending'} /></td>
          <td className="text-right"><div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
            <button className="btn btn-sm" onClick={() => run(() => api(`/olt/onu/${o.id}/provision`, { method: 'POST', body: { subscriber_id: o.subscriber_id } }), 'ONU provisioned')}>Provision</button>
            <button className="btn btn-sm" onClick={() => {
              const sid = window.prompt('Subscriber ID to map (blank to unassign):', o.subscriber_id ?? '');
              if (sid !== null) run(() => api(`/olt/onu/${o.id}/map`, { method: 'PUT', body: { subscriber_id: sid ? Number(sid) : null } }), 'Mapping updated');
            }}>Map</button>
            <button className="btn btn-sm btn-ghost" onClick={() => run(() => api(`/olt/onu/${o.id}/deactivate`, { method: 'POST' }), 'ONU deactivated')}>Deactivate</button>
          </div></td>
        </tr>)}
        {!onu.length && <tr><td colSpan={7}><Empty text="Run Discover ONUs on an OLT to populate the registry" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {tab === 'optical' && <div className="card"><div className="card-header"><div className="card-title"><AlertTriangle size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Optical Power Alerts</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>When</th><th>ONU</th><th>Kind</th><th>Severity</th><th>Value</th><th>Message</th><th></th></tr></thead>
        <tbody>{alerts.map((a) => <tr key={a.id}>
          <td className="cell-sub">{dateTime(a.created_at)}</td><td className="mono cell-strong">{a.serial_no}</td>
          <td className="mono">{a.kind}</td><td><Badge value={a.severity === 'critical' ? 'suspended' : 'pending'} /></td>
          <td className="mono">{a.value != null ? a.value.toFixed(1) : '—'} dBm</td><td className="cell-sub">{a.message}</td>
          <td>{!a.acknowledged_at && <button className="btn btn-sm" onClick={() => run(() => api(`/olt/optical-alerts/${a.id}/ack`, { method: 'POST' }), 'Alert acknowledged')}>Ack</button>}</td>
        </tr>)}
        {!alerts.length && <tr><td colSpan={7}><Empty text="No optical alerts — signal levels within thresholds" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {tab === 'faults' && <>
      <div className="card" style={{ marginBottom: 18 }}><div className="card-header"><div className="card-title">Log Fiber Fault</div></div>
        <div className="card-body"><div className="form-grid-3" style={{ alignItems: 'end' }}>
          <Field label="Title *"><input id="fault-title" placeholder="Feeder fiber cut — Sector A" /></Field>
          <Field label="Severity"><select id="fault-severity"><option value="major">Major</option><option value="critical">Critical</option><option value="minor">Minor</option></select></Field>
          <button className="btn btn-primary" onClick={() => run(() => api('/olt/faults', { method: 'POST', body: {
            title: (document.getElementById('fault-title') as HTMLInputElement).value,
            severity: (document.getElementById('fault-severity') as HTMLSelectElement).value,
          } }), 'Fiber fault logged')}><Plus size={14} /> Log Fault</button>
        </div></div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title">Fiber Fault Register</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Reported</th><th>Title</th><th>Severity</th><th>Status</th><th>Details</th><th></th></tr></thead>
          <tbody>{faults.map((f) => <tr key={f.id}>
            <td className="cell-sub">{dateTime(f.reported_at)}</td><td className="cell-strong">{f.title}</td>
            <td><Badge value={f.severity === 'critical' ? 'suspended' : 'pending'} /></td>
            <td><Badge value={f.status === 'resolved' ? 'active' : 'open'} /></td>
            <td className="cell-sub">{f.details || '—'}</td>
            <td>{f.status !== 'resolved' && <button className="btn btn-sm" onClick={() => run(() => api(`/olt/faults/${f.id}/resolve`, { method: 'POST' }), 'Fault resolved')}>Resolve</button>}</td>
          </tr>)}
          {!faults.length && <tr><td colSpan={6}><Empty text="No fiber faults reported" /></td></tr>}</tbody>
        </table></div>
      </div>
    </>}

    {modal && <Modal title={form.id ? 'Edit OLT Device' : 'Add OLT Device'} onClose={() => setModal(false)} footer={
      <><button className="btn" onClick={() => setModal(false)}>Cancel</button><button className="btn btn-primary" onClick={save}><Save size={15} /> Save</button></>
    }><div className="form-grid">
      <Field label="Name *"><input value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Gujranwala MA5800" /></Field>
      <Field label="Vendor *"><select value={form.vendor || 'huawei'} onChange={(e) => setForm({ ...form, vendor: e.target.value })}>
        {['huawei', 'zte', 'vsol'].map((v) => <option key={v} value={v}>{v.toUpperCase()}</option>)}
      </select></Field>
      <Field label="Host / IP *"><input value={form.host || ''} onChange={(e) => setForm({ ...form, host: e.target.value })} /></Field>
      <Field label="CLI Port"><input type="number" value={form.port || 23} onChange={(e) => setForm({ ...form, port: Number(e.target.value) })} /></Field>
      <Field label="Username *"><input value={form.username || ''} onChange={(e) => setForm({ ...form, username: e.target.value })} /></Field>
      <Field label={form.id ? 'New Password' : 'Password *'}><input type="password" value={form.password || ''} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
      <Field label="Model"><input value={form.model || ''} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="MA5800-X7" /></Field>
      <Field label="SNMP v2c Community"><input value={form.snmp_community || ''} onChange={(e) => setForm({ ...form, snmp_community: e.target.value })} placeholder="public" /></Field>
      <Field label="Optical OID Template"><input value={form.optical_oid_template || ''} onChange={(e) => setForm({ ...form, optical_oid_template: e.target.value })} placeholder=".1.3.6.1.4.1.2011.6.150.1.1.1.{slot}.{port}.{ont}" /></Field>
      <Field label="Optical Scale"><input type="number" step="0.01" value={form.optical_scale || 1} onChange={(e) => setForm({ ...form, optical_scale: Number(e.target.value) })} /></Field>
    </div>
      <p className="cell-sub" style={{ margin: 0 }}>Vendor command sets differ; capabilities are reported by <span className="mono">/olt/capabilities</span>. Optical polling uses SNMP when an OID template is set and falls back to vendor CLI otherwise.</p>
    </Modal>}
  </>;
}
