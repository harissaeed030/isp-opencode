import React, { useCallback, useEffect, useState } from 'react';
import { Download, Edit2, Plus, Search, Trash2, UserPlus, Users } from 'lucide-react';
import { api, download, money, shortDate } from '../api';
import type { NasDevice, Paged, Plan, Subscriber } from '../types';
import { Badge, Confirm, Empty, Field, Modal, Pagination, useToast } from '../components/ui';

const blank = {
  full_name: '', company: '', email: '', phone: '', address: '', city: '', plan_id: '',
  status: 'active', pppoe_username: '', pppoe_password: '', static_ip: '', mac_address: '',
  nas_id: '', connection_type: 'pppoe', billing_day: '1', expires_at: '', notes: '',
};

export default function Subscribers({ navigate }: { navigate: (r: string) => void }) {
  const toast = useToast();
  const [list, setList] = useState<Paged<Subscriber> | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [nas, setNas] = useState<NasDevice[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [planId, setPlanId] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Subscriber | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState<any>(blank);
  const [saving, setSaving] = useState(false);
  const [confirmDel, setConfirmDel] = useState<Subscriber | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '20' });
    if (search) q.set('search', search);
    if (status) q.set('status', status);
    if (planId) q.set('plan_id', planId);
    setList(await api<Paged<Subscriber>>(`/subscribers?${q}`));
  }, [page, search, status, planId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    Promise.all([api<{ data: Plan[] }>('/plans'), api<{ data: NasDevice[] }>('/network/nas')])
      .then(([p, n]) => { setPlans(p.data); setNas(n.data); });
  }, []);

  const closeModal = () => { setShowModal(false); setEditing(null); setForm(blank); };
  const openNew = () => { setEditing(null); setForm({ ...blank, pppoe_password: `fib${Math.random().toString(36).slice(2, 10)}` }); setShowModal(true); };
  const openEdit = (s: Subscriber) => {
    setEditing(s);
    setForm({ ...s, pppoe_password: '', plan_id: s.plan_id ?? '', nas_id: s.nas_id ?? '', billing_day: String(s.billing_day), expires_at: s.expires_at || '' });
    setShowModal(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const body: any = { ...form, plan_id: form.plan_id || null, nas_id: form.nas_id || null, billing_day: Number(form.billing_day) || 1 };
      // Editing without entering a new password keeps the existing PPPoE password.
      if (editing && !String(body.pppoe_password || '').trim()) delete body.pppoe_password;
      if (editing) await api(`/subscribers/${editing.id}`, { method: 'PUT', body });
      else await api('/subscribers', { method: 'POST', body });
      toast(editing ? 'Subscriber updated' : 'Subscriber created');
      closeModal();
      load();
    } catch (err: any) { toast(err.message, 'error'); } finally { setSaving(false); }
  };

  const del = async () => {
    if (!confirmDel) return;
    try { await api(`/subscribers/${confirmDel.id}`, { method: 'DELETE' }); toast('Subscriber deleted'); setConfirmDel(null); load(); }
    catch (err: any) { toast(err.message, 'error'); }
  };

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Subscribers</h1><p className="page-desc">Manage customer accounts, service assignments and PPPoE credentials.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/subscribers/export.csv', 'subscribers.csv')}><Download size={15} /> Export CSV</button>
      <button className="btn btn-primary" onClick={openNew}><UserPlus size={15} /> Add Subscriber</button>
    </div>

    <div className="card">
      <div className="card-body" style={{ paddingBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div style={{ position: 'relative', flex: '1 1 260px', maxWidth: 340 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
            <input className="search" style={{ paddingLeft: 34 }} placeholder="Search name, account, PPPoE, phone…"
              value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {['active', 'suspended', 'pending', 'expired'].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <select value={planId} onChange={(e) => { setPlanId(e.target.value); setPage(1); }}>
            <option value="">All plans</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <span className="spacer" />
          <span className="cell-sub">{list?.total ?? 0} accounts</span>
        </div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr>
          <th>Account</th><th>Customer</th><th>Plan</th><th>PPPoE / IP</th>
          <th>Status</th><th className="text-right">Balance</th><th>Joined</th><th className="text-right">Actions</th>
        </tr></thead>
        <tbody>
          {list?.data.map((s) => <tr key={s.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`subscriber:${s.id}`)}>
            <td className="mono cell-strong">{s.account_no}</td>
            <td><div className="cell-strong">{s.full_name}</div><div className="cell-sub">{s.email || s.phone || s.city}</div></td>
            <td><div className="cell-strong">{s.plan_name || '—'}</div><div className="cell-sub">
              {s.download_mbps ? `${s.download_mbps}/${s.upload_mbps} Mbps` : ''}</div></td>
            <td><div className="mono">{s.pppoe_username}</div><div className="cell-sub mono">{s.static_ip || s.nas_short_name || s.connection_type}</div></td>
            <td><Badge value={s.status} /></td>
            <td className={`text-right tabular cell-strong ${s.balance_cents > 0 ? '' : 'text-muted'}`} style={s.balance_cents > 0 ? { color: 'var(--danger)' } : {}}>
              {money(s.balance_cents)}
            </td>
            <td className="cell-sub">{shortDate(s.joined_at)}</td>
            <td className="text-right" onClick={(e) => e.stopPropagation()}>
              <button className="btn btn-sm btn-ghost" title="Edit" onClick={() => openEdit(s)}><Edit2 size={14} /></button>
              <button className="btn btn-sm btn-ghost" title="Delete" onClick={() => setConfirmDel(s)}><Trash2 size={14} /></button>
            </td>
          </tr>)}
          {list && !list.data.length && <tr><td colSpan={8}><Empty text="No subscribers match your filters" /></td></tr>}
        </tbody>
      </table></div>
      {list && <Pagination page={list.page} pages={list.pages} total={list.total} limit={list.limit} onChange={setPage} />}
    </div>

    {showModal && (
      <Modal title={editing ? `Edit ${editing.account_no}` : 'Add Subscriber'} onClose={closeModal} footer={
        <>
          <button className="btn" onClick={closeModal}>Cancel</button>
          <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Create subscriber'}</button>
        </>
      } large>
        <form onSubmit={save}>
          <div className="form-grid">
            <Field label="Full name *"><input required value={form.full_name} onChange={(e) => set('full_name', e.target.value)} /></Field>
            <Field label="Company"><input value={form.company} onChange={(e) => set('company', e.target.value)} /></Field>
            <Field label="Email"><input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} /></Field>
            <Field label="Phone"><input value={form.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
            <Field label="Address"><input value={form.address} onChange={(e) => set('address', e.target.value)} /></Field>
            <Field label="City"><input value={form.city} onChange={(e) => set('city', e.target.value)} /></Field>
            <Field label="Service Plan"><select value={form.plan_id} onChange={(e) => set('plan_id', e.target.value)}>
              <option value="">No plan</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {money(p.price_cents)}/mo</option>)}
            </select></Field>
            <Field label="Status"><select value={form.status} onChange={(e) => set('status', e.target.value)}>
              {['active', 'suspended', 'pending', 'expired'].map((s) => <option key={s} value={s}>{s}</option>)}
            </select></Field>
            <Field label="PPPoE Username *"><input required value={form.pppoe_username} onChange={(e) => set('pppoe_username', e.target.value)} /></Field>
            <Field label={editing ? 'PPPoE Password (optional)' : 'PPPoE Password *'} hint={editing ? 'Leave blank to keep the current password' : undefined}>
              <input required={!editing} autoComplete="new-password" value={form.pppoe_password} onChange={(e) => set('pppoe_password', e.target.value)} />
            </Field>
            <Field label="Static IP (optional)"><input value={form.static_ip} onChange={(e) => set('static_ip', e.target.value)} placeholder="203.0.113.25" /></Field>
            <Field label="MAC Address"><input value={form.mac_address} onChange={(e) => set('mac_address', e.target.value)} placeholder="AA:BB:CC:DD:EE:FF" /></Field>
            <Field label="NAS / Access Node"><select value={form.nas_id} onChange={(e) => set('nas_id', e.target.value)}>
              <option value="">None</option>{nas.map((n) => <option key={n.id} value={n.id}>{n.short_name} — {n.name}</option>)}
            </select></Field>
            <Field label="Connection Type"><select value={form.connection_type} onChange={(e) => set('connection_type', e.target.value)}>
              {['pppoe', 'dhcp', 'static', 'ftth'].map((t) => <option key={t} value={t}>{t}</option>)}
            </select></Field>
            <Field label="Billing Day (1–28)"><input type="number" min={1} max={28} value={form.billing_day} onChange={(e) => set('billing_day', e.target.value)} /></Field>
            <Field label="Expires On (optional)"><input type="date" value={form.expires_at || ''} onChange={(e) => set('expires_at', e.target.value)} /></Field>
          </div>
          <Field label="Notes"><textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
        </form>
      </Modal>
    )}
    {confirmDel && <Confirm title="Delete subscriber?" message={`Delete ${confirmDel.account_no} (${confirmDel.full_name}) and all associated invoices, payments and sessions? This cannot be undone.`}
      onConfirm={del} onClose={() => setConfirmDel(null)} />}
  </>;
}
