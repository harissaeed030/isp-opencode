import React, { useCallback, useEffect, useState } from 'react';
import { Copy, Download, Play, Power, Plus, Radio, Search, Wifi } from 'lucide-react';
import { api, dateTime, download, duration, gb, num, shortDate, titleCase } from '../api';
import type { NasDevice, Paged, Session, Subscriber } from '../types';
import { Badge, Confirm, Empty, Field, Modal, Pagination, useToast } from '../components/ui';

const blank = { name: '', short_name: '', ip_address: '', vendor: 'MikroTik', model: '', type: 'bras',
  radius_secret: 'northstar-radius-secret', coa_port: '3799', location: '', status: 'active' };

export default function Network({ mode, user }: { mode: 'nas' | 'sessions' | 'radius'; user?: { role?: string } }) {
  const toast = useToast();
  const isAdmin = ['admin', 'super_admin'].includes(user?.role || '');
  const [nas, setNas] = useState<NasDevice[]>([]);
  const [sessions, setSessions] = useState<(Paged<Session> & { total_gb: number }) | null>(null);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [showNas, setShowNas] = useState(false);
  const [editing, setEditing] = useState<NasDevice | null>(null);
  const [form, setForm] = useState<any>(blank);
  const [delNas, setDelNas] = useState<NasDevice | null>(null);
  const [simulate, setSimulate] = useState(false);
  const [simSub, setSimSub] = useState('');
  const [subs, setSubs] = useState<Subscriber[]>([]);
  const [radiusStatus, setRadiusStatus] = useState<any>(null);
  const [configs, setConfigs] = useState<{ clients: string; users: string } | null>(null);
  const [configTab, setConfigTab] = useState<'clients' | 'users'>('clients');
  const [radiusLog, setRadiusLog] = useState<any[]>([]);

  const load = useCallback(async () => {
    if (mode === 'nas') setNas((await api<{ data: NasDevice[] }>('/network/nas')).data);
    if (mode === 'sessions') {
      const q = new URLSearchParams({ page: String(page), limit: '20' });
      if (status) q.set('status', status);
      if (search) q.set('search', search);
      setSessions(await api(`/network/sessions?${q}`));
    }
    if (mode === 'radius') {
      const [rs, clients, users, ev] = await Promise.allSettled([
        api('/network/radius/status'),
        api<string>('/network/radius/config/clients.conf'),
        api<string>('/network/radius/config/users'),
        api<{ data: any[] }>('/network/radius/events'),
      ]);
      if (rs.status === 'fulfilled') setRadiusStatus(rs.value);
      if (clients.status === 'fulfilled' && users.status === 'fulfilled') {
        setConfigs({ clients: clients.value, users: users.value });
      } else {
        setConfigs(null);
      }
      if (ev.status === 'fulfilled') setRadiusLog(ev.value.data);
    }
  }, [mode, page, status, search]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (mode !== 'radius') return;
    const timer = setInterval(() => {
      api<{ data: any[] }>('/network/radius/events').then((r) => setRadiusLog(r.data)).catch(() => {});
    }, 5000);
    return () => clearInterval(timer);
  }, [mode]);
  useEffect(() => { api<{ data: Subscriber[] }>('/subscribers?status=active&limit=200').then((r) => setSubs(r.data)); }, []);

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));
  const openNew = () => { setEditing(null); setForm(blank); setShowNas(true); };
  const openEdit = (n: NasDevice) => { setEditing(n); setForm({ ...n, radius_secret: '', coa_port: String(n.coa_port) }); setShowNas(true); };

  const saveNas = async () => {
    try {
      const body: any = { ...form, coa_port: Number(form.coa_port) || 3799 };
      // Editing without typing a new shared secret keeps the stored one.
      if (editing && !String(body.radius_secret || '').trim()) delete body.radius_secret;
      if (editing) await api(`/network/nas/${editing.id}`, { method: 'PUT', body });
      else await api('/network/nas', { method: 'POST', body });
      toast(editing ? 'NAS device updated' : 'NAS device added'); setShowNas(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const disconnect = async (s: Session) => {
    try { await api(`/network/sessions/${s.id}/disconnect`, { method: 'POST' }); toast(`Disconnected ${s.username}`); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const startSim = async () => {
    try { await api('/network/sessions/simulate', { method: 'POST', body: { subscriber_id: Number(simSub) } });
      toast('Simulated session started'); setSimulate(false); setSimSub(''); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  if (mode === 'nas') return <>
    <div className="page-header">
      <div><h1 className="page-title">NAS Devices</h1><p className="page-desc">Network access servers, OLTs and RADIUS client registration.</p></div>
      <div className="spacer" />{isAdmin && <button className="btn btn-primary" onClick={openNew}><Plus size={15} /> Add NAS</button>}
    </div>
    <div className="card">
      <div className="table-wrap"><table>
        <thead><tr><th>Device</th><th>IP Address</th><th>Type / Vendor</th><th>Location</th><th>Subscribers</th><th>Active Sessions</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
        <tbody>{nas.map((n) => <tr key={n.id}>
          <td><div className="cell-strong">{n.name}</div><div className="mono cell-sub">{n.short_name}</div></td>
          <td className="mono">{n.ip_address}</td>
          <td><div className="cell-strong">{titleCase(n.type)}</div><div className="cell-sub">{n.vendor} {n.model}</div></td>
          <td className="cell-sub">{n.location || '—'}</td>
          <td className="tabular">{num(n.subscriber_count)}</td>
          <td className="tabular"><span className="badge badge-info">{num(n.active_sessions)}</span></td>
          <td><Badge value={n.status} /><div className="cell-sub">{n.last_seen_at ? `Seen ${dateTime(n.last_seen_at)}` : 'Never'}</div></td>
          <td className="text-right">
            {isAdmin && <>
              <button className="btn btn-sm btn-ghost" onClick={() => openEdit(n)}>Edit</button>
              <button className="btn btn-sm btn-ghost" onClick={() => setDelNas(n)}>Delete</button>
            </>}
          </td>
        </tr>)}
        {!nas.length && <tr><td colSpan={8}><Empty text="No NAS devices registered" /></td></tr>}
        </tbody>
      </table></div>
    </div>
    {showNas && <Modal title={editing ? `Edit ${editing.short_name}` : 'Add NAS Device'} onClose={() => setShowNas(false)} large footer={
      <><button className="btn" onClick={() => setShowNas(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={saveNas}>{editing ? 'Save changes' : 'Add device'}</button></>
    }>
      <div className="form-grid">
        <Field label="Device Name *"><input required value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Short Name *" hint="Used in clients.conf"><input required value={form.short_name} onChange={(e) => set('short_name', e.target.value)} /></Field>
        <Field label="IP Address *" hint="Source IP of RADIUS requests"><input required value={form.ip_address} onChange={(e) => set('ip_address', e.target.value)} /></Field>
        <Field label="Type"><select value={form.type} onChange={(e) => set('type', e.target.value)}>
          {['bras', 'olt', 'router', 'switch', 'other'].map((t) => <option key={t} value={t}>{t}</option>)}
        </select></Field>
        <Field label="Vendor"><input value={form.vendor} onChange={(e) => set('vendor', e.target.value)} /></Field>
        <Field label="Model"><input value={form.model} onChange={(e) => set('model', e.target.value)} /></Field>
        <Field label={editing ? 'RADIUS Shared Secret (optional)' : 'RADIUS Shared Secret *'} hint={editing ? 'Leave blank to keep the current secret' : undefined}>
          <input required={!editing} autoComplete="new-password" value={form.radius_secret} onChange={(e) => set('radius_secret', e.target.value)} />
        </Field>
        <Field label="CoA / Disconnect Port"><input type="number" value={form.coa_port} onChange={(e) => set('coa_port', e.target.value)} /></Field>
        <Field label="Location"><input value={form.location} onChange={(e) => set('location', e.target.value)} /></Field>
        <Field label="Status"><select value={form.status} onChange={(e) => set('status', e.target.value)}>
          {['active', 'maintenance', 'offline'].map((s) => <option key={s} value={s}>{s}</option>)}
        </select></Field>
      </div>
    </Modal>}
    {delNas && <Confirm title="Delete NAS device?" message={`Remove ${delNas.name}? Authentication requests from ${delNas.ip_address} will be rejected.`}
      onConfirm={async () => { await api(`/network/nas/${delNas.id}`, { method: 'DELETE' }); toast('NAS deleted'); setDelNas(null); load(); }}
      onClose={() => setDelNas(null)} />}
  </>;

  if (mode === 'sessions') return <>
    <div className="page-header">
      <div><h1 className="page-title">RADIUS Sessions</h1><p className="page-desc">Live PPPoE connections and historical accounting records.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/network/sessions/export.csv', 'radius-sessions.csv')}><Download size={15} /> Export CSV</button>
      <button className="btn btn-primary" onClick={() => setSimulate(true)}><Play size={15} /> Simulate Session</button>
    </div>
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
            <input style={{ paddingLeft: 34 }} placeholder="Search username, IP, session…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All sessions</option><option value="active">Active</option><option value="stopped">Stopped</option>
          </select>
          <span className="spacer" />
          <span className="badge badge-info">{num(sessions?.total)} sessions · {sessions?.total_gb || 0} GB</span>
        </div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Subscriber</th><th>Session ID</th><th>NAS / IP</th><th>Started</th><th>Duration</th><th className="text-right">Download</th><th className="text-right">Upload</th><th>Status</th><th></th></tr></thead>
        <tbody>{sessions?.data.map((s) => <tr key={s.id}>
          <td><div className="cell-strong">{s.full_name || s.username}</div><div className="cell-sub mono">{s.username} {s.account_no ? `· ${s.account_no}` : ''}</div></td>
          <td className="mono cell-sub">{s.session_id}</td>
          <td><div className="cell-strong">{s.nas_short_name || '—'}</div><div className="mono cell-sub">{s.framed_ip_address || '—'}</div></td>
          <td className="cell-sub">{dateTime(s.start_time)}</td>
          <td className="tabular">{duration(s.duration_sec)}</td>
          <td className="text-right tabular">{gb(s.output_octets)}</td>
          <td className="text-right tabular">{gb(s.input_octets)}</td>
          <td><Badge value={s.status} />{s.terminate_cause && <div className="cell-sub">{s.terminate_cause}</div>}</td>
          <td className="text-right">{s.status === 'active' && <button className="btn btn-sm btn-ghost" title="Disconnect" onClick={() => disconnect(s)}><Power size={14} /></button>}</td>
        </tr>)}
        {sessions && !sessions.data.length && <tr><td colSpan={9}><Empty text="No sessions found" /></td></tr>}
        </tbody>
      </table></div>
      {sessions && <Pagination page={sessions.page} pages={sessions.pages} total={sessions.total} limit={sessions.limit} onChange={setPage} />}
    </div>
    {simulate && <Modal title="Simulate RADIUS Session" onClose={() => setSimulate(false)} footer={
      <><button className="btn" onClick={() => setSimulate(false)}>Cancel</button>
        <button className="btn btn-primary" disabled={!simSub} onClick={startSim}>Start session</button></>
    }>
      <Field label="Active Subscriber"><select value={simSub} onChange={(e) => setSimSub(e.target.value)}>
        <option value="">Choose subscriber…</option>
        {subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} — {s.full_name} ({s.pppoe_username})</option>)}
      </select></Field>
      <p className="hint">Creates a live accounting session with sample traffic for testing and demos.</p>
    </Modal>}
  </>;

  return <>
    <div className="page-header">
      <div><h1 className="page-title">RADIUS Configuration</h1><p className="page-desc">Built-in RFC 2865 / 2864 server status and FreeRADIUS configuration exports.</p></div>
    </div>
    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      {[
        ['Server', radiusStatus?.enabled ? 'Enabled' : 'Disabled', radiusStatus?.enabled ? 'success' : 'danger', <Radio size={18} />],
        ['Auth Port', String(radiusStatus?.auth_port || 1812), 'info', <Wifi size={18} />],
        ['Acct Port', String(radiusStatus?.acct_port || 1813), 'info', <Wifi size={18} />],
        ['Active Sessions', num(radiusStatus?.active_sessions), 'primary', <Radio size={18} />],
      ].map(([label, value, tone, icon]: any[]) => <div key={label} className="card kpi">
        <div className="kpi-label">{label}</div><div className="kpi-value">{value}</div>
        <div className="kpi-icon" style={{ background: 'var(--primary-soft)', color: 'var(--primary)' }}>{icon}</div>
      </div>)}
    </div>
    {configs ? <div className="card">
      <div className="card-header">
        <div className="tabs" style={{ marginBottom: 0, borderBottom: 0 }}>
          <button className={`tab ${configTab === 'clients' ? 'active' : ''}`} onClick={() => setConfigTab('clients')}>clients.conf</button>
          <button className={`tab ${configTab === 'users' ? 'active' : ''}`} onClick={() => setConfigTab('users')}>users</button>
        </div>
        <div className="spacer" />
        <button className="btn btn-sm" onClick={() => {
          navigator.clipboard?.writeText(configs?.[configTab] || ''); toast('Copied to clipboard');
        }}><Copy size={14} /> Copy</button>
        <button className="btn btn-sm btn-primary" onClick={() => download(`/network/radius/config/${configTab === 'clients' ? 'clients.conf' : 'users'}`, configTab === 'clients' ? 'clients.conf' : 'users')}>
          <Download size={14} /> Download
        </button>
      </div>
      <pre className="mono" style={{ margin: 0, padding: 20, overflow: 'auto', maxHeight: 420, fontSize: 12, lineHeight: 1.65, color: 'var(--text)' }}>
        {configs[configTab]}
      </pre>
    </div> : <div className="card"><div className="card-body cell-sub">RADIUS configuration exports (including shared secrets) require an administrator or super admin role.</div></div>}
    <div className="card" style={{ marginTop: 18 }}>
      <div className="card-header"><div className="card-title">Live RADIUS Event Feed</div><div className="spacer" />
        <span className="badge badge-info">Auto-refresh 5s</span></div>
      <div className="table-wrap" style={{ maxHeight: 320, overflow: 'auto' }}><table>
        <thead><tr><th>Time</th><th>Event</th><th>Username</th><th>NAS</th><th>Source IP</th><th>Details</th></tr></thead>
        <tbody>{radiusLog.map((e, i) => <tr key={`${e.at}-${i}`}>
          <td className="cell-sub mono">{dateTime(e.at)}</td>
          <td><Badge value={e.type} label={e.type.replace(/_/g, ' ')} /></td>
          <td className="mono cell-strong">{e.username || '—'}</td>
          <td className="cell-sub">{e.nas_id ?? '—'}</td>
          <td className="mono cell-sub">{e.ip || '—'}</td>
          <td className="cell-sub">{e.reason || ''}</td>
        </tr>)}
        {!radiusLog.length && <tr><td colSpan={6}><Empty text="No RADIUS events yet — send an Access-Request to port 1812 or run corepack pnpm radius:test" /></td></tr>}</tbody>
      </table></div>
    </div>
  </>;
}
