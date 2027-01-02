import React, { useCallback, useEffect, useState } from 'react';
import { CreditCard, Plus } from 'lucide-react';
import { api, money, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { todayInput } from './shared';

export default function SupplierPayments() {
  const toast = useToast();
  const [rows, setRows] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [meta, setMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [page, setPage] = useState(1);
  const [supplierFilter, setSupplierFilter] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<any>({ supplier_id: '', purchase_order_id: '', amount: '', method: 'bank_transfer',
    reference_no: '', paid_at: todayInput(), notes: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '25' });
      if (supplierFilter) qs.set('supplier_id', supplierFilter);
      const r = await api<any>(`/warehouse/supplier-payments?${qs.toString()}`);
      setRows(r.data); setMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, supplierFilter, toast]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<any>('/warehouse/suppliers?limit=200').then((r) => setSuppliers(r.data)).catch(() => {}); }, []);

  const loadOrders = async (supplierId: string) => {
    if (!supplierId) { setOrders([]); return; }
    try {
      const r = await api<any>(`/warehouse/purchase-orders?limit=100&supplier_id=${supplierId}`);
      setOrders(r.data.filter((po: any) => po.status !== 'cancelled' && po.status !== 'draft' && po.total_cents > po.paid_cents));
    } catch { setOrders([]); }
  };
  const openCreate = () => { setForm({ supplier_id: '', purchase_order_id: '', amount: '', method: 'bank_transfer', reference_no: '', paid_at: todayInput(), notes: '' }); setOrders([]); setCreating(true); };
  const submit = async () => {
    setBusy(true);
    try {
      await api('/warehouse/supplier-payments', { method: 'POST', body: {
        supplier_id: Number(form.supplier_id), purchase_order_id: form.purchase_order_id ? Number(form.purchase_order_id) : null,
        amount: Number(form.amount), method: form.method, reference_no: form.reference_no, paid_at: form.paid_at || null, notes: form.notes,
      } });
      toast('Supplier payment recorded'); setCreating(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const selectedOrder = orders.find((o) => String(o.id) === String(form.purchase_order_id));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Supplier Payments</h1>
        <p className="page-desc">Record outgoing payments to suppliers and allocate them against purchase orders. Overpayment is blocked server-side.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={openCreate}><Plus size={14} /> Record Payment</button>
    </div>

    <div className="toolbar">
      <Field label="Supplier"><select value={supplierFilter} onChange={(e) => { setSupplierFilter(e.target.value); setPage(1); }}>
        <option value="">All suppliers</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No supplier payments recorded" /> : <table>
        <thead><tr><th>Date</th><th>Supplier</th><th>Purchase Order</th><th>Method</th><th>Reference</th><th className="text-right">Amount</th><th>Recorded by</th></tr></thead>
        <tbody>{rows.map((p) => <tr key={p.id}>
          <td className="cell-sub">{shortDate(p.paid_at)}</td>
          <td className="cell-strong">{p.supplier_name}</td>
          <td className="mono">{p.po_number || '—'}</td>
          <td><Badge value={p.method} /></td>
          <td className="mono cell-sub">{p.reference_no || '—'}</td>
          <td className="text-right tabular cell-strong">{money(p.amount_cents)}</td>
          <td className="cell-sub">{p.created_by_username || '—'}</td>
        </tr>)}</tbody>
      </table>}
    </div></div>
    <Pagination page={page} pages={meta.pages} total={meta.total} limit={meta.limit} onChange={setPage} />

    {creating && <Modal title="Record Supplier Payment" onClose={() => setCreating(false)} footer={<>
      <button className="btn" onClick={() => setCreating(false)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy || !form.supplier_id || !(Number(form.amount) > 0)} onClick={submit}>
        <CreditCard size={14} /> {busy ? 'Saving…' : 'Record Payment'}
      </button>
    </>}>
      <div className="form-grid">
        <Field label="Supplier *"><select value={form.supplier_id} onChange={(e) => { setForm({ ...form, supplier_id: e.target.value, purchase_order_id: '', amount: '' }); loadOrders(e.target.value); }}>
          <option value="">Select supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Purchase order (optional)"><select value={form.purchase_order_id} onChange={(e) => {
          const po = orders.find((o) => String(o.id) === e.target.value);
          setForm({ ...form, purchase_order_id: e.target.value, amount: po ? ((po.total_cents - po.paid_cents) / 100).toFixed(2) : form.amount });
        }}>
          <option value="">Unallocated / on account</option>
          {orders.map((po) => <option key={po.id} value={po.id}>{po.po_number} — balance {money(po.total_cents - po.paid_cents)}</option>)}
        </select>{selectedOrder && <div className="hint" style={{ marginTop: 4 }}>Outstanding balance: {money(selectedOrder.total_cents - selectedOrder.paid_cents)}</div>}</Field>
        <Field label="Amount ($) *"><input type="number" min={0.01} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
        <Field label="Method"><select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
          {['bank_transfer', 'cash', 'cheque', 'card', 'mobile_wallet', 'other'].map((m) => <option key={m} value={m}>{m.replace(/_/g, ' ')}</option>)}</select></Field>
        <Field label="Reference number"><input value={form.reference_no} onChange={(e) => setForm({ ...form, reference_no: e.target.value })} /></Field>
        <Field label="Paid date"><input type="date" value={form.paid_at} onChange={(e) => setForm({ ...form, paid_at: e.target.value })} /></Field>
      </div>
      <Field label="Notes"><textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
    </Modal>}
  </>;
}
