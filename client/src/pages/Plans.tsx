import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Plus, Trash2, Zap } from 'lucide-react';
import { api, money } from '../api';
import type { Plan } from '../types';
import { Badge, Confirm, Empty, Field, Modal, useToast } from '../components/ui';

const blank = { name: '', code: '', description: '', download_mbps: '25', upload_mbps: '10',
  data_cap_gb: '0', price: '49', billing_cycle: 'monthly', vlan_id: '', burst_ratio: '1.5', active: '1' };

export default function Plans() {
  const toast = useToast();
  const [plans, setPlans] = useState<Plan[]>([]);
  const [show, setShow] = useState(false);
  const [editing, setEditing] = useState<Plan | null>(null);
  const [form, setForm] = useState<any>(blank);
  const [del, setDel] = useState<Plan | null>(null);

  const load = useCallback(async () => setPlans((await api<{ data: Plan[] }>('/plans')).data), []);
  useEffect(() => { load(); }, [load]);

  const openNew = () => { setEditing(null); setForm(blank); setShow(true); };
  const openEdit = (p: Plan) => {
    setEditing(p);
    setForm({ ...p, price: String(p.price_cents / 100), vlan_id: p.vlan_id ?? '', active: String(p.active) });
    setShow(true);
  };
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  const save = async () => {
    try {
      const body = {
        ...form,
        price: Number(form.price), download_mbps: Number(form.download_mbps), upload_mbps: Number(form.upload_mbps),
        data_cap_gb: Number(form.data_cap_gb), burst_ratio: Number(form.burst_ratio),
        vlan_id: form.vlan_id ? Number(form.vlan_id) : null, active: Number(form.active),
      };
      if (editing) await api(`/plans/${editing.id}`, { method: 'PUT', body });
      else await api('/plans', { method: 'POST', body });
      toast(editing ? 'Plan updated' : 'Plan created'); setShow(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const remove = async () => {
    if (!del) return;
    try { await api(`/plans/${del.id}`, { method: 'DELETE' }); toast('Plan deleted'); setDel(null); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Service Plans</h1><p className="page-desc">Configure bandwidth tiers, pricing and RADIUS rate-limit attributes.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={openNew}><Plus size={15} /> New Plan</button>
    </div>
    <div className="grid grid-3">
      {plans.map((p) => <div key={p.id} className="card">
        <div className="card-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="kpi-icon" style={{ position: 'static', background: 'var(--primary-soft)', color: 'var(--primary)' }}><Zap size={17} /></div>
            <div><div className="card-title">{p.name}</div><div className="mono cell-sub">{p.code}</div></div>
          </div>
          <div className="spacer" /><Badge value={p.active ? 'active' : 'suspended'} label={p.active ? 'Active' : 'Disabled'} />
        </div>
        <div className="card-body">
          <div style={{ fontSize: 28, fontWeight: 750, letterSpacing: '-.03em' }}>{money(p.price_cents)}
            <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)' }}> / {p.billing_cycle}</span></div>
          <p className="cell-sub" style={{ minHeight: 36, margin: '6px 0 14px' }}>{p.description || 'No description'}</p>
          <div className="grid grid-2" style={{ gap: 8, marginBottom: 14 }}>
            <Spec label="Download" value={`${p.download_mbps} Mbps`} />
            <Spec label="Upload" value={`${p.upload_mbps} Mbps`} />
            <Spec label="Burst Ratio" value={`${p.burst_ratio}×`} />
            <Spec label="Data Cap" value={p.data_cap_gb ? `${p.data_cap_gb} GB` : 'Unlimited'} />
            <Spec label="VLAN" value={p.vlan_id ? String(p.vlan_id) : '—'} />
            <Spec label="Subscribers" value={`${p.active_count || 0} active / ${p.subscriber_count || 0} total`} />
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <button className="btn btn-sm" onClick={() => openEdit(p)}><Edit2 size={14} /> Edit</button>
            <button className="btn btn-sm btn-ghost" onClick={() => setDel(p)}><Trash2 size={14} /></button>
          </div>
        </div>
      </div>)}
      {!plans.length && <div className="card"><Empty text="No plans configured" /></div>}
    </div>

    {show && <Modal title={editing ? `Edit ${editing.name}` : 'New Service Plan'} onClose={() => setShow(false)} large footer={
      <><button className="btn" onClick={() => setShow(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={save}>{editing ? 'Save changes' : 'Create plan'}</button></>
    }>
      <div className="form-grid">
        <Field label="Plan Name *"><input required value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Plan Code *" hint="Used in RADIUS Filter-Id"><input required value={form.code} onChange={(e) => set('code', e.target.value)} /></Field>
        <Field label="Price *"><input type="number" step="0.01" min="0" required value={form.price} onChange={(e) => set('price', e.target.value)} /></Field>
        <Field label="Billing Cycle"><select value={form.billing_cycle} onChange={(e) => set('billing_cycle', e.target.value)}>
          {['monthly', 'quarterly', 'yearly'].map((c) => <option key={c} value={c}>{c}</option>)}
        </select></Field>
        <Field label="Download (Mbps)"><input type="number" min="1" value={form.download_mbps} onChange={(e) => set('download_mbps', e.target.value)} /></Field>
        <Field label="Upload (Mbps)"><input type="number" min="1" value={form.upload_mbps} onChange={(e) => set('upload_mbps', e.target.value)} /></Field>
        <Field label="Data Cap (GB, 0 = unlimited)"><input type="number" min="0" value={form.data_cap_gb} onChange={(e) => set('data_cap_gb', e.target.value)} /></Field>
        <Field label="Burst Ratio (1–10)"><input type="number" step="0.1" min="1" max="10" value={form.burst_ratio} onChange={(e) => set('burst_ratio', e.target.value)} /></Field>
        <Field label="VLAN ID"><input type="number" min="1" max="4094" value={form.vlan_id} onChange={(e) => set('vlan_id', e.target.value)} /></Field>
        <Field label="Status"><select value={form.active} onChange={(e) => set('active', e.target.value)}>
          <option value="1">Active</option><option value="0">Disabled</option>
        </select></Field>
      </div>
      <Field label="Description"><textarea value={form.description} onChange={(e) => set('description', e.target.value)} /></Field>
    </Modal>}

    {del && <Confirm title="Delete plan?" message={`Delete ${del.name}? Subscribers assigned to this plan will keep their accounts but lose the plan assignment.`}
      onConfirm={remove} onClose={() => setDel(null)} />}
  </>;
}

function Spec({ label, value }: { label: string; value: string }) {
  return <div style={{ background: 'var(--surface-2)', padding: '8px 10px', borderRadius: 8 }}>
    <div className="cell-sub" style={{ fontSize: 11 }}>{label}</div>
    <div style={{ fontWeight: 700 }}>{value}</div>
  </div>;
}
