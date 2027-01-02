import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Download, Plus, Search } from 'lucide-react';
import { api, download, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { useItems, useWarehouses, ItemSelect, WarehouseSelect, parseSerialList } from './shared';

type Mode = 'receive' | 'issue' | 'adjust' | 'damage';

export default function WarehouseStock() {
  const toast = useToast();
  const warehouses = useWarehouses();
  const items = useItems();
  const [rows, setRows] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [whFilter, setWhFilter] = useState('');
  const [search, setSearch] = useState('');
  const [lowOnly, setLowOnly] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [form, setForm] = useState<any>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '25' });
      if (whFilter) qs.set('warehouse_id', whFilter);
      if (search) qs.set('search', search);
      if (lowOnly) qs.set('low_stock', 'true');
      const r = await api<any>(`/warehouse/stock?${qs.toString()}`);
      setRows(r.data); setMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, whFilter, search, lowOnly, toast]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);

  const open = (m: Mode, row?: any) => {
    const defaultWh = row?.warehouse_id || Number(whFilter) || warehouses[0]?.id || '';
    setMode(m);
    setForm({ warehouse_id: defaultWh, item_id: row?.item_id || '', quantity: 1, serial_numbers: '', unit_cost: '',
      batch_no: '', notes: '', reason: '', reference_type: 'manual_issue', reference_id: '' });
  };
  useEffect(() => {
    if (mode && !form.warehouse_id && warehouses.length) setForm((f: any) => ({ ...f, warehouse_id: warehouses[0].id }));
  }, [mode, warehouses]);

  const submit = async () => {
    if (!mode) return;
    setBusy(true);
    try {
      const base = { warehouse_id: Number(form.warehouse_id), item_id: Number(form.item_id) };
      let res: any;
      if (mode === 'receive') {
        res = await api('/warehouse/stock/receive', { method: 'POST', body: { ...base, quantity: Number(form.quantity),
          unit_cost: form.unit_cost === '' ? undefined : Number(form.unit_cost), serial_numbers: parseSerialList(form.serial_numbers),
          batch_no: form.batch_no, notes: form.notes } });
      } else if (mode === 'issue') {
        res = await api('/warehouse/stock/issue', { method: 'POST', body: { ...base, quantity: Number(form.quantity),
          serial_numbers: parseSerialList(form.serial_numbers), reference_type: form.reference_type, reference_id: form.reference_id, notes: form.notes } });
      } else if (mode === 'adjust') {
        res = await api('/warehouse/stock/adjust', { method: 'POST', body: { ...base, quantity_change: Number(form.quantity_change), reason: form.reason } });
      } else {
        res = await api('/warehouse/stock/damage', { method: 'POST', body: { ...base, quantity: Number(form.quantity),
          serial_numbers: parseSerialList(form.serial_numbers), reason: form.reason } });
      }
      toast(`${mode} recorded · new quantity ${res.stock.quantity}`);
      setMode(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };

  const title = mode ? `Stock ${mode.charAt(0).toUpperCase()}${mode.slice(1)}` : '';
  const selectedItem = items.find((i) => i.id === Number(form.item_id));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Warehouse Stock</h1>
        <p className="page-desc">Live per-warehouse stock with receiving, issuing, adjustments and damage tracking. Every change is written to the immutable movement ledger.</p></div>
      <div className="spacer" />
      <div className="row">
        <button className="btn" onClick={() => download('/warehouse/stock/export.csv', 'warehouse-stock.csv')}><Download size={14} /> Export</button>
        <button className="btn" onClick={() => open('adjust')}><Plus size={14} /> Adjust</button>
        <button className="btn" onClick={() => open('issue')}>Issue</button>
        <button className="btn btn-primary" onClick={() => open('receive')}><Plus size={14} /> Receive Stock</button>
      </div>
    </div>

    <div className="toolbar">
      <WarehouseSelect warehouses={warehouses} value={whFilter} onChange={(v) => { setWhFilter(v); setPage(1); }} includeAll label="Warehouse" />
      <Field label="Search"><div className="row" style={{ gap: 6 }}><Search size={15} style={{ color: 'var(--text-muted)' }} />
        <input placeholder="SKU or item name…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div></Field>
      <label className="row" style={{ gap: 6, alignSelf: 'flex-end', paddingBottom: 10 }}>
        <input type="checkbox" checked={lowOnly} onChange={(e) => { setLowOnly(e.target.checked); setPage(1); }} /> Low stock only
      </label>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No stock records match the filters" /> : (
        <table>
          <thead><tr><th>Item</th><th>Warehouse</th><th className="text-right">On Hand</th><th className="text-right">Reserved</th>
            <th className="text-right">Damaged</th><th className="text-right">In Transit</th><th className="text-right">Avg Cost</th><th>Status</th><th></th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}>
            <td><div className="cell-strong">{r.item_name}</div><div className="cell-sub mono">{r.sku} · min {r.min_stock}</div></td>
            <td><div className="cell-strong">{r.warehouse_name}</div><div className="cell-sub mono">{r.warehouse_code}</div></td>
            <td className="text-right tabular cell-strong">{r.quantity}</td>
            <td className="text-right tabular">{r.reserved_qty}</td>
            <td className="text-right tabular">{r.damaged_qty + r.defective_qty}</td>
            <td className="text-right tabular">{r.in_transit_qty}</td>
            <td className="text-right tabular">${(r.avg_cost_cents / 100).toFixed(2)}</td>
            <td><Badge value={r.stock_status} /></td>
            <td><div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn-sm" onClick={() => open('receive', r)}>Receive</button>
              <button className="btn btn-sm" onClick={() => open('issue', r)}>Issue</button>
              <button className="btn btn-sm btn-ghost" title="Mark damaged" onClick={() => open('damage', r)}><AlertTriangle size={13} /></button>
            </div></td>
          </tr>)}</tbody>
        </table>
      )}
    </div></div>
    <Pagination page={page} pages={meta.pages} total={meta.total} limit={meta.limit} onChange={setPage} />

    {mode && <Modal title={title} onClose={() => setMode(null)} footer={<>
      <button className="btn" onClick={() => setMode(null)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || !form.warehouse_id || !form.item_id} onClick={submit}>
        {busy ? 'Saving…' : `Confirm ${mode}`}
      </button>
    </>}>
      <div className="form-grid">
        <WarehouseSelect warehouses={warehouses} value={form.warehouse_id} onChange={(v) => setForm({ ...form, warehouse_id: v })} label="Warehouse *" />
        <ItemSelect items={items} value={form.item_id} onChange={(v) => setForm({ ...form, item_id: v })} label="Item *" />
      </div>
      {mode === 'adjust'
        ? <Field label="Quantity change *" hint="Use a negative number to reduce stock (cannot go below zero)"><input type="number" value={form.quantity_change ?? ''} onChange={(e) => setForm({ ...form, quantity_change: e.target.value })} /></Field>
        : <Field label="Quantity *"><input type="number" min={1} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>}
      {mode === 'receive' && <div className="form-grid">
        <Field label="Unit cost ($)"><input type="number" step="0.01" min={0} value={form.unit_cost} onChange={(e) => setForm({ ...form, unit_cost: e.target.value })} placeholder="Uses last cost if blank" /></Field>
        <Field label="Batch / lot no."><input value={form.batch_no} onChange={(e) => setForm({ ...form, batch_no: e.target.value })} /></Field>
      </div>}
      {mode === 'issue' && <div className="form-grid">
        <Field label="Reference type"><select value={form.reference_type} onChange={(e) => setForm({ ...form, reference_type: e.target.value })}>
          {['manual_issue', 'ticket', 'work_order', 'subscriber', 'project'].map((x) => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Reference ID"><input value={form.reference_id} onChange={(e) => setForm({ ...form, reference_id: e.target.value })} /></Field>
      </div>}
      {(mode === 'receive' || mode === 'issue' || mode === 'damage') && <Field label="Serial numbers" hint={selectedItem?.is_serialized ? `Required: exactly one per unit (${form.quantity || 1})` : 'Optional for non-serialized items. One per line or comma separated.'}>
        <textarea rows={3} value={form.serial_numbers} onChange={(e) => setForm({ ...form, serial_numbers: e.target.value })} placeholder="SN0001&#10;SN0002" />
      </Field>}
      {mode === 'adjust' && <Field label="Reason *"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Cycle count correction" /></Field>}
      {mode === 'damage' && <Field label="Reason"><input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Damaged in storage" /></Field>}
      {mode === 'receive' && <Field label="Notes"><input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>}
    </Modal>}
  </>;
}
