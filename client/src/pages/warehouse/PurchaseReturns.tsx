import React, { useCallback, useEffect, useState } from 'react';
import { Eye, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { api, money, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { useItems, useWarehouses, ItemSelect, WarehouseSelect } from './shared';

export default function PurchaseReturns() {
  const toast = useToast();
  const warehouses = useWarehouses();
  const items = useItems();
  const [rows, setRows] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [meta, setMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<any>({ supplier_id: '', warehouse_id: '', reason: '' });
  const [lines, setLines] = useState<{ item_id: string; quantity: number | string; unit_cost: number | string }[]>([{ item_id: '', quantity: 1, unit_cost: '' }]);
  const [detail, setDetail] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '25' });
      if (status) qs.set('status', status);
      const r = await api<any>(`/warehouse/purchase-returns?${qs.toString()}`);
      setRows(r.data); setMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, status, toast]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<any>('/warehouse/suppliers?limit=200').then((r) => setSuppliers(r.data)).catch(() => {}); }, []);

  const openCreate = () => {
    setForm({ supplier_id: '', warehouse_id: warehouses.find((w) => w.is_default)?.id || warehouses[0]?.id || '', reason: '' });
    setLines([{ item_id: '', quantity: 1, unit_cost: '' }]);
    setCreating(true);
  };
  const patchLine = (i: number, patch: any) => setLines((ls) => ls.map((l, idx) => idx === i ? { ...l, ...patch } : l));
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<any>('/warehouse/purchase-returns', { method: 'POST', body: {
        supplier_id: Number(form.supplier_id), warehouse_id: Number(form.warehouse_id), reason: form.reason,
        items: lines.filter((l) => l.item_id).map((l) => ({ item_id: Number(l.item_id), quantity: Number(l.quantity),
          ...(l.unit_cost !== '' ? { unit_cost: Number(l.unit_cost) } : {}) })),
      } });
      toast(`Purchase return ${r.purchase_return.return_number} created`); setCreating(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const openDetail = async (id: number) => {
    try { setDetail((await api<any>(`/warehouse/purchase-returns/${id}`)).purchase_return); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const act = async (id: number, action: 'complete' | 'cancel') => {
    try {
      await api(`/warehouse/purchase-returns/${id}/${action}`, { method: 'POST', body: {} });
      toast(`Return ${action}d`); setDetail(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Purchase Returns</h1>
        <p className="page-desc">Return defective or excess stock to suppliers. Stock is deducted only when a return is completed; history is kept immutable.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={openCreate}><Plus size={14} /> New Return</button>
    </div>

    <div className="toolbar">
      <Field label="Status"><select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="">All statuses</option>{['pending', 'completed', 'cancelled'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No purchase returns" /> : <table>
        <thead><tr><th>Return</th><th>Supplier</th><th>Warehouse</th><th>Reason</th><th className="text-right">Total</th><th>Status</th><th>Created</th><th></th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}>
          <td className="mono cell-strong">{r.return_number}</td>
          <td>{r.supplier_name}</td>
          <td><div className="cell-strong">{r.warehouse_name}</div><div className="cell-sub mono">{r.warehouse_code}</div></td>
          <td className="cell-sub">{r.reason || '—'}</td>
          <td className="text-right tabular cell-strong">{money(r.total_cents)}</td>
          <td><Badge value={r.status} /></td>
          <td className="cell-sub">{shortDate(r.created_at)}</td>
          <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => openDetail(r.id)}><Eye size={14} /> View</button></td>
        </tr>)}</tbody>
      </table>}
    </div></div>
    <Pagination page={page} pages={meta.pages} total={meta.total} limit={meta.limit} onChange={setPage} />

    {creating && <Modal title="New Purchase Return" onClose={() => setCreating(false)} large footer={<>
      <button className="btn" onClick={() => setCreating(false)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || !form.supplier_id || !form.warehouse_id || !lines.some((l) => l.item_id)} onClick={create}>Create Return</button>
    </>}>
      <div className="form-grid">
        <Field label="Supplier *"><select value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}>
          <option value="">Select supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <WarehouseSelect warehouses={warehouses} value={form.warehouse_id} onChange={(v) => setForm({ ...form, warehouse_id: v })} label="Warehouse *" />
      </div>
      <div className="card-sub" style={{ fontWeight: 650, margin: '8px 0' }}>Items to return</div>
      {lines.map((l, i) => <div className="row" key={i} style={{ alignItems: 'flex-end', marginBottom: 8 }}>
        <div style={{ flex: 2 }}><ItemSelect items={items} value={l.item_id} onChange={(v) => patchLine(i, { item_id: v })} label={`Item ${i + 1}`} /></div>
        <div style={{ width: 100 }}><Field label="Qty"><input type="number" min={1} value={l.quantity} onChange={(e) => patchLine(i, { quantity: e.target.value })} /></Field></div>
        <div style={{ width: 130 }}><Field label="Unit cost ($)"><input type="number" min={0} step="0.01" value={l.unit_cost} onChange={(e) => patchLine(i, { unit_cost: e.target.value })} placeholder="Item cost" /></Field></div>
        {lines.length > 1 && <button className="btn btn-sm btn-ghost" style={{ marginBottom: 4 }} onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))}><Trash2 size={14} /></button>}
      </div>)}
      <button className="btn btn-sm" onClick={() => setLines((ls) => [...ls, { item_id: '', quantity: 1, unit_cost: '' }])}><Plus size={13} /> Add line</button>
      <div style={{ marginTop: 12 }}><Field label="Reason"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Damaged on arrival / wrong model" /></Field></div>
    </Modal>}

    {detail && <Modal title={`Purchase Return ${detail.return_number}`} onClose={() => setDetail(null)} footer={<>
      {detail.status === 'pending' && <>
        <button className="btn btn-primary" onClick={() => act(detail.id, 'complete')}><RotateCcw size={14} /> Complete & deduct stock</button>
        <button className="btn btn-danger" onClick={() => act(detail.id, 'cancel')}>Cancel Return</button>
      </>}
      <button className="btn" onClick={() => setDetail(null)}>Close</button>
    </>}>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <div><div className="cell-sub">Supplier</div><div className="cell-strong">{detail.supplier_name}</div></div>
        <div><div className="cell-sub">Warehouse</div><div>{detail.warehouse_name} ({detail.warehouse_code})</div></div>
        <div><div className="cell-sub">Status</div><Badge value={detail.status} /></div>
        <div><div className="cell-sub">Total</div><div className="cell-strong">{money(detail.total_cents)}</div></div>
        <div><div className="cell-sub">Created</div><div>{shortDate(detail.created_at)}</div></div>
        <div><div className="cell-sub">Reason</div><div>{detail.reason || '—'}</div></div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Item</th><th className="text-right">Qty</th><th className="text-right">Unit cost</th><th className="text-right">Line total</th></tr></thead>
        <tbody>{detail.items.map((l: any) => <tr key={l.id}>
          <td><div className="cell-strong">{l.item_name}</div><div className="cell-sub mono">{l.sku}</div></td>
          <td className="text-right tabular">{l.quantity}</td><td className="text-right tabular">{money(l.unit_cost_cents)}</td>
          <td className="text-right tabular">{money(l.unit_cost_cents * l.quantity)}</td>
        </tr>)}</tbody></table></div>
    </Modal>}
  </>;
}
