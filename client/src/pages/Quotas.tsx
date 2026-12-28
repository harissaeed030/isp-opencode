import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, Gauge, Play, Search, ShieldAlert, SlidersHorizontal, Trash2 } from 'lucide-react';
import { api, download, shortDate, titleCase } from '../api';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

type QuotaRow = {
  subscriber_id: number; account_no: string; full_name: string; status: string; plan_name: string; pppoe_username: string;
  cap_gb: number; used_gb: number; down_gb: number; up_gb: number; pct: number; session_count: number;
  state: 'ok' | 'warning' | 'exceeded'; throttled: boolean; override_cap: number | null; override_reason: string;
};
type Summary = { total: number; capped: number; warnings: number; exceeded: number; total_gb: number;
  period: string; warn_pct: number; throttle_mbps: number; fup_enabled: boolean };

const monthNow = () => new Date().toISOString().slice(0, 7);

export default function Quotas() {
  const toast = useToast();
  const [period, setPeriod] = useState(monthNow());
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [data, setData] = useState<QuotaRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [alerts, setAlerts] = useState<any[]>([]);
  const [evalModal, setEvalModal] = useState<any | null>(null);
  const [overrideRow, setOverrideRow] = useState<QuotaRow | null>(null);
  const [oForm, setOForm] = useState({ cap_gb: '', throttled: false, reason: '' });

  const load = useCallback(async () => {
    const q = new URLSearchParams({ period });
    if (status) q.set('status', status);
    if (search) q.set('search', search);
    const r = await api<any>(`/quotas?${q}`);
    setData(r.data); setSummary(r.summary); setAlerts(r.alerts || []);
  }, [period, status, search]);
  useEffect(() => { load(); }, [load]);

  const runEval = async (apply: boolean) => {
    try {
      const r = await api<any>('/quotas/evaluate', { method: 'POST', body: { period, apply } });
      setEvalModal(r);
      if (apply) { toast(`FUP evaluated: ${r.warnings} warnings, ${r.throttles} throttles applied`); load(); }
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const openOverride = (row: QuotaRow) => {
    setOverrideRow(row);
    setOForm({ cap_gb: row.cap_gb ? String(row.cap_gb) : '', throttled: row.throttled, reason: row.override_reason || '' });
  };

  const saveOverride = async () => {
    if (!overrideRow) return;
    try {
      await api(`/quotas/override/${overrideRow.subscriber_id}`, {
        method: 'PUT',
        body: { cap_gb: oForm.cap_gb === '' ? null : Number(oForm.cap_gb), throttled: oForm.throttled, reason: oForm.reason },
      });
      toast('Quota override saved'); setOverrideRow(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const clearOverride = async (row: QuotaRow) => {
    try { await api(`/quotas/override/${row.subscriber_id}`, { method: 'DELETE' }); toast('Override cleared'); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Usage Quotas & Fair Usage Policy</h1>
        <p className="page-desc">Track monthly data consumption, warn heavy users and throttle capped accounts directly via RADIUS Filter-Id.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download(`/quotas/export.csv?period=${period}`, `fup-${period}.csv`)}><Download size={15} /> Export CSV</button>
      <button className="btn" onClick={() => runEval(false)}><Gauge size={15} /> Preview FUP Run</button>
      <button className="btn btn-primary" onClick={() => runEval(true)}><Play size={15} /> Apply FUP Rules</button>
    </div>

    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      <Stat label="Capped Accounts" value={String(summary?.capped ?? 0)} sub={`of ${summary?.total ?? 0} subscribers`} icon={<Gauge size={18} />} />
      <Stat label="Approaching Cap" value={String(summary?.warnings ?? 0)} sub={`≥ ${summary?.warn_pct ?? 80}% used`} icon={<AlertTriangle size={18} />} warn />
      <Stat label="Exceeded / Throttled" value={String(summary?.exceeded ?? 0)} sub={`@ ${summary?.throttle_mbps ?? 2} Mbps`} icon={<ShieldAlert size={18} />} danger />
      <Stat label="Total Usage" value={`${summary?.total_gb ?? 0} GB`} sub={`Billing period ${period}`} icon={<Gauge size={18} />} />
    </div>

    <div className="card">
      <div className="toolbar" style={{ padding: '14px 16px 0' }}>
        <input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ width: 170 }} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All usage states</option>
          <option value="ok">Normal</option><option value="warning">Warning</option><option value="exceeded">Exceeded</option>
        </select>
        <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
          <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
          <input style={{ paddingLeft: 34 }} placeholder="Search account, name, PPPoE…" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <div className="spacer" />
        <span className={`badge ${summary?.fup_enabled ? 'badge-success' : 'badge-neutral'}`}>
          FUP {summary?.fup_enabled ? 'Enabled' : 'Disabled'}
        </span>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Subscriber</th><th>Plan</th><th className="text-right">Cap</th><th style={{ minWidth: 190 }}>Monthly Usage</th>
          <th className="text-right">Down / Up</th><th className="text-right">Sessions</th><th>State</th><th className="text-right">Actions</th></tr></thead>
        <tbody>{data.map((r) => {
          const color = r.state === 'exceeded' ? 'var(--danger)' : r.state === 'warning' ? 'var(--warning)' : 'var(--primary)';
          return <tr key={r.subscriber_id}>
            <td><div className="cell-strong">{r.full_name}</div><div className="cell-sub mono">{r.account_no} · {r.pppoe_username}</div></td>
            <td className="cell-sub">{r.plan_name || '—'}</td>
            <td className="text-right tabular">{r.cap_gb > 0 ? `${r.cap_gb} GB` : 'Unlimited'}</td>
            <td>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4, fontSize: 12 }}>
                <span className="tabular cell-strong">{r.used_gb} GB</span><span className="cell-sub tabular">{r.cap_gb > 0 ? `${r.pct}%` : '—'}</span>
              </div>
              {r.cap_gb > 0 && <div style={{ height: 6, borderRadius: 99, background: 'var(--border)', overflow: 'hidden' }}>
                <div style={{ width: `${Math.min(100, r.pct)}%`, height: '100%', background: color, borderRadius: 99 }} />
              </div>}
            </td>
            <td className="text-right tabular cell-sub">{r.down_gb} / {r.up_gb} GB</td>
            <td className="text-right tabular cell-sub">{r.session_count}</td>
            <td><Badge value={r.throttled ? 'suspended' : r.state === 'exceeded' ? 'overdue' : r.state === 'ok' ? 'active' : 'pending'}
              label={r.throttled ? 'Throttled' : titleCase(r.state)} /></td>
            <td className="text-right">
              <button className="btn btn-sm btn-ghost" title="Override quota" onClick={() => openOverride(r)}><SlidersHorizontal size={14} /></button>
              {r.override_cap !== null && <button className="btn btn-sm btn-ghost" title="Clear override" onClick={() => clearOverride(r)}><Trash2 size={14} /></button>}
            </td>
          </tr>;
        })}
        {!data.length && <tr><td colSpan={8}><Empty text="No subscribers match this filter" /></td></tr>}</tbody>
      </table></div>
    </div>

    {alerts.length > 0 && <div className="card" style={{ marginTop: 18 }}>
      <div className="card-header"><div className="card-title">Recent FUP Alerts ({period})</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Subscriber</th><th>Type</th><th className="text-right">Used</th><th className="text-right">Cap</th><th>Raised</th></tr></thead>
        <tbody>{alerts.slice(0, 15).map((a) => {
          const sub = data.find((r) => r.subscriber_id === a.subscriber_id);
          return <tr key={a.id}>
            <td className="cell-strong">{sub ? `${sub.full_name} (${sub.account_no})` : `#${a.subscriber_id}`}</td>
            <td><Badge value={a.kind === 'quota_exceeded' ? 'overdue' : 'pending'} label={titleCase(a.kind)} /></td>
            <td className="text-right tabular">{a.used_gb} GB</td><td className="text-right tabular">{a.cap_gb} GB</td>
            <td className="cell-sub">{shortDate(a.created_at)}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </div>}

    {evalModal && <Modal title={evalModal.dryRun ? 'FUP Preview (no changes applied)' : 'FUP Rules Applied'}
      onClose={() => setEvalModal(null)} footer={<button className="btn btn-primary" onClick={() => setEvalModal(null)}>Close</button>}>
      <div className="grid grid-3" style={{ marginBottom: 16 }}>
        <Stat label="Scanned" value={String(evalModal.scanned)} sub="Capped accounts" icon={<Gauge size={16} />} />
        <Stat label="Warnings" value={String(evalModal.warnings)} sub={`≥ ${summary?.warn_pct ?? 80}%`} icon={<AlertTriangle size={16} />} warn />
        <Stat label="Throttles" value={String(evalModal.throttles)} sub="100% cap reached" icon={<ShieldAlert size={16} />} danger />
      </div>
      {evalModal.actions.length ? <div className="table-wrap"><table>
        <thead><tr><th>Account</th><th>Action</th><th className="text-right">Used / Cap</th></tr></thead>
        <tbody>{evalModal.actions.map((a: any, i: number) => <tr key={i}>
          <td className="mono">{a.account_no}</td><td><Badge value={a.kind === 'quota_exceeded' ? 'overdue' : 'pending'} label={titleCase(a.kind)} /></td>
          <td className="text-right tabular">{a.used_gb} / {a.cap_gb} GB</td>
        </tr>)}</tbody>
      </table></div> : <Empty text="No new warnings or throttles needed" />}
    </Modal>}

    {overrideRow && <Modal title={`Quota Override — ${overrideRow.account_no}`} onClose={() => setOverrideRow(null)} footer={
      <><button className="btn" onClick={() => setOverrideRow(null)}>Cancel</button>
        <button className="btn btn-primary" onClick={saveOverride}>Save Override</button></>
    }>
      <Field label="Custom Cap (GB)" hint="Leave empty to inherit the plan's cap; enter 0 for unlimited.">
        <input type="number" min="0" step="1" value={oForm.cap_gb} onChange={(e) => setOForm({ ...oForm, cap_gb: e.target.value })} placeholder={`Plan cap: ${overrideRow.cap_gb} GB`} />
      </Field>
      <Field label="Force Speed Throttle">
        <select value={oForm.throttled ? 'true' : 'false'} onChange={(e) => setOForm({ ...oForm, throttled: e.target.value === 'true' })}>
          <option value="false">No (follow usage)</option><option value="true">Yes — apply FUP throttle now</option>
        </select>
      </Field>
      <Field label="Reason"><input value={oForm.reason} onChange={(e) => setOForm({ ...oForm, reason: e.target.value })} placeholder="e.g. Temporary promotional cap" /></Field>
    </Modal>}
  </>;
}

function Stat({ label, value, sub, icon, warn, danger }: { label: string; value: string; sub: string;
  icon: React.ReactNode; warn?: boolean; danger?: boolean }) {
  const tone = danger ? 'var(--danger)' : warn ? 'var(--warning)' : 'var(--primary)';
  const soft = danger ? 'var(--danger-soft)' : warn ? 'var(--warning-soft)' : 'var(--primary-soft)';
  return <div className="card kpi"><div className="kpi-label">{label}</div><div className="kpi-value">{value}</div>
    <div className="kpi-foot">{sub}</div><div className="kpi-icon" style={{ background: soft, color: tone }}>{icon}</div></div>;
}
