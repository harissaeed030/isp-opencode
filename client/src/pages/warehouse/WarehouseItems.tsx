import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Plus, Search, Tag, Trash2 } from 'lucide-react';
import { api, money } from '../../api';
import { Badge, Confirm, Empty, Field, Modal, useToast } from '../../components/ui';

const CATEGORIES = ['ont', 'router', 'switch', 'cable', 'adapter', 'sim', 'other'];
const blank = {
  sku: '', name: '', category: 'ont', category_id: '', manufacturer: '', model: '', barcode: '', unit: 'pcs',
  is_serialized: false, warranty_months: 12, unit_price: '', cost: '', min_stock: 5, reorder_qty: 0,
  location: '', notes: '', active: true, initial_stock: 0,
};

export default function WarehouseItems() {
  const toast = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>(blank);
  const [catModal, setCatModal] = useState(false);
  const [catForm, setCatForm] = useState({ name: '', code: '', description: '' });
  const [confirmDel, setConfirmDel] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const [i, c] = await Promise.all([
        api<any>(`/warehouse/items?limit=200&search=${encodeURIComponent(search)}`),
        api<any>('/warehouse/categories'),
      ]);
      setRows(i.data); setCats(c.data);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [search, toast]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);

  const openCreate = () => { setEditing('new'); setForm(blank); };
  const openEdit = (it: any) => {
    setEditing(it.id);
    setForm({ sku: it.sku, name: it.name, category: it.category, category_id: it.category_id || '',
      manufacturer: it.manufacturer || '', model: it.model || '', barcode: it.barcode || '', unit: it.unit || 'pcs',
      is_serialized: Boolean(it.is_serialized), warranty_months: it.warranty_months ?? 12,
      unit_price: (it.unit_price_cents / 100).toFixed(2), cost: ((it.cost_cents || 0) / 100).toFixed(2),
      min_stock: it.min_stock, reorder_qty: it.reorder_qty || 0, location: it.location || '', notes: it.notes || '',
      active: Boolean(it.active), initial_stock: 0 });
  };

  const save = async () => {
    try {
      const body: any = {
        sku: form.sku, name: form.name, category: form.category, category_id: form.category_id ? Number(form.category_id) : null,
        manufacturer: form.manufacturer, model: form.model, barcode: form.barcode, unit: form.unit || 'pcs',
        is_serialized: form.is_serialized, warranty_months: Number(form.warranty_months || 0),
        unit_price: Number(form.unit_price || 0), cost: Number(form.cost || 0),
        min_stock: Number(form.min_stock || 0), reorder_qty: Number(form.reorder_qty || 0),
        location: form.location, notes: form.notes, active: form.active,
      };
      if (editing === 'new') {
        body.initial_stock = Number(form.initial_stock || 0);
        await api('/warehouse/items', { method: 'POST', body });
        toast('Inventory item created');
      } else {
        await api(`/warehouse/items/${editing}`, { method: 'PUT', body });
        toast('Inventory item updated');
      }
      setEditing(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const remove = async (it: any) => {
    try { await api(`/warehouse/items/${it.id}`, { method: 'DELETE' }); toast('Item deleted'); setConfirmDel(null); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const addCategory = async () => {
    try {
      await api('/warehouse/categories', { method: 'POST', body: catForm });
      toast('Category added'); setCatForm({ name: '', code: '', description: '' }); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const removeCategory = async (c: any) => {
    try { await api(`/warehouse/categories/${c.id}`, { method: 'DELETE' }); toast('Category removed'); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Inventory Catalog</h1>
        <p className="page-desc">Items, categories, serialization rules and reorder thresholds. Stock quantities change only through warehouse stock operations.</p></div>
      <div className="spacer" />
      <div className="row">
        <button className="btn" onClick={() => setCatModal(true)}><Tag size={14} /> Categories</button>
        <button className="btn btn-primary" onClick={openCreate}><Plus size={14} /> New Item</button>
      </div>
    </div>

    <div className="toolbar">
      <div className="row" style={{ flex: 1 }}>
        <Search size={15} style={{ color: 'var(--text-muted)' }} />
        <input placeholder="Search by SKU, name, model or barcode…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 340 }} />
      </div>
      <button className="btn" onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No inventory items yet" /> : (
        <table>
          <thead><tr><th>SKU</th><th>Item</th><th>Category</th><th>Tracking</th><th className="text-right">Min Stock</th>
            <th className="text-right">Total Stock</th><th className="text-right">Cost</th><th className="text-right">Price</th><th>Status</th><th></th></tr></thead>
          <tbody>{rows.map((it) => <tr key={it.id}>
            <td className="mono cell-strong">{it.sku}</td>
            <td><div className="cell-strong">{it.name}</div><div className="cell-sub">{[it.manufacturer, it.model].filter(Boolean).join(' · ') || '—'}</div></td>
            <td><Badge value={it.category_name || it.category} /></td>
            <td>{it.is_serialized ? <Badge value="available" label="Serialized" /> : <span className="cell-sub">Quantity</span>}</td>
            <td className="text-right tabular">{it.min_stock}</td>
            <td className="text-right tabular cell-strong" style={{ color: it.stock_qty <= it.min_stock ? 'var(--danger)' : undefined }}>{it.stock_qty}</td>
            <td className="text-right tabular">{money(it.cost_cents)}</td>
            <td className="text-right tabular">{money(it.unit_price_cents)}</td>
            <td><Badge value={it.active ? 'active' : 'expired'} label={it.active ? 'Active' : 'Inactive'} /></td>
            <td><div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn-sm btn-ghost" onClick={() => openEdit(it)}><Edit2 size={14} /></button>
              <button className="btn btn-sm btn-ghost" onClick={() => setConfirmDel(it)}><Trash2 size={14} /></button>
            </div></td>
          </tr>)}</tbody>
        </table>
      )}
    </div></div>

    {editing !== null && <Modal title={editing === 'new' ? 'New Inventory Item' : 'Edit Inventory Item'} onClose={() => setEditing(null)} large footer={<>
      <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
      <button className="btn btn-primary" onClick={save}>Save Item</button>
    </>}>
      <div className="form-grid-3">
        <Field label="SKU *"><input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} /></Field>
        <Field label="Name *"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Category"><select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
          {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
        <Field label="Catalog Category"><select value={form.category_id} onChange={(e) => setForm({ ...form, category_id: e.target.value })}>
          <option value="">None</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Manufacturer"><input value={form.manufacturer} onChange={(e) => setForm({ ...form, manufacturer: e.target.value })} /></Field>
        <Field label="Model"><input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} /></Field>
        <Field label="Barcode"><input value={form.barcode} onChange={(e) => setForm({ ...form, barcode: e.target.value })} /></Field>
        <Field label="Unit"><input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
        <Field label="Warranty (months)"><input type="number" min={0} value={form.warranty_months} onChange={(e) => setForm({ ...form, warranty_months: e.target.value })} /></Field>
        <Field label="Unit cost ($)"><input type="number" step="0.01" min={0} value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></Field>
        <Field label="Selling price ($)"><input type="number" step="0.01" min={0} value={form.unit_price} onChange={(e) => setForm({ ...form, unit_price: e.target.value })} /></Field>
        <Field label="Min stock"><input type="number" min={0} value={form.min_stock} onChange={(e) => setForm({ ...form, min_stock: e.target.value })} /></Field>
        <Field label="Reorder qty"><input type="number" min={0} value={form.reorder_qty} onChange={(e) => setForm({ ...form, reorder_qty: e.target.value })} /></Field>
        <Field label="Location"><input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field>
        {editing === 'new' && <Field label="Opening stock" hint="Non-serialized items only. Serialized items must be received with serial numbers.">
          <input type="number" min={0} value={form.initial_stock} disabled={form.is_serialized} onChange={(e) => setForm({ ...form, initial_stock: e.target.value })} /></Field>}
      </div>
      <Field label="Notes"><textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      <div className="row" style={{ marginTop: 8 }}>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={form.is_serialized} onChange={(e) => setForm({ ...form, is_serialized: e.target.checked, initial_stock: 0 })} disabled={editing !== 'new'} /> Serialized (track individual serial numbers)</label>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active</label>
      </div>
    </Modal>}

    {catModal && <Modal title="Inventory Categories" onClose={() => setCatModal(false)} footer={<button className="btn" onClick={() => setCatModal(false)}>Close</button>}>
      <div className="table-wrap" style={{ marginBottom: 16 }}>
        {!cats.length ? <Empty text="No categories" /> : <table>
          <thead><tr><th>Name</th><th>Code</th><th className="text-right">Items</th><th></th></tr></thead>
          <tbody>{cats.map((c) => <tr key={c.id}>
            <td className="cell-strong">{c.name}</td><td className="mono cell-sub">{c.code}</td>
            <td className="text-right tabular">{c.item_count}</td>
            <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => removeCategory(c)}><Trash2 size={13} /></button></td>
          </tr>)}</tbody>
        </table>}
      </div>
      <div className="form-grid-3">
        <Field label="Name"><input value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} /></Field>
        <Field label="Code"><input value={catForm.code} onChange={(e) => setCatForm({ ...catForm, code: e.target.value })} /></Field>
        <Field label="Description"><input value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} /></Field>
      </div>
      <button className="btn btn-primary" onClick={addCategory} disabled={!catForm.name}><Plus size={14} /> Add Category</button>
    </Modal>}

    {confirmDel && <Confirm title="Delete item" message={`Delete ${confirmDel.name} (${confirmDel.sku})? Items with stock, serials or history must be deactivated instead.`}
      onConfirm={() => remove(confirmDel)} onClose={() => setConfirmDel(null)} />}
  </>;
}
