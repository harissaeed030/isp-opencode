import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, Eye, Plus, Send, Trash2 } from 'lucide-react';
import { api, dateTime, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { useItems, useWarehouses, ItemSelect, WarehouseSelect } from './shared';

type Line = { item_id: string; quantity: number | string };

export default function StockTransfers() {
  const toast = useToast();
  const warehouses = useWarehouses();
  const items = useItems();
  const [rows, setRows] = useState<any[]>([]);
  const [stats, setStats] = useState({ total: 0, pages: 1, limit: 25 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<any>({ from_warehouse_id: '', to_warehouse_id: '', notes: '' });
  const [lines, setLines] = useState<Line[]>([{ item_id: '', quantity: 1 }]);
  const [action, setAction] = useState<{ type: string; transfer: any } | null>(null);
  const [actionForm, setActionForm] = useState<any>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '25' });
      if (status) qs.set('status', status);
      const r = await api<any>(`/warehouse/transfers?${qs.toString()}`);
      setRows(r.data); setStats({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, status, toast]);
  useEffect(() => { load(); }, [load]);

  const openDetail = async (id: number) => {
    try {
      const r = await api<any>(`/warehouse/transfers/${id}`);
      setDetail(r);
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const create = async () => {
    setBusy(true);
    try {
      await api('/warehouse/transfers', { method: 'POST', body: {
        from_warehouse_id: Number(form.from_warehouse_id), to_warehouse_id: Number(form.to_warehouse_id),
        notes: form.notes, items: lines.filter((l) => l.item_id).map((l) => ({ item_id: Number(l.item_id), quantity: Number(l.quantity) })),
      } });
      toast('Transfer request created'); setCreating(false); setLines([{ item_id: '', quantity: 1 }]);
      setForm({ from_warehouse_id: '', to_warehouse_id: '', notes: '' }); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };

  const openAction = (type: string, transfer: any) => {
    setAction({ type, transfer });
    if (type === 'dispatch' || type === 'receive') {
      setActionForm({
        items: transfer.items.filter((l: any) => type === 'dispatch' ? l.quantity - l.dispatched_qty > 0 : l.dispatched_qty - l.received_qty > 0)
          .map((l: any) => ({ item_id: l.item_id, sku: l.sku, item_name: l.item_name, is_serialized: l.is_serialized,
            max: type === 'dispatch' ? l.quantity - l.dispatched_qty : l.dispatched_qty - l.received_qty,
            quantity: type === 'dispatch' ? l.quantity - l.dispatched_qty : l.dispatched_qty - l.received_qty,
            damaged_qty: 0, serial_numbers: '' })),
      });
    } else setActionForm({ reason: '' });
  };

  const runAction = async () => {
    if (!action) return;
    setBusy(true);
    try {
      const { type, transfer } = action;
      let body: any = {};
      if (type === 'dispatch') body = { items: actionForm.items.map((l: any) => ({ item_id: l.item_id, quantity: Number(l.quantity), serial_numbers: l.serial_numbers })) };
      else if (type === 'receive') body = { items: actionForm.items.map((l: any) => ({ item_id: l.item_id, quantity: Number(l.quantity), damaged_qty: Number(l.damaged_qty || 0) })) };
      else if (type === 'cancel' || type === 'approve') body = actionForm;
      const r = await api<any>(`/warehouse/transfers/${transfer.id}/${type}`, { method: 'POST', body });
      toast(`Transfer ${r.transfer.transfer_number}: ${type} succeeded`);
      setAction(null); load();
      if (detail?.transfer?.id === transfer.id) openDetail(transfer.id);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };

  const patchLine = (i: number, patch: any) => setLines((ls) => ls.map((l, idx) => idx === i ? { ...l, ...patch } : l));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Stock Transfers</h1>
        <p className="page-desc">Move stock between warehouses with approval, partial dispatch and partial receiving. Serialized items travel by serial number.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={14} /> New Transfer</button>
    </div>

    <div className="toolbar">
      <Field label="Status"><select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="">All statuses</option>
        {['pending', 'approved', 'in_transit', 'partially_received', 'received', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}
      </select></Field>
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No stock transfers yet" /> : <table>
        <thead><tr><th>Transfer</th><th>From</th><th>To</th><th>Status</th><th className="text-right">Lines</th><th>Created</th><th></th></tr></thead>
        <tbody>{rows.map((t) => <tr key={t.id}>
          <td><div className="cell-strong mono">{t.transfer_number}</div><div className="cell-sub">by {t.requested_by_username || 'system'}</div></td>
          <td><div className="cell-strong">{t.from_name}</div><div className="cell-sub mono">{t.from_code}</div></td>
          <td><div className="cell-strong">{t.to_name}</div><div className="cell-sub mono">{t.to_code}</div></td>
          <td><Badge value={t.status} /></td>
          <td className="text-right tabular">{t.line_count}</td>
          <td className="cell-sub">{shortDate(t.created_at)}</td>
          <td><div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-sm btn-ghost" onClick={() => openDetail(t.id)}><Eye size={14} /> View</button>
          </div></td>
        </tr>)}</tbody>
      </table>}
    </div></div>
    <Pagination page={page} pages={stats.pages} total={stats.total} limit={stats.limit} onChange={setPage} />

    {creating && <Modal title="New Stock Transfer" onClose={() => setCreating(false)} large footer={<>
      <button className="btn" onClick={() => setCreating(false)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || !form.from_warehouse_id || !form.to_warehouse_id} onClick={create}>Create Transfer</button>
    </>}>
      <div className="form-grid">
        <WarehouseSelect warehouses={warehouses} value={form.from_warehouse_id} onChange={(v) => setForm({ ...form, from_warehouse_id: v })} label="From warehouse *" />
        <WarehouseSelect warehouses={warehouses} value={form.to_warehouse_id} onChange={(v) => setForm({ ...form, to_warehouse_id: v })} label="To warehouse *" />
      </div>
      <div className="card-sub" style={{ fontWeight: 650, margin: '8px 0' }}>Items</div>
      {lines.map((l, i) => <div className="row" key={i} style={{ alignItems: 'flex-end', marginBottom: 8 }}>
        <div style={{ flex: 2 }}><ItemSelect items={items} value={l.item_id} onChange={(v) => patchLine(i, { item_id: v })} label={`Item ${i + 1}`} /></div>
        <div style={{ width: 110 }}><Field label="Quantity"><input type="number" min={1} value={l.quantity} onChange={(e) => patchLine(i, { quantity: e.target.value })} /></Field></div>
        {lines.length > 1 && <button className="btn btn-sm btn-ghost" style={{ marginBottom: 4 }} onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))}><Trash2 size={14} /></button>}
      </div>)}
      <button className="btn btn-sm" onClick={() => setLines((ls) => [...ls, { item_id: '', quantity: 1 }])}><Plus size={13} /> Add line</button>
      <div style={{ marginTop: 12 }}><Field label="Notes"><textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field></div>
    </Modal>}

    {detail && <Modal title={`Transfer ${detail.transfer.transfer_number}`} onClose={() => setDetail(null)} large footer={<>
      {detail.transfer.status === 'pending' && <button className="btn btn-primary" onClick={() => openAction('approve', detail.transfer)}>Approve</button>}
      {detail.transfer.status === 'approved' && <button className="btn btn-primary" onClick={() => openAction('dispatch', detail.transfer)}><Send size={14} /> Dispatch</button>}
      {detail.transfer.status === 'in_transit' && <button className="btn btn-primary" onClick={() => openAction('receive', detail.transfer)}>Receive</button>}
      {['pending', 'approved'].includes(detail.transfer.status) && <button className="btn btn-danger" onClick={() => openAction('cancel', detail.transfer)}>Cancel</button>}
      <button className="btn" onClick={() => setDetail(null)}>Close</button>
    </>}>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <div><div className="cell-sub">From</div><div className="cell-strong">{detail.transfer.from_name} ({detail.transfer.from_code})</div></div>
        <div><div className="cell-sub">To</div><div className="cell-strong">{detail.transfer.to_name} ({detail.transfer.to_code})</div></div>
        <div><div className="cell-sub">Status</div><Badge value={detail.transfer.status} /></div>
        <div><div className="cell-sub">Requested / Approved</div><div>{shortDate(detail.transfer.requested_at)} · {detail.transfer.approved_by_username || '—'}</div></div>
      </div>
      {detail.transfer.notes && <div className="hint" style={{ marginBottom: 10, whiteSpace: 'pre-wrap' }}>{detail.transfer.notes}</div>}
      <div className="table-wrap" style={{ marginBottom: 14 }}><table>
        <thead><tr><th>Item</th><th className="text-right">Requested</th><th className="text-right">Dispatched</th><th className="text-right">Received</th></tr></thead>
        <tbody>{detail.transfer.items.map((l: any) => <tr key={l.id}>
          <td><div className="cell-strong">{l.item_name}</div><div className="cell-sub mono">{l.sku}</div></td>
          <td className="text-right tabular">{l.quantity}</td><td className="text-right tabular">{l.dispatched_qty}</td><td className="text-right tabular">{l.received_qty}</td>
        </tr>)}</tbody>
      </table></div>
      {detail.activity?.length > 0 && <>
        <div className="card-sub" style={{ fontWeight: 650, marginBottom: 6 }}>Audit trail</div>
        <div className="table-wrap"><table><thead><tr><th>When</th><th>Action</th><th>Details</th></tr></thead>
          <tbody>{detail.activity.map((a: any) => <tr key={a.id}>
            <td className="cell-sub">{dateTime(a.created_at)}</td><td className="mono cell-sub">{a.action}</td>
            <td className="cell-sub">{a.details || '—'}</td>
          </tr>)}</tbody></table></div>
      </>}
    </Modal>}

    {action && <Modal title={`${action.type.charAt(0).toUpperCase()}${action.type.slice(1)} ${action.transfer.transfer_number}`}
      onClose={() => setAction(null)} footer={<>
        <button className="btn" onClick={() => setAction(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={runAction}>{busy ? 'Working…' : `Confirm ${action.type}`}</button>
      </>}>
      {(action.type === 'dispatch' || action.type === 'receive') && actionForm.items?.map((l: any, i: number) => <div key={l.item_id} className="card" style={{ padding: 12, marginBottom: 10 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
          <div><div className="cell-strong">{l.item_name}</div><div className="cell-sub mono">{l.sku} · up to {l.max}</div></div>
        </div>
        <div className="form-grid">
          <Field label={action.type === 'dispatch' ? 'Dispatch quantity' : 'Received quantity'}>
            <input type="number" min={1} max={l.max} value={l.quantity}
              onChange={(e) => setActionForm({ ...actionForm, items: actionForm.items.map((x: any, idx: number) => idx === i ? { ...x, quantity: e.target.value } : x) })} />
          </Field>
          {action.type === 'receive' && <Field label="Damaged in transit">
            <input type="number" min={0} max={l.quantity} value={l.damaged_qty}
              onChange={(e) => setActionForm({ ...actionForm, items: actionForm.items.map((x: any, idx: number) => idx === i ? { ...x, damaged_qty: e.target.value } : x) })} />
          </Field>}
        </div>
        {action.type === 'dispatch' && l.is_serialized && <Field label="Serial numbers" hint="Optional — leave blank to auto-pick available serials in source warehouse.">
          <textarea rows={2} value={l.serial_numbers} onChange={(e) => setActionForm({ ...actionForm, items: actionForm.items.map((x: any, idx: number) => idx === i ? { ...x, serial_numbers: e.target.value } : x) })} />
        </Field>}
      </div>)}
      {action.type === 'approve' && <p style={{ margin: 0 }}>Approve this transfer? Stock will be checked again at dispatch time.</p>}
      {action.type === 'cancel' && <Field label="Cancellation reason"><input value={actionForm.reason || ''} onChange={(e) => setActionForm({ ...actionForm, reason: e.target.value })} /></Field>}
    </Modal>}
  </>;
}
