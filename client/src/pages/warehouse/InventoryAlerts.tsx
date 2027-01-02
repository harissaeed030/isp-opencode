import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, BellRing, Download, FileBarChart, Search, ShieldCheck } from 'lucide-react';
import { api, dateTime, download, money, shortDate } from '../../api';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../../components/ui';
import { Kpi, useItems, useWarehouses, ItemSelect, WarehouseSelect } from './shared';

type Tab = 'alerts' | 'reports' | 'serials';

export default function InventoryAlerts() {
  const toast = useToast();
  const warehouses = useWarehouses();
  const items = useItems();
  const [tab, setTab] = useState<Tab>('alerts');

  // Alerts
  const [alerts, setAlerts] = useState<any[]>([]);
  const [alertMeta, setAlertMeta] = useState({ total: 0, pages: 1, limit: 25, open_count: 0 });
  const [alertPage, setAlertPage] = useState(1);
  const [alertStatus, setAlertStatus] = useState('open');
  const [alertSeverity, setAlertSeverity] = useState('');
  const [alertWh, setAlertWh] = useState('');
  const [evaluating, setEvaluating] = useState(false);

  // Reports
  const [valuation, setValuation] = useState<any>(null);
  const [movements, setMovements] = useState<any[]>([]);
  const [lowStock, setLowStock] = useState<any>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [reportWh, setReportWh] = useState('');
  const [loadingReports, setLoadingReports] = useState(false);

  // Serials
  const [serials, setSerials] = useState<any[]>([]);
  const [serialMeta, setSerialMeta] = useState({ total: 0, pages: 1, limit: 25 });
  const [serialPage, setSerialPage] = useState(1);
  const [serialStatus, setSerialStatus] = useState('');
  const [serialWh, setSerialWh] = useState('');
  const [serialItem, setSerialItem] = useState('');
  const [serialQ, setSerialQ] = useState('');
  const [serialDetail, setSerialDetail] = useState<any>(null);

  const loadAlerts = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(alertPage), limit: '25' });
      if (alertStatus) qs.set('status', alertStatus);
      if (alertSeverity) qs.set('severity', alertSeverity);
      if (alertWh) qs.set('warehouse_id', alertWh);
      const r = await api<any>(`/warehouse/alerts?${qs.toString()}`);
      setAlerts(r.data); setAlertMeta({ total: r.total, pages: r.pages, limit: r.limit, open_count: r.open_count });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [alertPage, alertStatus, alertSeverity, alertWh, toast]);
  useEffect(() => { if (tab === 'alerts') loadAlerts(); }, [tab, loadAlerts]);

  const loadReports = useCallback(async () => {
    setLoadingReports(true);
    try {
      const qs = reportWh ? `?warehouse_id=${reportWh}` : '';
      const mqs = new URLSearchParams();
      if (from) mqs.set('from', from); if (to) mqs.set('to', to);
      const [v, m, l] = await Promise.all([
        api<any>(`/warehouse/reports/valuation${qs}`),
        api<any>(`/warehouse/reports/movement-summary?${mqs.toString()}`),
        api<any>(`/warehouse/reports/low-stock${qs}`),
      ]);
      setValuation(v); setMovements(m.data); setLowStock(l);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setLoadingReports(false); }
  }, [reportWh, from, to, toast]);
  useEffect(() => { if (tab === 'reports') loadReports(); }, [tab, loadReports]);

  const loadSerials = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ page: String(serialPage), limit: '25' });
      if (serialStatus) qs.set('status', serialStatus);
      if (serialWh) qs.set('warehouse_id', serialWh);
      if (serialItem) qs.set('item_id', serialItem);
      if (serialQ) qs.set('q', serialQ);
      const r = await api<any>(`/warehouse/serials?${qs.toString()}`);
      setSerials(r.data); setSerialMeta({ total: r.total, pages: r.pages, limit: r.limit });
    } catch (e: any) { toast(e.message, 'error'); }
  }, [serialPage, serialStatus, serialWh, serialItem, serialQ, toast]);
  useEffect(() => { const t = setTimeout(() => { if (tab === 'serials') loadSerials(); }, 200); return () => clearTimeout(t); }, [tab, loadSerials]);

  const evaluate = async () => {
    setEvaluating(true);
    try {
      const r = await api<any>('/warehouse/alerts/evaluate', { method: 'POST', body: {} });
      toast(`Scan complete: ${r.created} stock alert(s), ${r.po_overdue} overdue PO(s), ${r.warranty_created} warranty alert(s)`);
      loadAlerts();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setEvaluating(false); }
  };
  const actAlert = async (id: number, action: 'acknowledge' | 'resolve') => {
    try { await api(`/warehouse/alerts/${id}/${action}`, { method: 'POST', body: {} }); toast(`Alert ${action}d`); loadAlerts(); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const openSerial = async (id: number) => {
    try { setSerialDetail(await api<any>(`/warehouse/serials/${id}`)); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const tabs: { id: Tab; label: string; icon: any }[] = [
    { id: 'alerts', label: 'Alerts', icon: BellRing },
    { id: 'reports', label: 'Valuation & Reports', icon: FileBarChart },
    { id: 'serials', label: 'Serial Registry', icon: Activity },
  ];

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Inventory Alerts & Reports</h1>
        <p className="page-desc">Low/out-of-stock, overdue purchase order and warranty alerts, plus valuation, movement and serial registry views. Alerts notify inventory managers through the communications pipeline.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/warehouse/stock/export.csv', 'warehouse-stock.csv')}><Download size={14} /> Stock CSV</button>
      <button className="btn" onClick={() => download('/warehouse/movements/export.csv', 'inventory-movements.csv')}><Download size={14} /> Movements CSV</button>
    </div>

    <div className="tabs" style={{ display: 'flex', gap: 6, marginBottom: 16 }}>
      {tabs.map(({ id, label, icon: Icon }) => <button key={id} className={`btn ${tab === id ? 'btn-primary' : ''}`} onClick={() => setTab(id)}>
        <Icon size={14} /> {label}{id === 'alerts' && alertMeta.open_count > 0 ? ` (${alertMeta.open_count})` : ''}
      </button>)}
    </div>

    {tab === 'alerts' && <>
      <div className="toolbar">
        <Field label="Status"><select value={alertStatus} onChange={(e) => { setAlertStatus(e.target.value); setAlertPage(1); }}>
          <option value="">All</option>{['open', 'acknowledged', 'resolved'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
        <Field label="Severity"><select value={alertSeverity} onChange={(e) => { setAlertSeverity(e.target.value); setAlertPage(1); }}>
          <option value="">All</option>{['info', 'warning', 'critical'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
        <WarehouseSelect warehouses={warehouses} value={alertWh} onChange={(v) => { setAlertWh(v); setAlertPage(1); }} includeAll />
        <button className="btn btn-primary" style={{ alignSelf: 'flex-end' }} disabled={evaluating} onClick={evaluate}>
          <ShieldCheck size={14} /> {evaluating ? 'Evaluating…' : 'Run Alert Scan'}
        </button>
      </div>
      <div className="card"><div className="table-wrap">
        {!alerts.length ? <Empty text="No alerts match the filters" /> : <table>
          <thead><tr><th>Alert</th><th>Type</th><th>Warehouse</th><th>Severity</th><th>Status</th><th>Created</th><th></th></tr></thead>
          <tbody>{alerts.map((a) => <tr key={a.id}>
            <td><div className="cell-strong">{a.message}</div>{a.item_name && <div className="cell-sub mono">{a.sku} · {a.item_name}</div>}</td>
            <td><Badge value={a.alert_type} /></td>
            <td className="cell-sub">{a.warehouse_name || 'All warehouses'}</td>
            <td><Badge value={a.severity} /></td>
            <td><Badge value={a.status} />{a.acknowledged_by_username && <div className="cell-sub">by {a.acknowledged_by_username}</div>}</td>
            <td className="cell-sub">{shortDate(a.created_at)}</td>
            <td><div className="row" style={{ justifyContent: 'flex-end' }}>
              {a.status === 'open' && <button className="btn btn-sm" onClick={() => actAlert(a.id, 'acknowledge')}>Acknowledge</button>}
              {a.status !== 'resolved' && <button className="btn btn-sm btn-ghost" onClick={() => actAlert(a.id, 'resolve')}>Resolve</button>}
            </div></td>
          </tr>)}</tbody>
        </table>}
      </div></div>
      <Pagination page={alertPage} pages={alertMeta.pages} total={alertMeta.total} limit={alertMeta.limit} onChange={setAlertPage} />
    </>}

    {tab === 'reports' && <>
      <div className="toolbar">
        <WarehouseSelect warehouses={warehouses} value={reportWh} onChange={setReportWh} includeAll />
        <Field label="Movements from"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Movements to"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <button className="btn" style={{ alignSelf: 'flex-end' }} onClick={loadReports} disabled={loadingReports}>Refresh</button>
      </div>
      {valuation && <>
        <div className="grid grid-4" style={{ marginBottom: 16 }}>
          <Kpi label="Total Inventory Value" value={money(valuation.total_value_cents)} />
          <Kpi label="Warehouses" value={valuation.by_warehouse.length} />
          <Kpi label="Categories" value={valuation.by_category.length} />
          <Kpi label="Reorder Value (low stock)" value={money(lowStock?.total_reorder_value_cents || 0)} foot={`${lowStock?.data?.length || 0} items at/below min`} />
        </div>
        <div className="grid grid-2" style={{ marginBottom: 16 }}>
          <div className="card"><div className="card-header"><div className="card-title">Valuation by Warehouse</div></div>
            <div className="table-wrap">{!valuation.by_warehouse.length ? <Empty text="No warehouses" /> : <table>
              <thead><tr><th>Warehouse</th><th>Type</th><th className="text-right">Units</th><th className="text-right">Low Stock</th><th className="text-right">Value</th></tr></thead>
              <tbody>{valuation.by_warehouse.map((w: any) => <tr key={w.warehouse_id}>
                <td><div className="cell-strong">{w.name}</div><div className="cell-sub mono">{w.code}</div></td>
                <td><Badge value={w.type} /></td><td className="text-right tabular">{w.units}</td>
                <td className="text-right tabular">{w.low_stock_rows}</td><td className="text-right tabular cell-strong">{money(w.value_cents)}</td>
              </tr>)}</tbody></table>}</div>
          </div>
          <div className="card"><div className="card-header"><div className="card-title">Valuation by Category</div></div>
            <div className="table-wrap">{!valuation.by_category.length ? <Empty text="No stock" /> : <table>
              <thead><tr><th>Category</th><th className="text-right">SKUs</th><th className="text-right">Units</th><th className="text-right">Value</th></tr></thead>
              <tbody>{valuation.by_category.map((c: any) => <tr key={c.category}>
                <td className="cell-strong">{c.category}</td><td className="text-right tabular">{c.skus}</td>
                <td className="text-right tabular">{c.units}</td><td className="text-right tabular cell-strong">{money(c.value_cents)}</td>
              </tr>)}</tbody></table>}</div>
          </div>
        </div>
        <div className="grid grid-2">
          <div className="card"><div className="card-header"><div className="card-title">Movement Summary</div></div>
            <div className="table-wrap">{!movements.length ? <Empty text="No movements in this period" /> : <table>
              <thead><tr><th>Movement type</th><th className="text-right">Count</th><th className="text-right">Inbound</th><th className="text-right">Outbound</th></tr></thead>
              <tbody>{movements.map((m: any) => <tr key={m.movement_type}>
                <td><Badge value={m.movement_type} /></td><td className="text-right tabular">{m.movements}</td>
                <td className="text-right tabular">{m.inbound}</td><td className="text-right tabular">{m.outbound}</td>
              </tr>)}</tbody></table>}</div>
          </div>
          <div className="card"><div className="card-header"><div className="card-title"><AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 5 }} />Low Stock Report</div></div>
            <div className="table-wrap">{!lowStock?.data?.length ? <Empty text="No items at or below minimum stock" /> : <table>
              <thead><tr><th>Item</th><th>Warehouse</th><th className="text-right">On Hand</th><th className="text-right">Min</th><th className="text-right">Shortage</th><th className="text-right">Reorder Value</th></tr></thead>
              <tbody>{lowStock.data.map((r: any, i: number) => <tr key={i}>
                <td><div className="cell-strong">{r.item_name}</div><div className="cell-sub mono">{r.sku}</div></td>
                <td className="cell-sub">{r.warehouse_name}</td><td className="text-right tabular">{r.quantity}</td>
                <td className="text-right tabular">{r.min_stock}</td><td className="text-right tabular cell-strong">{r.shortage}</td>
                <td className="text-right tabular">{money(r.reorder_value_cents)}</td>
              </tr>)}</tbody></table>}</div>
          </div>
        </div>
      </>}
    </>}

    {tab === 'serials' && <>
      <div className="toolbar">
        <Field label="Search"><div className="row" style={{ gap: 6 }}><Search size={15} style={{ color: 'var(--text-muted)' }} />
          <input placeholder="Serial or MAC…" value={serialQ} onChange={(e) => { setSerialQ(e.target.value); setSerialPage(1); }} /></div></Field>
        <WarehouseSelect warehouses={warehouses} value={serialWh} onChange={(v) => { setSerialWh(v); setSerialPage(1); }} includeAll />
        <ItemSelect items={items} value={serialItem} onChange={(v) => { setSerialItem(v); setSerialPage(1); }} includeAll />
        <Field label="Status"><select value={serialStatus} onChange={(e) => { setSerialStatus(e.target.value); setSerialPage(1); }}>
          <option value="">All statuses</option>{['available', 'assigned', 'issued', 'in_transit', 'damaged', 'defective', 'returned', 'lost'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
      </div>
      <div className="card"><div className="table-wrap">
        {!serials.length ? <Empty text="No serials match the filters" /> : <table>
          <thead><tr><th>Serial</th><th>Item</th><th>Warehouse</th><th>Status</th><th>Batch</th><th>Warranty</th><th></th></tr></thead>
          <tbody>{serials.map((s) => <tr key={s.id}>
            <td><div className="mono cell-strong">{s.serial_number}</div><div className="cell-sub">{s.mac_address || '—'}</div></td>
            <td><div className="cell-strong">{s.item_name}</div><div className="cell-sub mono">{s.sku}</div></td>
            <td className="cell-sub">{s.warehouse_name || '—'}</td>
            <td><Badge value={s.status} /></td>
            <td className="mono cell-sub">{s.batch_no || '—'}</td>
            <td className="cell-sub">{s.warranty_expires_at ? shortDate(s.warranty_expires_at) : '—'}</td>
            <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => openSerial(s.id)}>History</button></td>
          </tr>)}</tbody>
        </table>}
      </div></div>
      <Pagination page={serialPage} pages={serialMeta.pages} total={serialMeta.total} limit={serialMeta.limit} onChange={setSerialPage} />
    </>}

    {serialDetail && <Modal title={`Serial ${serialDetail.serial.serial_number}`} onClose={() => setSerialDetail(null)} footer={<button className="btn" onClick={() => setSerialDetail(null)}>Close</button>}>
      <div className="grid grid-2" style={{ marginBottom: 12 }}>
        <div><div className="cell-sub">Item</div><div className="cell-strong">{serialDetail.serial.item_name} <span className="cell-sub mono">({serialDetail.serial.sku})</span></div></div>
        <div><div className="cell-sub">Status</div><Badge value={serialDetail.serial.status} /></div>
        <div><div className="cell-sub">Warehouse</div><div>{serialDetail.serial.warehouse_name || '—'}</div></div>
        <div><div className="cell-sub">Purchase cost</div><div>{money(serialDetail.serial.purchase_cost_cents)}</div></div>
        <div><div className="cell-sub">Batch</div><div className="mono">{serialDetail.serial.batch_no || '—'}</div></div>
        <div><div className="cell-sub">Warranty expires</div><div>{serialDetail.serial.warranty_expires_at ? dateTime(serialDetail.serial.warranty_expires_at) : '—'}</div></div>
      </div>
      <div className="card-sub" style={{ fontWeight: 650, marginBottom: 6 }}>Assignment history</div>
      {!serialDetail.assignments.length ? <Empty text="Never assigned to a subscriber" /> : <div className="table-wrap"><table>
        <thead><tr><th>Subscriber</th><th>Status</th><th>Assigned</th><th>Returned</th><th>Condition</th></tr></thead>
        <tbody>{serialDetail.assignments.map((a: any) => <tr key={a.id}>
          <td>#{a.subscriber_id}</td><td><Badge value={a.status} /></td><td className="cell-sub">{shortDate(a.assigned_at)}</td>
          <td className="cell-sub">{shortDate(a.returned_at)}</td><td>{a.return_condition || '—'}</td>
        </tr>)}</tbody></table></div>}
    </Modal>}
  </>;
}
