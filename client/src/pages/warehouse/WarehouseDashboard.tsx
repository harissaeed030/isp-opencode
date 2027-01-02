import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, Boxes, Building2, ClipboardList, PackageCheck, RefreshCw, Wrench } from 'lucide-react';
import { api, money, shortDate } from '../../api';
import { Badge, Empty, useToast } from '../../components/ui';
import { Kpi } from './shared';

export default function WarehouseDashboard({ navigate }: { navigate?: (r: string) => void }) {
  const toast = useToast();
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try { setData(await api('/warehouse/dashboard')); }
    catch (e: any) { toast(e.message, 'error'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const go = (route: string) => navigate?.(route);

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Warehouse Dashboard</h1>
        <p className="page-desc">Multi-warehouse inventory valuation, stock health, transfers, procurement and equipment overview.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={load} disabled={loading}><RefreshCw size={14} /> Refresh</button>
    </div>

    {!data ? <div className="card"><Empty text={loading ? 'Loading inventory overview…' : 'No data available'} /></div> : <>
      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <Kpi label="Active Warehouses" value={data.warehouse_count} foot="In your organization" />
        <Kpi label="Stock Value" value={money(data.stock_value_cents)} foot={`${data.units_in_stock} units on hand`} />
        <Kpi label="SKUs Tracked" value={data.sku_count} foot={`${data.reserved_units} reserved · ${data.damaged_units} damaged`} />
        <Kpi label="Low / Out of Stock" value={`${data.low_stock_count} / ${data.out_of_stock_count}`} foot="Need replenishment" />
      </div>
      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <Kpi label="Open Alerts" value={data.open_alerts} foot={`${data.warranty_expiring_30d} warranties expiring ≤30d`} />
        <Kpi label="Transfers" value={`${data.pending_transfers} / ${data.in_transit_transfers}`} foot="Pending / in transit" />
        <Kpi label="Open Purchase Orders" value={data.open_purchase_orders} foot={`${money(data.supplier_payable_cents)} supplier payable`} />
        <Kpi label="Assigned Equipment" value={data.assigned_equipment} foot="Active subscriber installations" />
      </div>

      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <div className="card">
          <div className="card-header">
            <div className="card-title"><Building2 size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Warehouse Valuation</div>
            {go && <button className="btn btn-sm btn-ghost" onClick={() => go('warehouses')}>Manage <ArrowRightLeft size={13} /></button>}
          </div>
          <div className="table-wrap">
            {!data.warehouse_valuation.length ? <Empty text="No warehouses yet" /> : (
              <table><thead><tr><th>Warehouse</th><th>Type</th><th className="text-right">Units</th><th className="text-right">Low Stock</th><th className="text-right">Value</th></tr></thead>
                <tbody>{data.warehouse_valuation.map((w: any) => <tr key={w.id}>
                  <td><div className="cell-strong">{w.name}</div><div className="cell-sub mono">{w.code}{w.is_default ? ' · default' : ''}</div></td>
                  <td><Badge value={w.type} /></td>
                  <td className="text-right tabular">{w.units}</td>
                  <td className="text-right tabular">{w.low_stock_rows}</td>
                  <td className="text-right tabular cell-strong">{money(w.value_cents)}</td>
                </tr>)}</tbody></table>
            )}
          </div>
        </div>
        <div className="card">
          <div className="card-header">
            <div className="card-title"><AlertTriangle size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Open Alerts</div>
            {go && <button className="btn btn-sm btn-ghost" onClick={() => go('inventory-alerts')}>View all</button>}
          </div>
          <div className="table-wrap">
            {!data.recent_alerts.length ? <Empty text="No open inventory alerts" /> : (
              <table><thead><tr><th>Alert</th><th>Warehouse</th><th>Severity</th></tr></thead>
                <tbody>{data.recent_alerts.map((a: any) => <tr key={a.id}>
                  <td><div className="cell-strong">{a.message}</div><div className="cell-sub">{shortDate(a.created_at)}</div></td>
                  <td className="cell-sub">{a.warehouse_name || '—'}</td>
                  <td><Badge value={a.severity} /></td>
                </tr>)}</tbody></table>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div className="card-title"><ClipboardList size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Recent Stock Movements</div>
          {go && <div className="row">
            <button className="btn btn-sm btn-ghost" onClick={() => go('warehouse-stock')}><Boxes size={13} /> Stock</button>
            <button className="btn btn-sm btn-ghost" onClick={() => go('stock-transfers')}><ArrowRightLeft size={13} /> Transfers</button>
            <button className="btn btn-sm btn-ghost" onClick={() => go('purchase-orders')}><PackageCheck size={13} /> Purchasing</button>
            <button className="btn btn-sm btn-ghost" onClick={() => go('equipment-assignments')}><Wrench size={13} /> Equipment</button>
          </div>}
        </div>
        <div className="table-wrap">
          {!data.recent_movements.length ? <Empty text="No stock movements yet" /> : (
            <table><thead><tr><th>When</th><th>Warehouse</th><th>Item</th><th>Type</th><th className="text-right">Qty</th><th className="text-right">After</th></tr></thead>
              <tbody>{data.recent_movements.map((m: any) => <tr key={m.id}>
                <td className="cell-sub">{shortDate(m.created_at)}</td>
                <td className="cell-sub">{m.warehouse_code || '—'}</td>
                <td><div className="cell-strong">{m.item_name || '—'}</div><div className="cell-sub mono">{m.sku || ''}</div></td>
                <td><Badge value={m.movement_type} /></td>
                <td className={`text-right tabular ${m.quantity_change < 0 ? '' : 'cell-strong'}`}>{m.quantity_change > 0 ? '+' : ''}{m.quantity_change}</td>
                <td className="text-right tabular">{m.quantity_after}</td>
              </tr>)}</tbody></table>
          )}
        </div>
      </div>
    </>}
  </>;
}
