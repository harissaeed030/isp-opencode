import React, { useCallback, useEffect, useState } from 'react';
import { Activity, Database, Plus, Radio, RefreshCw, Router, Save, Trash2, Zap } from 'lucide-react';
import { api, dateTime } from '../api';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

const blank = { name: '', host: '', api_port: 8728, username: 'admin', password: '', use_tls: false, nas_id: '' };
export default function MikroTik() {
  const toast = useToast();
  const [tab, setTab] = useState<'routers' | 'logs' | 'backups'>('routers');
  const [routers, setRouters] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  const [subs, setSubs] = useState<any[]>([]);
  const [nas, setNas] = useState<any[]>([]);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState<any>(blank);
  const [actionSub, setActionSub] = useState<any>(null);
  const [actionRouter, setActionRouter] = useState('');
  const [health, setHealth] = useState<Record<number, any>>({});
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, l, b, s, n] = await Promise.all([
        api<any>('/mikrotik/routers'), api<any>('/mikrotik/logs?limit=80'),
        api<any>('/mikrotik/backups'), api<any>('/subscribers?limit=500'), api<any>('/network/nas'),
      ]);
      setRouters(r.data); setLogs(l.data); setBackups(b.data); setSubs(s.data); setNas(n.data);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<any>, ok: string) => {
    try { const r = await fn(); toast(ok); load(); return r; }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const save = async () => {
    await run(() => api(form.id ? `/mikrotik/routers/${form.id}` : '/mikrotik/routers', {
      method: form.id ? 'PUT' : 'POST', body: { ...form, nas_id: form.nas_id ? Number(form.nas_id) : null },
    }), form.id ? 'Router updated' : 'Router added');
    setModal(false); setForm(blank);
  };

  const routerAction = (id: number, act: string) => run(async () => {
    setBusy(id);
    const r = await api<any>(`/mikrotik/routers/${id}/${act}`, { method: 'POST' });
    if (act === 'test') toast(r.ok ? `Connected: RouterOS ${r.version}` : `Connection failed: ${r.error}`, r.ok ? 'success' : 'error');
    if (act === 'health') setHealth((h) => ({ ...h, [id]: r }));
    return r;
  }, act === 'sync' ? 'Router synchronized' : act === 'backup' ? 'Configuration backup saved' : 'Action completed').finally(() => setBusy(null));

  const subAction = () => run(() => api(`/mikrotik/subscribers/${actionSub.id}/${actionSub.action}`, {
    method: 'POST', body: actionRouter ? { router_id: Number(actionRouter) } : {},
  }), `${actionSub.action} applied to ${actionSub.pppoe_username}`).then(() => setActionSub(null));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">MikroTik Automation</h1>
        <p className="page-desc">Binary RouterOS API provisioning, PPPoE secrets, bandwidth queues, health checks and encrypted credential storage.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={() => { setForm(blank); setModal(true); }}><Plus size={15} /> Add Router</button>
    </div>

    <div className="tabs">
      {(['routers', 'logs', 'backups'] as const).map((t) => <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
        {t === 'routers' ? `Routers (${routers.length})` : t === 'logs' ? 'Sync Logs' : 'Router Backups'}
      </button>)}
    </div>

    {tab === 'routers' && <>
      <div className="grid grid-4" style={{ marginBottom: 18 }}>
        <div className="card kpi"><div className="kpi-label">Configured Routers</div><div className="kpi-value">{routers.length}</div></div>
        <div className="card kpi"><div className="kpi-label">Online</div><div className="kpi-value" style={{ color: 'var(--success)' }}>{routers.filter((r) => r.status === 'online').length}</div></div>
        <div className="card kpi"><div className="kpi-label">Offline / Unknown</div><div className="kpi-value">{routers.filter((r) => r.status !== 'online').length}</div></div>
        <div className="card kpi"><div className="kpi-label">Provisioning Logs</div><div className="kpi-value">{logs.length}</div></div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title"><Router size={15} style={{ verticalAlign: -3, marginRight: 6 }} />RouterOS Devices</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Endpoint</th><th>Status</th><th>RouterOS / Health</th><th>Last Seen</th><th className="text-right">Actions</th></tr></thead>
          <tbody>{routers.map((r) => <tr key={r.id}>
            <td><div className="cell-strong">{r.name}</div><div className="cell-sub">{r.username} · {r.use_tls ? 'API-SSL (8729)' : `API (${r.api_port})`}</div></td>
            <td className="mono">{r.host}</td>
            <td><Badge value={r.status === 'online' ? 'active' : r.status === 'offline' ? 'suspended' : 'pending'} /></td>
            <td className="cell-sub">{health[r.id]
              ? `v${health[r.id].version} · CPU ${health[r.id].cpu_load}% · Mem ${health[r.id].memory_used}% · ${health[r.id].active_sessions} active`
              : r.last_error ? <span style={{ color: 'var(--danger)' }}>{r.last_error.slice(0, 70)}</span> : (r.version || 'Not checked')}</td>
            <td className="cell-sub">{r.last_seen_at ? dateTime(r.last_seen_at) : '—'}</td>
            <td className="text-right"><div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
              <button className="btn btn-sm" disabled={busy === r.id} onClick={() => routerAction(r.id, 'test')}><Radio size={13} /> Test</button>
              <button className="btn btn-sm" disabled={busy === r.id} onClick={() => routerAction(r.id, 'health')}><Activity size={13} /> Health</button>
              <button className="btn btn-sm" disabled={busy === r.id} onClick={() => routerAction(r.id, 'sync')}><RefreshCw size={13} /> Sync</button>
              <button className="btn btn-sm" disabled={busy === r.id} onClick={() => routerAction(r.id, 'backup')}><Save size={13} /> Backup</button>
              <button className="btn btn-sm btn-ghost" onClick={() => { setForm({ ...r, password: '' }); setModal(true); }}>Edit</button>
              <button className="btn btn-sm btn-ghost" onClick={() => window.confirm('Delete this router?') && run(() => api(`/mikrotik/routers/${r.id}`, { method: 'DELETE' }), 'Router deleted')}><Trash2 size={13} /></button>
            </div></td>
          </tr>)}
          {!routers.length && <tr><td colSpan={6}><Empty text="No MikroTik routers configured — add one to start automating PPPoE provisioning" /></td></tr>}</tbody>
        </table></div>
      </div>

      <div className="card" style={{ marginTop: 18 }}><div className="card-header"><div className="card-title"><Zap size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Subscriber Provisioning</div>
        <div className="card-subtitle">Push PPPoE secrets, profiles and rate queues to a router</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Account</th><th>PPPoE Username</th><th>Status</th><th className="text-right">Provision / Control</th></tr></thead>
          <tbody>{subs.slice(0, 25).map((s) => <tr key={s.id}>
            <td><div className="cell-strong">{s.full_name}</div><div className="cell-sub mono">{s.account_no}</div></td>
            <td className="mono">{s.pppoe_username}</td><td><Badge value={s.status} /></td>
            <td className="text-right"><div className="row" style={{ justifyContent: 'flex-end', gap: 4 }}>
              {['provision', 'suspend', 'activate', 'disconnect'].map((act) => <button key={act} className="btn btn-sm" onClick={() => { setActionSub({ ...s, action: act }); setActionRouter(''); }}>
                {act === 'provision' ? 'Provision' : act === 'disconnect' ? 'Disconnect' : act === 'suspend' ? 'Suspend' : 'Activate'}
              </button>)}
            </div></td>
          </tr>)}</tbody>
        </table></div>
      </div>
    </>}

    {tab === 'logs' && <div className="card"><div className="card-header"><div className="card-title">Router Synchronization & Provisioning Log</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>When</th><th>Router</th><th>Action</th><th>Status</th><th>Subscriber</th><th>Detail</th></tr></thead>
        <tbody>{logs.map((l) => <tr key={l.id}>
          <td className="cell-sub">{dateTime(l.created_at)}</td><td className="cell-strong">#{l.router_id}</td>
          <td className="mono">{l.action}</td><td><Badge value={l.status === 'ok' ? 'active' : 'failed'} /></td>
          <td className="cell-sub">{l.account_no ? `${l.account_no} · ${l.full_name}` : '—'}</td>
          <td className="cell-sub" style={{ maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.detail}</td>
        </tr>)}
        {!logs.length && <tr><td colSpan={6}><Empty text="No router sync activity" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {tab === 'backups' && <div className="card"><div className="card-header"><div className="card-title"><Database size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Saved Router Configuration Snapshots</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Filename</th><th>Router</th><th>Size</th><th>Created</th></tr></thead>
        <tbody>{backups.map((b) => <tr key={b.id}>
          <td className="mono cell-strong">{b.filename}</td><td>#{b.router_id}</td>
          <td className="tabular">{(b.size_bytes / 1024).toFixed(1)} KB</td><td className="cell-sub">{dateTime(b.created_at)}</td>
        </tr>)}
        {!backups.length && <tr><td colSpan={4}><Empty text="No router backups yet" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {modal && <Modal title={form.id ? 'Edit MikroTik Router' : 'Add MikroTik Router'} onClose={() => setModal(false)} footer={
      <><button className="btn" onClick={() => setModal(false)}>Cancel</button><button className="btn btn-primary" onClick={save}><Save size={15} /> Save</button></>
    }><Field label="Name *"><input value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Core PPPoE BRAS" /></Field>
      <Field label="Host / IP *"><input value={form.host || ''} onChange={(e) => setForm({ ...form, host: e.target.value })} placeholder="10.0.0.1" /></Field>
      <div className="form-grid">
        <Field label="API Port"><input type="number" value={form.api_port || 8728} onChange={(e) => setForm({ ...form, api_port: Number(e.target.value) })} /></Field>
        <Field label="Username *"><input value={form.username || ''} onChange={(e) => setForm({ ...form, username: e.target.value })} /></Field>
      </div>
      <Field label={form.id ? 'New Password (leave blank to keep current)' : 'Password *'}><input type="password" value={form.password || ''} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
      <div className="form-grid">
        <Field label="Linked NAS"><select value={form.nas_id || ''} onChange={(e) => setForm({ ...form, nas_id: e.target.value })}>
          <option value="">None</option>{nas.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
        </select></Field>
        <Field label="Transport"><label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8 }}>
          <input type="checkbox" checked={Boolean(form.use_tls)} onChange={(e) => setForm({ ...form, use_tls: e.target.checked, api_port: e.target.checked ? 8729 : 8728 })} /> Use TLS (port 8729)
        </label></Field>
      </div>
      <p className="cell-sub" style={{ margin: 0 }}>Credentials are encrypted at rest with AES-256-GCM and never returned by the API.</p>
    </Modal>}

    {actionSub && <Modal title={`${actionSub.action} — ${actionSub.pppoe_username}`} onClose={() => setActionSub(null)} footer={
      <><button className="btn" onClick={() => setActionSub(null)}>Cancel</button>
        <button className="btn btn-primary" onClick={subAction}>Execute {actionSub.action}</button></>
    }><Field label="Target Router">
      <select value={actionRouter} onChange={(e) => setActionRouter(e.target.value)}>
        <option value="">Auto-select (by NAS / first router)</option>
        {routers.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.host})</option>)}
      </select></Field>
      <p className="cell-sub">This performs a live RouterOS command using the binary API. Provisioning creates/updates the PPPoE secret, profile and simple queue.</p>
    </Modal>}
  </>;
}
