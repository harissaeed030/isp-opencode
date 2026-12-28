import React, { useCallback, useEffect, useState } from 'react';
import { Boxes, Download, Edit2, PackagePlus, Plus, RotateCcw, Search, Tag } from 'lucide-react';
import { api, dateTime, download, money, shortDate, titleCase } from '../api';
import type { Paged, Subscriber } from '../types';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../components/ui';

type Item = { id: number; sku: string; name: string; category: string; manufacturer: string; model: string;
  unit_price_cents: number; stock_qty: number; min_stock: number; location: string; assigned_count?: number };
type Assignment = { id: number; item_id: number; subscriber_id: number; serial_number: string; status: string;
  assigned_at: string; returned_at: string | null; sku: string; item_name: string; category: string;
  account_no: string; full_name: string };

const blank = { sku: '', name: '', category: 'ont', manufacturer: '', model: '', unit_price: '0', stock_qty: '0',
  min_stock: '5', location: '', notes: '' };

export default function Inventory() {
  const toast = useToast();
  const [summary, setSummary] = useState<any>(null);
  const [items, setItems] = useState<Paged<Item> | null>(null);
  const [assignments, setAssignments] = useState<Paged<Assignment> | null>(null);
  const [subs, setSubs] = useState<Subscriber[]>([]);
  const [tab, setTab] = useState('items');
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [showItem, setShowItem] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [form, setForm] = useState<any>(blank);
  const [showAssign, setShowAssign] = useState(false);
  const [aForm, setAForm] = useState({ item_id: '', subscriber_id: '', serial_number: '', notes: '' });

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '25' });
    if (search) q.set('search', search);
    if (lowOnly) q.set('low_stock', 'true');
    const [s, it, as] = await Promise.all([
      api<any>('/inventory/summary'),
      api<Paged<Item>>(`/inventory/items?${q}`),
      api<Paged<Assignment>>('/inventory/assignments?page=1&limit=100'),
    ]);
    setSummary(s); setItems(it); setAssignments(as);
  }, [page, search, lowOnly]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<{ data: Subscriber[] }>('/subscribers?limit=200').then((r) => setSubs(r.data)); }, []);

  const openNew = () => { setEditing(null); setForm(blank); setShowItem(true); };
  const openEdit = (it: Item) => {
    setEditing(it);
    setForm({ ...it, unit_price: String(it.unit_price_cents / 100), stock_qty: String(it.stock_qty), min_stock: String(it.min_stock) });
    setShowItem(true);
  };
  const saveItem = async () => {
    try {
      const body = { ...form, unit_price: Number(form.unit_price), stock_qty: Number(form.stock_qty), min_stock: Number(form.min_stock) };
      if (editing) await api(`/inventory/items/${editing.id}`, { method: 'PUT', body });
      else await api('/inventory/items', { method: 'POST', body });
      toast(editing ? 'Item updated' : 'Item added'); setShowItem(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const assign = async () => {
    try {
      await api('/inventory/assignments', { method: 'POST', body: {
        item_id: Number(aForm.item_id), subscriber_id: Number(aForm.subscriber_id),
        serial_number: aForm.serial_number, notes: aForm.notes,
      } });
      toast('Asset assigned & stock decremented'); setShowAssign(false); setAForm({ item_id: '', subscriber_id: '', serial_number: '', notes: '' }); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const returnAsset = async (id: number) => {
    try { await api(`/inventory/assignments/${id}/return`, { method: 'POST' }); toast('Asset returned to stock'); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Inventory & CPE Assets</h1><p className="page-desc">Track ONTs, routers, fiber cable and customer equipment assignments.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/inventory/export.csv', 'inventory.csv')}><Download size={15} /> Export CSV</button>
      <button className="btn" onClick={() => setShowAssign(true)}><Tag size={15} /> Assign Asset</button>
      <button className="btn btn-primary" onClick={openNew}><PackagePlus size={15} /> Add Stock Item</button>
    </div>

    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      <Stat label="Stock SKUs" value={String(summary?.sku_count ?? 0)} sub="Catalog items" icon={<Boxes size={18} />} />
      <Stat label="Units in Stock" value={String(summary?.units_in_stock ?? 0)} sub="Available to assign" icon={<PackagePlus size={18} />} />
      <Stat label="Assigned Assets" value={String(summary?.assigned_assets ?? 0)} sub="Deployed to customers" icon={<Tag size={18} />} />
      <Stat label="Low Stock Alerts" value={String(summary?.low_stock ?? 0)} sub="At or below reorder point" icon={<RotateCcw size={18} />} danger />
    </div>

    <div className="card">
      <div className="tabs" style={{ padding: '0 16px' }}>
        <button className={`tab ${tab === 'items' ? 'active' : ''}`} onClick={() => setTab('items')}>Stock Catalog ({items?.total ?? 0})</button>
        <button className={`tab ${tab === 'assignments' ? 'active' : ''}`} onClick={() => setTab('assignments')}>Asset Assignments ({assignments?.total ?? 0})</button>
      </div>
      {tab === 'items' && <>
        <div className="toolbar" style={{ padding: '0 16px' }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
            <input style={{ paddingLeft: 34 }} placeholder="Search SKU, name, model…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <label className="row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={lowOnly} onChange={(e) => { setLowOnly(e.target.checked); setPage(1); }} /> Low stock only
          </label>
        </div>
        <div className="table-wrap"><table>
          <thead><tr><th>SKU / Item</th><th>Category</th><th>Manufacturer</th><th className="text-right">Unit Price</th>
            <th className="text-right">In Stock</th><th className="text-right">Assigned</th><th>Location</th><th className="text-right">Actions</th></tr></thead>
          <tbody>{items?.data.map((it) => <tr key={it.id}>
            <td><div className="cell-strong">{it.name}</div><div className="cell-sub mono">{it.sku} · {it.model}</div></td>
            <td><Badge value={titleCase(it.category)} label={titleCase(it.category)} /></td>
            <td className="cell-sub">{it.manufacturer || '—'}</td>
            <td className="text-right tabular">{money(it.unit_price_cents)}</td>
            <td className="text-right tabular cell-strong" style={{ color: it.stock_qty <= it.min_stock ? 'var(--danger)' : undefined }}>
              {it.stock_qty}{it.stock_qty <= it.min_stock && <span className="badge badge-danger" style={{ marginLeft: 6 }}>Low</span>}
            </td>
            <td className="text-right tabular cell-sub">{it.assigned_count || 0}</td>
            <td className="cell-sub">{it.location || '—'}</td>
            <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => openEdit(it)}><Edit2 size={14} /></button></td>
          </tr>)}
          {items && !items.data.length && <tr><td colSpan={8}><Empty text="No inventory items" /></td></tr>}</tbody>
        </table></div>
        {items && <Pagination page={items.page} pages={items.pages} total={items.total} limit={items.limit} onChange={setPage} />}
      </>}
      {tab === 'assignments' && <div className="table-wrap"><table>
        <thead><tr><th>Serial Number</th><th>Equipment</th><th>Subscriber</th><th>Assigned</th><th>Status</th><th></th></tr></thead>
        <tbody>{assignments?.data.filter((a) => a.status === 'assigned').map((a) => <tr key={a.id}>
          <td className="mono cell-strong">{a.serial_number}</td>
          <td><div className="cell-strong">{a.item_name}</div><div className="cell-sub mono">{a.sku}</div></td>
          <td><div className="cell-strong">{a.full_name}</div><div className="cell-sub mono">{a.account_no}</div></td>
          <td className="cell-sub">{shortDate(a.assigned_at)}</td>
          <td><Badge value="active" label="Assigned" /></td>
          <td className="text-right"><button className="btn btn-sm" onClick={() => returnAsset(a.id)}><RotateCcw size={13} /> Return</button></td>
        </tr>)}
        {assignments && !assignments.data.some((a) => a.status === 'assigned') && <tr><td colSpan={6}><Empty text="No active asset assignments" /></td></tr>}</tbody>
      </table></div>}
    </div>

    {showItem && <Modal title={editing ? `Edit ${editing.sku}` : 'Add Inventory Item'} onClose={() => setShowItem(false)} large footer={
      <><button className="btn" onClick={() => setShowItem(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={saveItem}>{editing ? 'Save item' : 'Add item'}</button></>
    }>
      <div className="form-grid">
        <Field label="SKU *"><input required value={form.sku} onChange={(e) => set('sku', e.target.value)} /></Field>
        <Field label="Item Name *"><input required value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Category"><select value={form.category} onChange={(e) => set('category', e.target.value)}>
          {['ont', 'router', 'switch', 'cable', 'adapter', 'sim', 'other'].map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
        </select></Field>
        <Field label="Manufacturer"><input value={form.manufacturer} onChange={(e) => set('manufacturer', e.target.value)} /></Field>
        <Field label="Model"><input value={form.model} onChange={(e) => set('model', e.target.value)} /></Field>
        <Field label="Unit Price"><input type="number" step="0.01" min="0" value={form.unit_price} onChange={(e) => set('unit_price', e.target.value)} /></Field>
        <Field label="Quantity in Stock"><input type="number" min="0" value={form.stock_qty} onChange={(e) => set('stock_qty', e.target.value)} /></Field>
        <Field label="Reorder Threshold"><input type="number" min="0" value={form.min_stock} onChange={(e) => set('min_stock', e.target.value)} /></Field>
        <Field label="Warehouse / Location"><input value={form.location} onChange={(e) => set('location', e.target.value)} /></Field>
      </div>
      <Field label="Notes"><textarea value={form.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
    </Modal>}

    {showAssign && <Modal title="Assign CPE Asset" onClose={() => setShowAssign(false)} footer={
      <><button className="btn" onClick={() => setShowAssign(false)}>Cancel</button>
        <button className="btn btn-primary" disabled={!aForm.item_id || !aForm.subscriber_id || !aForm.serial_number} onClick={assign}>Assign Asset</button></>
    }>
      <Field label="Equipment *"><select value={aForm.item_id} onChange={(e) => setAForm({ ...aForm, item_id: e.target.value })}>
        <option value="">Choose item…</option>
        {items?.data.filter((i) => i.stock_qty > 0).map((i) => <option key={i.id} value={i.id}>{i.sku} — {i.name} ({i.stock_qty} left)</option>)}
      </select></Field>
      <Field label="Subscriber *"><select value={aForm.subscriber_id} onChange={(e) => setAForm({ ...aForm, subscriber_id: e.target.value })}>
        <option value="">Choose subscriber…</option>
        {subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} — {s.full_name}</option>)}
      </select></Field>
      <Field label="Serial Number *"><input required value={aForm.serial_number} onChange={(e) => setAForm({ ...aForm, serial_number: e.target.value })} placeholder="SN-123456-A" /></Field>
      <Field label="Installation Notes"><textarea value={aForm.notes} onChange={(e) => setAForm({ ...aForm, notes: e.target.value })} /></Field>
      <p className="hint">Assigning decrements available stock by one unit. Returning the asset restores it.</p>
    </Modal>}
  </>;
}

function Stat({ label, value, sub, icon, danger }: { label: string; value: string; sub: string; icon: React.ReactNode; danger?: boolean }) {
  return <div className="card kpi"><div className="kpi-label">{label}</div>
    <div className="kpi-value" style={{ color: danger && Number(value) > 0 ? 'var(--danger)' : undefined }}>{value}</div>
    <div className="kpi-foot">{sub}</div>
    <div className="kpi-icon" style={{ background: danger ? 'var(--danger-soft)' : 'var(--primary-soft)', color: danger ? 'var(--danger)' : 'var(--primary)' }}>{icon}</div></div>;
}
