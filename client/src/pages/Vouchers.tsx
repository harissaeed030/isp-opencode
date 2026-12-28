import React, { useCallback, useEffect, useState } from 'react';
import { Ban, Copy, Download, Plus, Ticket } from 'lucide-react';
import { api, download, shortDate, titleCase } from '../api';
import type { Paged, Plan } from '../types';
import { Badge, Confirm, Empty, Field, Modal, Pagination, useToast } from '../components/ui';

type Voucher = { id: number; code: string; plan_id: number | null; plan_name?: string; duration_minutes: number;
  max_sessions: number; used_count: number; status: string; expires_at: string | null; notes: string; created_at: string };

export default function Vouchers() {
  const toast = useToast();
  const [list, setList] = useState<Paged<Voucher> | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [show, setShow] = useState(false);
  const [form, setForm] = useState({ count: '5', plan_id: '', duration_minutes: '1440', max_sessions: '1', expires_at: '', notes: '' });
  const [revoke, setRevoke] = useState<Voucher | null>(null);
  const [created, setCreated] = useState<string[]>([]);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '25' });
    if (status) q.set('status', status);
    setList(await api<Paged<Voucher>>(`/vouchers?${q}`));
  }, [page, status]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<{ data: Plan[] }>('/plans').then((r) => setPlans(r.data)); }, []);

  const generate = async () => {
    try {
      const r = await api<{ vouchers: Voucher[] }>('/vouchers/generate', { method: 'POST', body: {
        count: Number(form.count), plan_id: form.plan_id || null,
        duration_minutes: Number(form.duration_minutes), max_sessions: Number(form.max_sessions),
        expires_at: form.expires_at || null, notes: form.notes,
      } });
      setCreated(r.vouchers.map((v) => v.code));
      setShow(false); load();
      toast(`${r.vouchers.length} voucher(s) generated`);
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const copy = (code: string) => { navigator.clipboard?.writeText(code); toast(`Copied ${code}`); };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Hotspot Vouchers</h1><p className="page-desc">Generate time-limited PPPoE/hotspot codes authenticated directly by the built-in RADIUS server.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/vouchers/export.csv', 'vouchers.csv')}><Download size={15} /> Export CSV</button>
      <button className="btn btn-primary" onClick={() => setShow(true)}><Plus size={15} /> Generate Vouchers</button>
    </div>

    {created.length > 0 && <div className="card" style={{ marginBottom: 18, borderColor: 'var(--success)' }}>
      <div className="card-header"><div className="card-title" style={{ color: 'var(--success)' }}>Newly Generated Codes</div>
        <div className="spacer" />
        <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(created.join('\n')); toast('Copied all codes'); }}><Copy size={13} /> Copy All</button>
        <button className="btn btn-sm btn-ghost" onClick={() => setCreated([])}>Dismiss</button></div>
      <div className="card-body row" style={{ gap: 8 }}>
        {created.map((c) => <button key={c} className="btn btn-sm mono" onClick={() => copy(c)}><Copy size={12} /> {c}</button>)}
      </div>
    </div>}

    <div className="card">
      <div className="card-body" style={{ paddingBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {['active', 'used', 'revoked'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </select>
          <span className="spacer" /><span className="cell-sub">{list?.total ?? 0} vouchers</span>
        </div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Code</th><th>Plan</th><th>Duration</th><th>Uses</th><th>Expires</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
        <tbody>{list?.data.map((v) => <tr key={v.id}>
          <td className="mono cell-strong row" style={{ gap: 6 }}><Ticket size={14} style={{ color: 'var(--primary)' }} />{v.code}
            <button className="btn btn-sm btn-ghost" title="Copy code" onClick={() => copy(v.code)}><Copy size={12} /></button></td>
          <td>{v.plan_name || 'Default'}</td>
          <td className="cell-sub">{v.duration_minutes >= 1440 ? `${Math.round(v.duration_minutes / 1440)} day(s)` : `${v.duration_minutes} min`}</td>
          <td className="tabular">{v.used_count} / {v.max_sessions}</td>
          <td className="cell-sub">{shortDate(v.expires_at)}</td>
          <td><Badge value={v.status === 'used' ? 'closed' : v.status} label={titleCase(v.status)} /></td>
          <td className="text-right">{v.status === 'active' &&
            <button className="btn btn-sm btn-ghost" title="Revoke" onClick={() => setRevoke(v)}><Ban size={14} /></button>}</td>
        </tr>)}
        {list && !list.data.length && <tr><td colSpan={7}><Empty text="No vouchers found" /></td></tr>}</tbody>
      </table></div>
      {list && <Pagination page={list.page} pages={list.pages} total={list.total} limit={list.limit} onChange={setPage} />}
    </div>

    {show && <Modal title="Generate Hotspot Vouchers" onClose={() => setShow(false)} footer={
      <><button className="btn" onClick={() => setShow(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={generate}>Generate</button></>
    }>
      <div className="form-grid">
        <Field label="Quantity (1–100)"><input type="number" min="1" max="100" value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })} /></Field>
        <Field label="Speed Plan"><select value={form.plan_id} onChange={(e) => setForm({ ...form, plan_id: e.target.value })}>
          <option value="">Default / no plan</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></Field>
        <Field label="Valid Duration (minutes)"><input type="number" min="5" max="43200" value={form.duration_minutes} onChange={(e) => setForm({ ...form, duration_minutes: e.target.value })} /></Field>
        <Field label="Max Sessions per Code"><input type="number" min="1" max="100" value={form.max_sessions} onChange={(e) => setForm({ ...form, max_sessions: e.target.value })} /></Field>
        <Field label="Expire Codes On (optional)"><input type="date" value={form.expires_at} onChange={(e) => setForm({ ...form, expires_at: e.target.value })} /></Field>
      </div>
      <Field label="Batch Notes"><input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="e.g. Guest batch — lobby" /></Field>
      <p className="hint">Vouchers work as RADIUS username & password. Each successful authentication consumes one use and returns the plan's Filter-Id and session timeout.</p>
    </Modal>}

    {revoke && <Confirm title="Revoke voucher?" message={`Revoke ${revoke.code}? It will be rejected by RADIUS immediately.`}
      onConfirm={async () => { await api(`/vouchers/${revoke.id}/revoke`, { method: 'POST' }); toast('Voucher revoked'); setRevoke(null); load(); }}
      onClose={() => setRevoke(null)} />}
  </>;
}
