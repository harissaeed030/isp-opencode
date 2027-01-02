import React, { useEffect, useState } from 'react';
import { api } from '../../api';
import { Field } from '../../components/ui';

export type Wh = {
  id: number; code: string; name: string; type: string; is_default: number; active: number;
  city?: string; address?: string; phone?: string; manager_id?: number | null; manager_name?: string | null;
  notes?: string; units?: number; stock_value_cents?: number; sku_count?: number; users_count?: number;
};

export type ItemLite = {
  id: number; sku: string; name: string; category: string; unit: string; is_serialized: number;
  cost_cents: number; unit_price_cents: number; min_stock: number; stock_qty: number; active?: number;
  category_id?: number | null; category_name?: string; manufacturer?: string; model?: string;
  barcode?: string; warranty_months?: number; reorder_qty?: number; location?: string; notes?: string;
};

export function useWarehouses() {
  const [warehouses, setWarehouses] = useState<Wh[]>([]);
  const reload = () => api<{ data: Wh[] }>('/warehouse/warehouses?limit=200')
    .then((r) => setWarehouses(r.data)).catch(() => {});
  useEffect(() => { reload(); }, []);
  return warehouses;
}

export function useItems() {
  const [items, setItems] = useState<ItemLite[]>([]);
  useEffect(() => {
    api<{ data: ItemLite[] }>('/warehouse/items?limit=200')
      .then((r) => setItems(r.data)).catch(() => {});
  }, []);
  return items;
}

export function WarehouseSelect({ warehouses, value, onChange, includeAll = false, label = 'Warehouse', allowInactive = false }: {
  warehouses: Wh[]; value: number | string; onChange: (v: string) => void;
  includeAll?: boolean; label?: string; allowInactive?: boolean;
}) {
  return <Field label={label}>
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{includeAll ? 'All warehouses' : 'Select warehouse'}</option>
      {warehouses.filter((w) => allowInactive || w.active || String(w.id) === String(value)).map((w) => (
        <option key={w.id} value={w.id}>{w.code} — {w.name}{w.is_default ? ' (default)' : ''}</option>
      ))}
    </select>
  </Field>;
}

export function ItemSelect({ items, value, onChange, label = 'Item', includeAll = false }: {
  items: ItemLite[]; value: number | string; onChange: (v: string) => void; label?: string; includeAll?: boolean;
}) {
  return <Field label={label}>
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{includeAll ? 'All items' : 'Select item'}</option>
      {items.map((i) => <option key={i.id} value={i.id}>{i.sku} — {i.name}{i.is_serialized ? ' (serialized)' : ''}</option>)}
    </select>
  </Field>;
}

export function Kpi({ label, value, foot }: { label: string; value: React.ReactNode; foot?: string }) {
  return <div className="card kpi">
    <div className="kpi-label">{label}</div>
    <div className="kpi-value">{value}</div>
    {foot && <div className="kpi-foot">{foot}</div>}
  </div>;
}

export const parseSerialList = (s: string) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

export function ErrorNote({ text }: { text: string }) {
  if (!text) return null;
  return <div className="hint" style={{ color: 'var(--danger)', marginBottom: 8 }}>{text}</div>;
}

export const todayInput = () => new Date().toISOString().slice(0, 10);

export const statusLabel = (s?: string | null) => (s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
