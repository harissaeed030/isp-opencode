import React, { useCallback, useEffect, useState } from 'react';
import { Eye, Search } from 'lucide-react';
import { api, dateTime, money, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { WarehouseSelect, useWarehouses } from './shared';

export default function GoodsReceived() {
  const toast = useToast();
  const warehouses = useWarehouses();
  const [rows, setRows] = useState<any[]>([]);
  const [meta, setMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [wh, setWh] = useState('');
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(page), limit: '25' });
      if (search) qs.set('q', search);
      if (wh) qs.set('warehouse_id', wh);
      const r = await api<any>(`/warehouse/goods-received?${qs.toString()}`);
      setRows(r.data); setMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [page, search, wh, toast]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);

  const open = async (id: number) => {
    try { setDetail((await api<any>(`/warehouse/goods-received/${id}`)).grn); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Goods Received</h1>
        <p className="page-desc">Immutable goods received notes linked to purchase orders, with received serials and batch/warranty data.</p></div>
    </div>

    <div className="toolbar">
      <WarehouseSelect warehouses={warehouses} value={wh} onChange={(v) => { setWh(v); setPage(1); }} includeAll />
      <Field label="Search"><div className="row" style={{ gap: 6 }}><Search size={15} style={{ color: 'var(--text-muted)' }} />
        <input placeholder="GRN, invoice or PO number…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} /></div></Field>
      <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No goods received yet" /> : <table>
        <thead><tr><th>GRN</th><th>Purchase Order</th><th>Supplier</th><th>Warehouse</th><th>Invoice</th><th className="text-right">Lines</th><th>Received</th><th></th></tr></thead>
        <tbody>{rows.map((g) => <tr key={g.id}>
          <td className="mono cell-strong">{g.grn_number}</td>
          <td className="mono">{g.po_number}</td>
          <td>{g.supplier_name}</td>
          <td><div className="cell-strong">{g.warehouse_name}</div><div className="cell-sub mono">{g.warehouse_code}</div></td>
          <td className="cell-sub">{g.invoice_number || '—'}</td>
          <td className="text-right tabular">{g.line_count}</td>
          <td className="cell-sub">{shortDate(g.received_at)}</td>
          <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => open(g.id)}><Eye size={14} /> View</button></td>
        </tr>)}</tbody>
      </table>}
    </div></div>
    <Pagination page={page} pages={meta.pages} total={meta.total} limit={meta.limit} onChange={setPage} />

    {detail && <Modal title={`Goods Received ${detail.grn_number}`} onClose={() => setDetail(null)} large footer={<button className="btn" onClick={() => setDetail(null)}>Close</button>}>
      <div className="grid grid-3" style={{ marginBottom: 14 }}>
        <div><div className="cell-sub">Purchase order</div><div className="cell-strong mono">{detail.po_number}</div></div>
        <div><div className="cell-sub">Supplier</div><div>{detail.supplier_name}</div></div>
        <div><div className="cell-sub">Warehouse</div><div>{detail.warehouse_name} ({detail.warehouse_code})</div></div>
        <div><div className="cell-sub">Invoice</div><div>{detail.invoice_number || '—'}</div></div>
        <div><div className="cell-sub">Received</div><div>{dateTime(detail.received_at)}</div></div>
        <div><div className="cell-sub">Received by</div><div>{detail.received_by_username || '—'}</div></div>
      </div>
      {detail.notes && <div className="hint" style={{ marginBottom: 10 }}>{detail.notes}</div>}
      <div className="table-wrap"><table>
        <thead><tr><th>Item</th><th className="text-right">Qty</th><th className="text-right">Unit cost</th><th>Batch</th><th>Warranty</th><th>Serials</th></tr></thead>
        <tbody>{detail.items.map((l: any) => <tr key={l.id}>
          <td><div className="cell-strong">{l.item_name}</div><div className="cell-sub mono">{l.sku}</div></td>
          <td className="text-right tabular">{l.quantity}</td><td className="text-right tabular">{money(l.unit_cost_cents)}</td>
          <td className="mono cell-sub">{l.batch_no || '—'}</td><td className="cell-sub">{shortDate(l.warranty_expires_at)}</td>
          <td className="mono cell-sub" style={{ maxWidth: 260, whiteSpace: 'normal' }}>{l.serial_numbers?.length ? l.serial_numbers.join(', ') : '—'}</td>
        </tr>)}</tbody></table></div>
    </Modal>}
  </>;
}
