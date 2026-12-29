import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertCircle, Network, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, dateTime } from '../api';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

const blank = { name: '', host: '', kind: 'router', check_type: 'tcp', check_port: 80,
  interval_sec: 60, timeout_ms: 1500, latency_warn_ms: 150, loss_warn_pct: 10 };

export default function NetworkMonitor() {
  const toast = useToast();
  const [tab, setTab] = useState<'targets' | 'topology' | 'incidents'>('targets');
  const [summary, setSummary] = useState<any>(null);
  const [topology, setTopology] = useState<any>(null);
  const [incidents, setIncidents] = useState<any[]>([]);
  const [samples, setSamples] = useState<any[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState<any>(blank);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, t, i] = await Promise.all([
        api<any>('/monitor/summary'), api<any>('/monitor/topology'), api<any>('/monitor/incidents'),
      ]);
      setSummary(s); setTopology(t); setIncidents(i.data);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!selected) return;
    api<any>(`/monitor/targets/${selected}/samples?limit=60`).then((r) => setSamples(r.data.slice().reverse())).catch(() => {});
  }, [selected, summary?.samples_24h]);

  const run = async (fn: () => Promise<any>, ok: string) => {
    try { const r = await fn(); if (ok) toast(ok); load(); return r; }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const save = async () => {
    await run(() => api('/monitor/targets', { method: 'POST', body: form }), 'Monitor target added');
    setModal(false); setForm(blank);
  };

  const nodes = topology?.nodes || [];
  const links = topology?.links || [];
  // Layered layout by node type
  const layers: Record<string, number> = { core: 0, 'olt-huawei': 1, 'olt-zte': 1, 'olt-vsol': 1, router: 1, mikrotik: 1, nas: 2, olt: 1, wan: 0, server: 2, branch: 3 };
  const grouped: Record<number, any[]> = {};
  for (const n of nodes) { const l = layers[n.type] ?? 2; (grouped[l] ||= []).push(n); }
  const pos: Record<string, { x: number; y: number }> = {};
  Object.keys(grouped).map(Number).sort((a, b) => a - b).forEach((layer, col) => {
    const arr = grouped[layer];
    arr.forEach((n, idx) => {
      pos[n.id] = { x: 90 + col * 190, y: 60 + idx * Math.max(52, 340 / Math.max(1, arr.length)) };
    });
  });
  const statusColor = (s: string) => s === 'up' || s === 'online' || s === 'active' ? '#10b981' : s === 'down' || s === 'offline' ? '#ef4444' : s === 'degraded' ? '#f59e0b' : '#94a3b8';

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Network Monitoring & Topology</h1>
        <p className="page-desc">Active TCP/HTTP/ICMP probes, latency & loss trends, outage incidents and live topology map.</p></div>
      <div className="spacer" />
      <button className="btn" disabled={running} onClick={async () => {
        setRunning(true);
        const r = await run(() => api<any>('/monitor/run', { method: 'POST' }), '');
        if (r) toast(`Checked ${r.checked ?? 0} targets`);
        setRunning(false);
      }}><RefreshCw size={15} /> {running ? 'Probing…' : 'Run Probe Cycle'}</button>
      <button className="btn btn-primary" onClick={() => { setForm(blank); setModal(true); }}><Plus size={15} /> Add Target</button>
    </div>

    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      <div className="card kpi"><div className="kpi-label">Targets Up</div><div className="kpi-value" style={{ color: 'var(--success)' }}>{summary?.status?.up ?? 0}</div></div>
      <div className="card kpi"><div className="kpi-label">Degraded</div><div className="kpi-value" style={{ color: 'var(--warning)' }}>{summary?.status?.degraded ?? 0}</div></div>
      <div className="card kpi"><div className="kpi-label">Down</div><div className="kpi-value" style={{ color: 'var(--danger)' }}>{summary?.status?.down ?? 0}</div></div>
      <div className="card kpi"><div className="kpi-label">Open Incidents</div><div className="kpi-value">{summary?.open_incidents ?? 0}</div><div className="kpi-foot">Avg latency {Number(summary?.avg_latency_ms || 0).toFixed(1)} ms</div></div>
    </div>

    <div className="tabs">
      {(['targets', 'topology', 'incidents'] as const).map((t) => <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
        {t === 'targets' ? 'Monitor Targets' : t === 'topology' ? 'Topology Map' : `Incidents (${incidents.length})`}
      </button>)}
    </div>

    {tab === 'targets' && <div className="grid grid-2">
      <div className="card" style={{ alignSelf: 'start' }}><div className="card-header"><div className="card-title"><Activity size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Targets</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Check</th><th>Latency</th><th>Loss</th><th>Status</th><th></th></tr></thead>
          <tbody>{(summary?.targets || []).map((t: any) => <tr key={t.id} style={{ cursor: 'pointer', background: selected === t.id ? 'var(--primary-soft)' : undefined }} onClick={() => setSelected(t.id)}>
            <td><div className="cell-strong">{t.name}</div><div className="cell-sub mono">{t.host}{t.check_type !== 'icmp' ? `:${t.check_port}` : ''}</div></td>
            <td className="cell-sub">{t.check_type}</td>
            <td className="mono">{t.last_latency_ms != null ? `${t.last_latency_ms} ms` : '—'}</td>
            <td className="mono">{t.last_loss_pct != null ? `${t.last_loss_pct}%` : '—'}</td>
            <td><Badge value={t.status === 'up' ? 'active' : t.status === 'down' ? 'suspended' : t.status === 'degraded' ? 'pending' : 'neutral'} /></td>
            <td><div className="row" style={{ gap: 3 }}>
              <button className="btn btn-sm" onClick={(e) => { e.stopPropagation(); run(() => api(`/monitor/targets/${t.id}/check`, { method: 'POST' }), `Probed ${t.name}`); }}>Check</button>
              <button className="btn btn-sm btn-ghost" onClick={(e) => { e.stopPropagation(); window.confirm('Delete target?') && run(() => api(`/monitor/targets/${t.id}`, { method: 'DELETE' }), 'Target deleted'); }}><Trash2 size={13} /></button>
            </div></td>
          </tr>)}
          {!summary?.targets?.length && <tr><td colSpan={6}><Empty text="Add a host to start monitoring" /></td></tr>}</tbody>
        </table></div>
      </div>
      <div className="card" style={{ alignSelf: 'start' }}><div className="card-header"><div className="card-title">Latency History</div>
        <div className="card-subtitle">{selected ? `Target #${selected}` : 'Select a target to view samples'}</div></div>
        <div className="card-body" style={{ height: 290 }}>
          {samples.length ? <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={samples} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="checked_at" tickFormatter={(v) => String(v).slice(11, 19)} tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} unit="ms" />
              <Tooltip contentStyle={{ borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--border)' }} />
              <Area type="monotone" dataKey="latency_ms" name="Latency (ms)" stroke="#6366f1" fill="#6366f1" fillOpacity={0.15} />
            </AreaChart>
          </ResponsiveContainer> : <Empty text="No probe samples yet — run a probe cycle" />}
        </div>
      </div>
    </div>}

    {tab === 'topology' && <div className="card"><div className="card-header"><div className="card-title"><Network size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Network Topology</div>
      <div className="card-subtitle">Auto-assembled from monitor targets, NAS, routers and OLTs</div></div>
      <div className="card-body" style={{ overflowX: 'auto' }}>
        <svg width="100%" height="430" viewBox="0 0 760 430" style={{ minWidth: 680 }}>
          {links.map((l: any, i: number) => {
            const a = pos[l.from], b = pos[l.to];
            if (!a || !b) return null;
            return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={l.status === 'down' ? '#ef4444' : '#94a3b8'} strokeWidth={l.status === 'down' ? 2.5 : 1.5} strokeDasharray={l.link_type === 'parent' ? '5 4' : undefined} />;
          })}
          {nodes.map((n: any) => {
            const p = pos[n.id]; if (!p) return null;
            return <g key={n.id}>
              <rect x={p.x - 72} y={p.y - 20} width={144} height={40} rx={8}
                fill="var(--surface)" stroke={statusColor(n.status)} strokeWidth={2} />
              <circle cx={p.x - 58} cy={p.y} r={5} fill={statusColor(n.status)} />
              <text x={p.x - 46} y={p.y - 2} fontSize={11} fontWeight={700} fill="var(--text)">{String(n.label).slice(0, 18)}</text>
              <text x={p.x - 46} y={p.y + 12} fontSize={9} fill="var(--text-muted)">{n.type} · {String(n.host || '').slice(0, 16)}</text>
            </g>;
          })}
          {!nodes.length && <text x={380} y={210} textAnchor="middle" fill="var(--text-muted)" fontSize={14}>No topology nodes yet</text>}
        </svg>
      </div>
    </div>}

    {tab === 'incidents' && <div className="card"><div className="card-header"><div className="card-title"><AlertCircle size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Outage & Recovery Incidents</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Started</th><th>Title</th><th>Target</th><th>Severity</th><th>Cause</th><th>Status</th><th></th></tr></thead>
        <tbody>{incidents.map((i) => <tr key={i.id}>
          <td className="cell-sub">{dateTime(i.started_at)}</td><td className="cell-strong">{i.title}</td>
          <td className="cell-sub">{i.target_name || '—'}</td><td><Badge value={i.severity === 'critical' ? 'suspended' : 'pending'} /></td>
          <td className="cell-sub">{i.cause || '—'}</td><td><Badge value={i.status === 'resolved' ? 'active' : 'open'} /></td>
          <td>{i.status !== 'resolved' && <button className="btn btn-sm" onClick={() => run(() => api(`/monitor/incidents/${i.id}/resolve`, { method: 'POST' }), 'Incident resolved')}>Resolve</button>}</td>
        </tr>)}
        {!incidents.length && <tr><td colSpan={7}><Empty text="No incidents recorded" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {modal && <Modal title="Add Monitor Target" onClose={() => setModal(false)} footer={
      <><button className="btn" onClick={() => setModal(false)}>Cancel</button><button className="btn btn-primary" onClick={save}>Add Target</button></>
    }><div className="form-grid">
      <Field label="Name *"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Core Gateway" /></Field>
      <Field label="Host / IP *"><input value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} placeholder="192.0.2.1" /></Field>
      <Field label="Kind"><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
        {['core', 'router', 'olt', 'wan', 'server', 'branch'].map((k) => <option key={k} value={k}>{k}</option>)}
      </select></Field>
      <Field label="Check Type"><select value={form.check_type} onChange={(e) => setForm({ ...form, check_type: e.target.value })}>
        {['tcp', 'http', 'https', 'icmp'].map((k) => <option key={k} value={k}>{k.toUpperCase()}</option>)}
      </select></Field>
      <Field label="Port"><input type="number" value={form.check_port} onChange={(e) => setForm({ ...form, check_port: Number(e.target.value) })} /></Field>
      <Field label="Latency Warning (ms)"><input type="number" value={form.latency_warn_ms} onChange={(e) => setForm({ ...form, latency_warn_ms: Number(e.target.value) })} /></Field>
    </div></Modal>}
  </>;
}
