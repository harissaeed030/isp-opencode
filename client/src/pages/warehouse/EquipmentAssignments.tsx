import React, { useCallback, useEffect, useState } from 'react';
import { Eye, Plus, Repeat, Search, Undo2 } from 'lucide-react';
import { api, dateTime, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { useItems, useWarehouses, ItemSelect, WarehouseSelect } from './shared';

export default function EquipmentAssignments() {
  const toast = useToast();
  const warehouses = useWarehouses();
  const items = useItems();
  const [rows, setRows] = useState<any[]>([]);
  const [subs, setSubs] = useState<any[]>([]);
  const [meta, setMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<any>({ subscriber_id: '', item_id: '', warehouse_id: '', serial_number: '', mac_address: '', ownership: 'isp', notes: '' });
  const [detail, setDetail] = useState<any>(null);
  const [action, setAction] = useState<{ type: 'return' | 'replace'; row: any } | null>(null);
  const [actionForm, setActionForm] = useState<any>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '25' });
      if (status) qs.set('status', status);
      if (search) qs.set('q', search);
      const r = await api<any>(`/warehouse/assignments?${qs.toString()}`);
      setRows(r.data); setMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, status, search, toast]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);
  useEffect(() => { api<any>('/subscribers?limit=200').then((r) => setSubs(r.data)).catch(() => {}); }, []);

  const openCreate = () => {
    setForm({ subscriber_id: '', item_id: '', warehouse_id: warehouses.find((w) => w.is_default)?.id || warehouses[0]?.id || '',
      serial_number: '', mac_address: '', ownership: 'isp', notes: '' });
    setCreating(true);
  };
  const create = async () => {
    setBusy(true);
    try {
      const r = await api<any>('/warehouse/assignments', { method: 'POST', body: {
        subscriber_id: Number(form.subscriber_id), item_id: Number(form.item_id), warehouse_id: Number(form.warehouse_id),
        serial_number: form.serial_number, mac_address: form.mac_address, ownership: form.ownership, notes: form.notes,
      } });
      toast(`Assigned ${r.assignment.serial_number}`); setCreating(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const openDetail = async (id: number) => {
    try { setDetail((await api<any>(`/warehouse/assignments/${id}`)).assignment); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const openAction = (type: 'return' | 'replace', row: any) => {
    setAction({ type, row });
    setActionForm(type === 'return'
      ? { condition: 'good', warehouse_id: row.warehouse_id || '', notes: '' }
      : { new_serial_number: '', new_item_id: row.item_id, warehouse_id: row.warehouse_id || '', old_condition: 'damaged', reason: '' });
  };
  const runAction = async () => {
    if (!action) return;
    setBusy(true);
    try {
      if (action.type === 'return') {
        await api(`/warehouse/assignments/${action.row.id}/return`, { method: 'POST', body: {
          condition: actionForm.condition, notes: actionForm.notes,
          warehouse_id: actionForm.condition !== 'lost' && actionForm.warehouse_id ? Number(actionForm.warehouse_id) : undefined,
        } });
        toast(`Equipment marked ${actionForm.condition}`);
      } else {
        await api(`/warehouse/assignments/${action.row.id}/replace`, { method: 'POST', body: {
          new_serial_number: actionForm.new_serial_number, new_item_id: actionForm.new_item_id ? Number(actionForm.new_item_id) : undefined,
          warehouse_id: Number(actionForm.warehouse_id), old_condition: actionForm.old_condition, reason: actionForm.reason,
        } });
        toast('Equipment replaced and new unit assigned');
      }
      setAction(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Equipment Assignments</h1>
        <p className="page-desc">Assign CPE (routers, ONTs, switches) to subscribers, record returns with condition and swap faulty units while keeping serial history.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={openCreate}><Plus size={14} /> Assign Equipment</button>
    </div>

    <div className="toolbar">
      <Field label="Status"><select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
        <option value="">All statuses</option>{['assigned', 'returned', 'replaced'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
      <Field label="Search"><div className="row" style={{ gap: 6 }}><Search size={15} style={{ color: 'var(--text-muted)' }} />
        <input placeholder="Serial, subscriber, account or item…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div></Field>
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No equipment assignments match the filters" /> : <table>
        <thead><tr><th>Serial</th><th>Item</th><th>Subscriber</th><th>Warehouse</th><th>Status</th><th>Assigned</th><th></th></tr></thead>
        <tbody>{rows.map((a) => <tr key={a.id}>
          <td><div className="mono cell-strong">{a.serial_number}</div><div className="cell-sub">{a.mac_address || '—'}</div></td>
          <td><div className="cell-strong">{a.item_name}</div><div className="cell-sub mono">{a.sku}</div></td>
          <td><div className="cell-strong">{a.full_name}</div><div className="cell-sub">{a.account_no} · {a.phone || 'no phone'}</div></td>
          <td className="cell-sub">{a.warehouse_name || '—'}</td>
          <td><Badge value={a.status} />{a.return_condition && a.status !== 'assigned' && <div className="cell-sub">condition: {a.return_condition}</div>}</td>
          <td className="cell-sub">{shortDate(a.assigned_at)}</td>
          <td><div className="row" style={{ justifyContent: 'flex-end' }}>
            <button className="btn btn-sm btn-ghost" title="Details" onClick={() => openDetail(a.id)}><Eye size={14} /></button>
            {a.status === 'assigned' && <>
              <button className="btn btn-sm" onClick={() => openAction('return', a)}><Undo2 size={13} /> Return</button>
              <button className="btn btn-sm" onClick={() => openAction('replace', a)}><Repeat size={13} /> Replace</button>
            </>}
          </div></td>
        </tr>)}</tbody>
      </table>}
    </div></div>
    <Pagination page={page} pages={meta.pages} total={meta.total} limit={meta.limit} onChange={setPage} />

    {creating && <Modal title="Assign Equipment to Subscriber" onClose={() => setCreating(false)} footer={<>
      <button className="btn" onClick={() => setCreating(false)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || !form.subscriber_id || !form.item_id || !form.warehouse_id || !form.serial_number} onClick={create}>
        {busy ? 'Assigning…' : 'Assign Equipment'}
      </button>
    </>}>
      <div className="form-grid">
        <Field label="Subscriber *"><select value={form.subscriber_id} onChange={(e) => setForm({ ...form, subscriber_id: e.target.value })}>
          <option value="">Select subscriber</option>{subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} — {s.full_name}</option>)}</select></Field>
        <WarehouseSelect warehouses={warehouses} value={form.warehouse_id} onChange={(v) => setForm({ ...form, warehouse_id: v })} label="Source warehouse *" />
        <ItemSelect items={items} value={form.item_id} onChange={(v) => setForm({ ...form, item_id: v })} label="Equipment item *" />
        <Field label="Serial number *" hint="For serialized items this must be available in stock at the selected warehouse.">
          <input value={form.serial_number} onChange={(e) => setForm({ ...form, serial_number: e.target.value })} /></Field>
        <Field label="MAC address"><input value={form.mac_address} onChange={(e) => setForm({ ...form, mac_address: e.target.value })} /></Field>
        <Field label="Ownership"><select value={form.ownership} onChange={(e) => setForm({ ...form, ownership: e.target.value })}>
          <option value="isp">ISP owned</option><option value="customer">Customer owned</option></select></Field>
      </div>
      <Field label="Notes"><textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
    </Modal>}

    {detail && <Modal title={`Assignment #${detail.id} — ${detail.serial_number}`} onClose={() => setDetail(null)} footer={<button className="btn" onClick={() => setDetail(null)}>Close</button>}>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <div><div className="cell-sub">Subscriber</div><div className="cell-strong">{detail.full_name} ({detail.account_no})</div></div>
        <div><div className="cell-sub">Item</div><div>{detail.item_name} <span className="cell-sub mono">({detail.sku})</span></div></div>
        <div><div className="cell-sub">Status</div><Badge value={detail.status} /></div>
        <div><div className="cell-sub">Ownership</div><div>{detail.ownership}</div></div>
        <div><div className="cell-sub">Assigned</div><div>{dateTime(detail.assigned_at)}</div></div>
        <div><div className="cell-sub">Returned</div><div>{detail.returned_at ? dateTime(detail.returned_at) : '—'}</div></div>
        <div><div className="cell-sub">Warehouse</div><div>{detail.warehouse_name || '—'}</div></div>
        <div><div className="cell-sub">MAC address</div><div className="mono">{detail.mac_address || '—'}</div></div>
      </div>
      {detail.notes && <div className="hint" style={{ whiteSpace: 'pre-wrap' }}>{detail.notes}</div>}
    </Modal>}

    {action && <Modal title={action.type === 'return' ? `Return ${action.row.serial_number}` : `Replace ${action.row.serial_number}`}
      onClose={() => setAction(null)} footer={<>
        <button className="btn" onClick={() => setAction(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || (action.type === 'replace' && !actionForm.new_serial_number)} onClick={runAction}>
          {busy ? 'Processing…' : action.type === 'return' ? 'Confirm Return' : 'Confirm Replacement'}
        </button>
      </>}>
      {action.type === 'return' ? <>
        <Field label="Condition on return">
          <select value={actionForm.condition} onChange={(e) => setActionForm({ ...actionForm, condition: e.target.value })}>
            {['good', 'damaged', 'defective', 'lost'].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        {actionForm.condition !== 'lost' && <WarehouseSelect warehouses={warehouses} value={actionForm.warehouse_id} onChange={(v) => setActionForm({ ...actionForm, warehouse_id: v })} label="Return to warehouse" />}
        <Field label="Notes"><textarea rows={2} value={actionForm.notes} onChange={(e) => setActionForm({ ...actionForm, notes: e.target.value })} /></Field>
        <div className="hint">Good units go back to sellable stock; damaged/defective units are tracked in separate buckets; lost units are written off.</div>
      </> : <>
        <Field label="New serial number *"><input value={actionForm.new_serial_number} onChange={(e) => setActionForm({ ...actionForm, new_serial_number: e.target.value })} /></Field>
        <div className="form-grid">
          <ItemSelect items={items} value={actionForm.new_item_id} onChange={(v) => setActionForm({ ...actionForm, new_item_id: v })} label="Replacement item" />
          <WarehouseSelect warehouses={warehouses} value={actionForm.warehouse_id} onChange={(v) => setActionForm({ ...actionForm, warehouse_id: v })} label="Warehouse" />
        </div>
        <Field label="Condition of returned unit">
          <select value={actionForm.old_condition} onChange={(e) => setActionForm({ ...actionForm, old_condition: e.target.value })}>
            {['good', 'damaged', 'defective', 'lost'].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </Field>
        <Field label="Reason"><input value={actionForm.reason} onChange={(e) => setActionForm({ ...actionForm, reason: e.target.value })} placeholder="No signal / faulty LAN port" /></Field>
      </>}
    </Modal>}
  </>;
}
