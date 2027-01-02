import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Eye, Plus, Search, Trash2 } from 'lucide-react';
import { api, money, shortDate } from '../../api';
import { Badge, Confirm, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';

const blank = { code: '', name: '', contact_person: '', email: '', phone: '', address: '', tax_id: '', payment_terms_days: 30, notes: '', active: true };

export default function Suppliers() {
  const toast = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [meta, setMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>(blank);
  const [confirmDel, setConfirmDel] = useState<any>(null);
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<any>(`/warehouse/suppliers?limit=25&page=${page}&search=${encodeURIComponent(search)}`);
      setRows(r.data); setMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, search, toast]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);

  const openCreate = () => { setEditing('new'); setForm(blank); };
  const openEdit = (s: any) => {
    setEditing(s.id);
    setForm({ code: s.code || '', name: s.name, contact_person: s.contact_person || '', email: s.email || '', phone: s.phone || '',
      address: s.address || '', tax_id: s.tax_id || '', payment_terms_days: s.payment_terms_days ?? 30, notes: s.notes || '', active: Boolean(s.active) });
  };
  const save = async () => {
    try {
      await api(editing === 'new' ? '/warehouse/suppliers' : `/warehouse/suppliers/${editing}`, { method: editing === 'new' ? 'POST' : 'PUT', body: form });
      toast(editing === 'new' ? 'Supplier created' : 'Supplier updated'); setEditing(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const remove = async (s: any) => {
    try { await api(`/warehouse/suppliers/${s.id}`, { method: 'DELETE' }); toast('Supplier deleted'); setConfirmDel(null); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const openDetail = async (s: any) => {
    try { setDetail(await api<any>(`/warehouse/suppliers/${s.id}`)); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Suppliers</h1>
        <p className="page-desc">Vendor directory, payment terms and outstanding payables.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={openCreate}><Plus size={14} /> New Supplier</button>
    </div>

    <div className="toolbar">
      <div className="row" style={{ flex: 1 }}><Search size={15} style={{ color: 'var(--text-muted)' }} />
        <input placeholder="Search name, code or contact…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} style={{ maxWidth: 320 }} /></div>
      <button className="btn" onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No suppliers yet" /> : <table>
        <thead><tr><th>Supplier</th><th>Contact</th><th>Terms</th><th className="text-right">POs</th><th className="text-right">Payable</th><th>Status</th><th></th></tr></thead>
        <tbody>{rows.map((s) => <tr key={s.id}>
          <td><div className="cell-strong">{s.name}</div><div className="cell-sub mono">{s.code || `SUP-${s.id}`}</div></td>
          <td><div>{s.contact_person || '—'}</div><div className="cell-sub">{s.email || s.phone || ''}</div></td>
          <td className="cell-sub">{s.payment_terms_days} days</td>
          <td className="text-right tabular">{s.po_count}</td>
          <td className="text-right tabular cell-strong">{money(s.payable_cents)}</td>
          <td><Badge value={s.active ? 'active' : 'expired'} label={s.active ? 'Active' : 'Inactive'} /></td>
          <td><div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-sm btn-ghost" onClick={() => openDetail(s)}><Eye size={14} /></button>
            <button className="btn btn-sm btn-ghost" onClick={() => openEdit(s)}><Edit2 size={14} /></button>
            <button className="btn btn-sm btn-ghost" onClick={() => setConfirmDel(s)}><Trash2 size={14} /></button>
          </div></td>
        </tr>)}</tbody>
      </table>}
    </div></div>
    <Pagination page={page} pages={meta.pages} total={meta.total} limit={meta.limit} onChange={setPage} />

    {editing !== null && <Modal title={editing === 'new' ? 'New Supplier' : 'Edit Supplier'} onClose={() => setEditing(null)} footer={<>
      <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
      <button className="btn btn-primary" onClick={save}>Save Supplier</button>
    </>}>
      <div className="form-grid">
        <Field label="Name *"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Code"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="Auto if blank" /></Field>
        <Field label="Contact person"><input value={form.contact_person} onChange={(e) => setForm({ ...form, contact_person: e.target.value })} /></Field>
        <Field label="Email"><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <Field label="Phone"><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
        <Field label="Tax ID"><input value={form.tax_id} onChange={(e) => setForm({ ...form, tax_id: e.target.value })} /></Field>
        <Field label="Payment terms (days)"><input type="number" min={0} max={365} value={form.payment_terms_days} onChange={(e) => setForm({ ...form, payment_terms_days: e.target.value })} /></Field>
      </div>
      <Field label="Address"><input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
      <Field label="Notes"><textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      <label className="row" style={{ gap: 6, marginTop: 8 }}><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active supplier</label>
    </Modal>}

    {detail && <Modal title={detail.supplier.name} onClose={() => setDetail(null)} large footer={<button className="btn" onClick={() => setDetail(null)}>Close</button>}>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <div><div className="cell-sub">Contact</div><div>{detail.supplier.contact_person || '—'}</div></div>
        <div><div className="cell-sub">Email / Phone</div><div>{detail.supplier.email || '—'} · {detail.supplier.phone || '—'}</div></div>
        <div><div className="cell-sub">Terms</div><div>{detail.supplier.payment_terms_days} days</div></div>
      </div>
      <div className="card-sub" style={{ fontWeight: 650, marginBottom: 6 }}>Recent purchase orders</div>
      {!detail.purchase_orders.length ? <Empty text="No purchase orders for this supplier" /> : <div className="table-wrap" style={{ marginBottom: 14 }}><table>
        <thead><tr><th>PO</th><th>Warehouse</th><th>Status</th><th className="text-right">Total</th><th className="text-right">Paid</th><th>Created</th></tr></thead>
        <tbody>{detail.purchase_orders.map((po: any) => <tr key={po.id}>
          <td className="mono cell-strong">{po.po_number}</td><td>{po.warehouse_name}</td><td><Badge value={po.status} /></td>
          <td className="text-right tabular">{money(po.total_cents)}</td><td className="text-right tabular">{money(po.paid_cents)}</td><td className="cell-sub">{shortDate(po.created_at)}</td>
        </tr>)}</tbody></table></div>}
      <div className="card-sub" style={{ fontWeight: 650, marginBottom: 6 }}>Recent payments</div>
      {!detail.payments.length ? <Empty text="No payments recorded" /> : <div className="table-wrap"><table>
        <thead><tr><th>Date</th><th>Method</th><th>Reference</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{detail.payments.map((p: any) => <tr key={p.id}>
          <td className="cell-sub">{shortDate(p.paid_at)}</td><td><Badge value={p.method} /></td><td className="mono cell-sub">{p.reference_no || '—'}</td>
          <td className="text-right tabular cell-strong">{money(p.amount_cents)}</td>
        </tr>)}</tbody></table></div>}
    </Modal>}

    {confirmDel && <Confirm title="Delete supplier" message={`Delete ${confirmDel.name}? Suppliers with transaction history must be deactivated instead.`}
      onConfirm={() => remove(confirmDel)} onClose={() => setConfirmDel(null)} />}
  </>;
}
