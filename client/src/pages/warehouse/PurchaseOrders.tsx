import React, { useCallback, useEffect, useState } from 'react';
import { Check, Eye, PackageCheck, Plus, Search, Trash2, X } from 'lucide-react';
import { api, dateTime, money, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { useItems, useWarehouses, ItemSelect, WarehouseSelect, todayInput } from './shared';

type PoLine = { item_id: string; quantity: number | string; unit_cost: number | string };

export default function PurchaseOrders() {
  const toast = useToast();
  const warehouses = useWarehouses();
  const items = useItems();
  const [rows, setRows] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [meta, setMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<any>({ supplier_id: '', warehouse_id: '', tax_rate: 0, expected_at: '', notes: '' });
  const [lines, setLines] = useState<PoLine[]>([{ item_id: '', quantity: 1, unit_cost: '' }]);
  const [detail, setDetail] = useState<any>(null);
  const [grnFor, setGrnFor] = useState<any>(null);
  const [grnForm, setGrnForm] = useState<any>({ invoice_number: '', notes: '', items: [] });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '25' });
      if (status) qs.set('status', status);
      if (search) qs.set('q', search);
      const r = await api<any>(`/warehouse/purchase-orders?${qs.toString()}`);
      setRows(r.data); setMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, status, search, toast]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);
  useEffect(() => { api<any>('/warehouse/suppliers?limit=200&active=true').then((r) => setSuppliers(r.data)).catch(() => {}); }, []);

  const openCreate = () => {
    setForm({ supplier_id: '', warehouse_id: warehouses.find((w) => w.is_default)?.id || warehouses[0]?.id || '', tax_rate: 0, expected_at: todayInput(), notes: '' });
    setLines([{ item_id: '', quantity: 1, unit_cost: '' }]);
    setCreating(true);
  };
  const patchLine = (i: number, patch: any) => setLines((ls) => ls.map((l, idx) => idx === i ? { ...l, ...patch } : l));
  const create = async () => {
    setBusy(true);
    try {
      const body = { ...form, supplier_id: Number(form.supplier_id), warehouse_id: Number(form.warehouse_id), tax_rate: Number(form.tax_rate || 0),
        expected_at: form.expected_at || null,
        items: lines.filter((l) => l.item_id).map((l) => ({ item_id: Number(l.item_id), quantity: Number(l.quantity), unit_cost: Number(l.unit_cost || 0) })) };
      const r = await api<any>('/warehouse/purchase-orders', { method: 'POST', body });
      toast(`Purchase order ${r.purchase_order.po_number} created (draft)`); setCreating(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };

  const openDetail = async (id: number) => {
    try { setDetail(await api<any>(`/warehouse/purchase-orders/${id}`)); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const act = async (id: number, action: 'approve' | 'cancel') => {
    try {
      await api(`/warehouse/purchase-orders/${id}/${action}`, { method: 'POST', body: {} });
      toast(`Purchase order ${action}d`); load(); if (detail?.purchase_order?.id === id) openDetail(id);
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const openGrn = (po: any) => {
    setGrnFor(po);
    setGrnForm({
      invoice_number: '', notes: '',
      items: po.items.filter((l: any) => l.pending_qty > 0).map((l: any) => ({
        po_item_id: l.id, sku: l.sku, item_name: l.item_name, is_serialized: l.is_serialized, pending: l.pending_qty,
        quantity: l.pending_qty, unit_cost: (l.unit_cost_cents / 100).toFixed(2), batch_no: '', serial_numbers: '',
      })),
    });
  };
  const submitGrn = async () => {
    if (!grnFor) return;
    setBusy(true);
    try {
      const body = {
        invoice_number: grnForm.invoice_number, notes: grnForm.notes,
        items: grnForm.items.filter((l: any) => Number(l.quantity) > 0).map((l: any) => ({
          po_item_id: l.po_item_id, quantity: Number(l.quantity), unit_cost: Number(l.unit_cost),
          batch_no: l.batch_no, serial_numbers: l.serial_numbers.split(/[\n,]+/).map((s: string) => s.trim()).filter(Boolean),
        })),
      };
      const r = await api<any>(`/warehouse/purchase-orders/${grnFor.id}/grn`, { method: 'POST', body });
      toast(`Goods received note ${r.grn.grn_number} posted`); setGrnFor(null); load();
      if (detail?.purchase_order?.id === grnFor.id) openDetail(grnFor.id);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const patchGrnLine = (i: number, patch: any) => setGrnForm({ ...grnForm, items: grnForm.items.map((x: any, idx: number) => idx === i ? { ...x, ...patch } : x) });
  const subtotal = lines.reduce((a, l) => a + (Number(l.quantity) || 0) * (Number(l.unit_cost) || 0), 0);
  const tax = subtotal * (Number(form.tax_rate) || 0) / 100;

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Purchase Orders</h1>
        <p className="page-desc">Draft, approve and receive purchase orders. Receiving creates GRNs, updates weighted stock cost and registers serials.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={openCreate}><Plus size={14} /> New Purchase Order</button>
    </div>

    <div className="toolbar">
      <Field label="Status"><select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="">All statuses</option>
        {['draft', 'approved', 'partially_received', 'received', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
      </select></Field>
      <Field label="Search"><div className="row" style={{ gap: 6 }}><Search size={15} style={{ color: 'var(--text-muted)' }} />
        <input placeholder="PO number or supplier…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div></Field>
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No purchase orders found" /> : <table>
        <thead><tr><th>PO</th><th>Supplier</th><th>Warehouse</th><th>Status</th><th className="text-right">Total</th><th className="text-right">Paid</th><th>Expected</th><th></th></tr></thead>
        <tbody>{rows.map((po) => <tr key={po.id}>
          <td><div className="cell-strong mono">{po.po_number}</div><div className="cell-sub">{shortDate(po.created_at)} · {po.line_count} lines</div></td>
          <td>{po.supplier_name}</td>
          <td><div className="cell-strong">{po.warehouse_name}</div><div className="cell-sub mono">{po.warehouse_code}</div></td>
          <td><Badge value={po.status} /></td>
          <td className="text-right tabular cell-strong">{money(po.total_cents)}</td>
          <td className="text-right tabular">{money(po.paid_cents)}</td>
          <td className="cell-sub">{shortDate(po.expected_at)}</td>
          <td><div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-sm btn-ghost" onClick={() => openDetail(po.id)}><Eye size={14} /> View</button>
          </div></td>
        </tr>)}</tbody>
      </table>}
    </div></div>
    <Pagination page={page} pages={meta.pages} total={meta.total} limit={meta.limit} onChange={setPage} />

    {creating && <Modal title="New Purchase Order" onClose={() => setCreating(false)} large footer={<>
      <button className="btn" onClick={() => setCreating(false)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || !form.supplier_id || !form.warehouse_id || !lines.some((l) => l.item_id)} onClick={create}>Create Draft PO</button>
    </>}>
      <div className="form-grid-3">
        <Field label="Supplier *"><select value={form.supplier_id} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })}>
          <option value="">Select supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <WarehouseSelect warehouses={warehouses} value={form.warehouse_id} onChange={(v) => setForm({ ...form, warehouse_id: v })} label="Receive into warehouse *" />
        <Field label="Expected date"><input type="date" value={form.expected_at} onChange={(e) => setForm({ ...form, expected_at: e.target.value })} /></Field>
      </div>
      <div className="card-sub" style={{ fontWeight: 650, margin: '8px 0' }}>Order lines</div>
      {lines.map((l, i) => <div className="row" key={i} style={{ alignItems: 'flex-end', marginBottom: 8 }}>
        <div style={{ flex: 2 }}><ItemSelect items={items} value={l.item_id} onChange={(v) => patchLine(i, { item_id: v })} label={`Item ${i + 1}`} /></div>
        <div style={{ width: 100 }}><Field label="Qty"><input type="number" min={1} value={l.quantity} onChange={(e) => patchLine(i, { quantity: e.target.value })} /></Field></div>
        <div style={{ width: 130 }}><Field label="Unit cost ($)"><input type="number" min={0} step="0.01" value={l.unit_cost} onChange={(e) => patchLine(i, { unit_cost: e.target.value })} /></Field></div>
        {lines.length > 1 && <button className="btn btn-sm btn-ghost" style={{ marginBottom: 4 }} onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))}><Trash2 size={14} /></button>}
      </div>)}
      <button className="btn btn-sm" onClick={() => setLines((ls) => [...ls, { item_id: '', quantity: 1, unit_cost: '' }])}><Plus size={13} /> Add line</button>
      <div className="form-grid" style={{ marginTop: 12 }}>
        <Field label="Tax rate (%)"><input type="number" min={0} max={100} step="0.01" value={form.tax_rate} onChange={(e) => setForm({ ...form, tax_rate: e.target.value })} /></Field>
        <Field label="Notes"><input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      </div>
      <div className="row" style={{ justifyContent: 'flex-end', gap: 20, marginTop: 8 }}>
        <span className="cell-sub">Subtotal <strong>{money(Math.round(subtotal * 100))}</strong></span>
        <span className="cell-sub">Tax <strong>{money(Math.round(tax * 100))}</strong></span>
        <span>Total <strong>{money(Math.round((subtotal + tax) * 100))}</strong></span>
      </div>
    </Modal>}

    {detail && <Modal title={`Purchase Order ${detail.purchase_order.po_number}`} onClose={() => setDetail(null)} large footer={<>
      {detail.purchase_order.status === 'draft' && <>
        <button className="btn btn-primary" onClick={() => act(detail.purchase_order.id, 'approve')}><Check size={14} /> Approve</button>
        <button className="btn btn-danger" onClick={() => act(detail.purchase_order.id, 'cancel')}><X size={14} /> Cancel</button>
      </>}
      {['approved', 'partially_received'].includes(detail.purchase_order.status) &&
        <button className="btn btn-primary" onClick={() => openGrn(detail.purchase_order)}><PackageCheck size={14} /> Receive Goods</button>}
      <button className="btn" onClick={() => setDetail(null)}>Close</button>
    </>}>
      <div className="grid grid-3" style={{ marginBottom: 12 }}>
        <div><div className="cell-sub">Supplier</div><div className="cell-strong">{detail.purchase_order.supplier_name}</div></div>
        <div><div className="cell-sub">Warehouse</div><div className="cell-strong">{detail.purchase_order.warehouse_name} ({detail.purchase_order.warehouse_code})</div></div>
        <div><div className="cell-sub">Status</div><Badge value={detail.purchase_order.status} /></div>
        <div><div className="cell-sub">Total</div><div className="cell-strong">{money(detail.purchase_order.total_cents)}</div></div>
        <div><div className="cell-sub">Paid</div><div>{money(detail.purchase_order.paid_cents)}</div></div>
        <div><div className="cell-sub">Expected</div><div>{shortDate(detail.purchase_order.expected_at)}</div></div>
      </div>
      {detail.purchase_order.notes && <div className="hint" style={{ marginBottom: 10 }}>{detail.purchase_order.notes}</div>}
      <div className="table-wrap" style={{ marginBottom: 14 }}><table>
        <thead><tr><th>Item</th><th className="text-right">Ordered</th><th className="text-right">Received</th><th className="text-right">Pending</th><th className="text-right">Unit cost</th><th className="text-right">Line total</th></tr></thead>
        <tbody>{detail.purchase_order.items.map((l: any) => <tr key={l.id}>
          <td><div className="cell-strong">{l.item_name}</div><div className="cell-sub mono">{l.sku}</div></td>
          <td className="text-right tabular">{l.quantity}</td><td className="text-right tabular">{l.received_qty}</td>
          <td className="text-right tabular cell-strong">{l.pending_qty}</td>
          <td className="text-right tabular">{money(l.unit_cost_cents)}</td><td className="text-right tabular">{money(l.unit_cost_cents * l.quantity)}</td>
        </tr>)}</tbody></table></div>
      {detail.purchase_order.grns?.length > 0 && <>
        <div className="card-sub" style={{ fontWeight: 650, marginBottom: 6 }}>Goods received notes</div>
        <div className="table-wrap" style={{ marginBottom: 12 }}><table>
          <thead><tr><th>GRN</th><th>Invoice</th><th>Received</th></tr></thead>
          <tbody>{detail.purchase_order.grns.map((g: any) => <tr key={g.id}>
            <td className="mono cell-strong">{g.grn_number}</td><td>{g.invoice_number || '—'}</td><td className="cell-sub">{dateTime(g.received_at)}</td>
          </tr>)}</tbody></table></div>
      </>}
    </Modal>}

    {grnFor && <Modal title={`Receive Goods — ${grnFor.po_number}`} onClose={() => setGrnFor(null)} large footer={<>
      <button className="btn" onClick={() => setGrnFor(null)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || !grnForm.items.some((l: any) => Number(l.quantity) > 0)} onClick={submitGrn}>
        {busy ? 'Posting…' : 'Post GRN'}
      </button>
    </>}>
      <div className="form-grid">
        <Field label="Supplier invoice number"><input value={grnForm.invoice_number} onChange={(e) => setGrnForm({ ...grnForm, invoice_number: e.target.value })} /></Field>
        <Field label="Notes"><input value={grnForm.notes} onChange={(e) => setGrnForm({ ...grnForm, notes: e.target.value })} /></Field>
      </div>
      {grnForm.items.map((l: any, i: number) => <div key={l.po_item_id} className="card" style={{ padding: 12, marginBottom: 10 }}>
        <div className="cell-strong" style={{ marginBottom: 8 }}>{l.item_name} <span className="cell-sub mono">({l.sku}) · {l.pending} pending</span></div>
        <div className="form-grid-3">
          <Field label="Receive qty *"><input type="number" min={1} max={l.pending} value={l.quantity} onChange={(e) => patchGrnLine(i, { quantity: e.target.value })} /></Field>
          <Field label="Unit cost ($)"><input type="number" min={0} step="0.01" value={l.unit_cost} onChange={(e) => patchGrnLine(i, { unit_cost: e.target.value })} /></Field>
          <Field label="Batch / lot"><input value={l.batch_no} onChange={(e) => patchGrnLine(i, { batch_no: e.target.value })} /></Field>
        </div>
        {l.is_serialized && <Field label="Serial numbers *" hint={`One per unit received (${l.quantity})`}>
          <textarea rows={2} value={l.serial_numbers} onChange={(e) => patchGrnLine(i, { serial_numbers: e.target.value })} placeholder="SN0001&#10;SN0002" />
        </Field>}
      </div>)}
    </Modal>}
  </>;
}
