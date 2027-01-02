import React, { useCallback, useEffect, useState } from 'react';
import { Edit2, Plus, Search, Trash2, UserPlus, Users, X } from 'lucide-react';
import { api, money } from '../../api';
import { Badge, Confirm, Empty, Field, Modal, useToast } from '../../components/ui';
import { Wh } from './shared';

const blank = { code: '', name: '', type: 'branch', address: '', city: '', phone: '', manager_id: '', is_default: false, active: true, notes: '' };

export default function Warehouses() {
  const toast = useToast();
  const [rows, setRows] = useState<Wh[]>([]);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<any>(blank);
  const [staffFor, setStaffFor] = useState<Wh | null>(null);
  const [staff, setStaff] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [assign, setAssign] = useState({ user_id: '', role: 'staff' });
  const [confirmDel, setConfirmDel] = useState<Wh | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api<{ data: Wh[] }>(`/warehouse/warehouses?limit=200&search=${encodeURIComponent(search)}`);
      setRows(r.data);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [search, toast]);
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [load]);
  useEffect(() => {
    api<{ data: any[] }>('/users')
      .then((u) => setUsers(u.data || []))
      .catch(() => setUsers([]));
  }, []);

  const openCreate = () => { setEditing('new'); setForm(blank); };
  const openEdit = (w: Wh) => {
    setEditing(w.id);
    setForm({ code: w.code, name: w.name, type: w.type, address: w.address || '', city: w.city || '',
      phone: w.phone || '', manager_id: w.manager_id || '', is_default: Boolean(w.is_default), active: Boolean(w.active), notes: w.notes || '' });
  };

  const save = async () => {
    try {
      const body: any = { ...form, manager_id: form.manager_id ? Number(form.manager_id) : null };
      if (editing === 'new') {
        const r = await api<any>('/warehouse/warehouses', { method: 'POST', body });
        toast(`Warehouse ${r.warehouse.code} created`);
      } else {
        await api(`/warehouse/warehouses/${editing}`, { method: 'PUT', body });
        toast('Warehouse updated');
      }
      setEditing(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const remove = async (w: Wh) => {
    try { await api(`/warehouse/warehouses/${w.id}`, { method: 'DELETE' }); toast('Warehouse deleted'); setConfirmDel(null); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const openStaff = async (w: Wh) => {
    setStaffFor(w);
    try {
      const [s, u] = await Promise.all([
        api<{ data: any[] }>(`/warehouse/warehouses/${w.id}/users`),
        api<{ data: any[] }>('/users').catch(() => ({ data: [] })),
      ]);
      setStaff(s.data); setUsers(u.data || []);
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const reloadStaff = async (w: Wh) => {
    const s = await api<{ data: any[] }>(`/warehouse/warehouses/${w.id}/users`);
    setStaff(s.data); load();
  };
  const addStaff = async () => {
    if (!staffFor || !assign.user_id) return;
    try {
      await api(`/warehouse/warehouses/${staffFor.id}/users`, { method: 'POST', body: { user_id: Number(assign.user_id), role: assign.role } });
      toast('Staff assigned to warehouse'); setAssign({ user_id: '', role: 'staff' }); reloadStaff(staffFor);
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const removeStaff = async (userId: number) => {
    if (!staffFor) return;
    try { await api(`/warehouse/warehouses/${staffFor.id}/users/${userId}`, { method: 'DELETE' }); reloadStaff(staffFor); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Warehouses</h1>
        <p className="page-desc">Manage warehouses, branches and stock locations. Non-admin staff only see warehouses they are assigned to.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" onClick={openCreate}><Plus size={14} /> New Warehouse</button>
    </div>

    <div className="toolbar">
      <div className="row" style={{ flex: 1 }}>
        <Search size={15} style={{ color: 'var(--text-muted)' }} />
        <input placeholder="Search by name, code or city…" value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 320 }} />
      </div>
      <button className="btn" onClick={load}>Refresh</button>
    </div>

    <div className="card"><div className="table-wrap">
      {!rows.length ? <Empty text="No warehouses found" /> : (
        <table>
          <thead><tr><th>Warehouse</th><th>Type</th><th>Location</th><th>Manager</th><th className="text-right">SKUs</th>
            <th className="text-right">Units</th><th className="text-right">Stock Value</th><th>Status</th><th></th></tr></thead>
          <tbody>{rows.map((w) => <tr key={w.id}>
            <td><div className="cell-strong">{w.name}{w.is_default ? ' ★' : ''}</div><div className="cell-sub mono">{w.code}</div></td>
            <td><Badge value={w.type} /></td>
            <td className="cell-sub">{[w.city, w.address].filter(Boolean).join(', ') || '—'}</td>
            <td className="cell-sub">{w.manager_name || '—'}</td>
            <td className="text-right tabular">{w.sku_count || 0}</td>
            <td className="text-right tabular">{w.units || 0}</td>
            <td className="text-right tabular cell-strong">{money(w.stock_value_cents)}</td>
            <td><Badge value={w.active ? 'active' : 'expired'} label={w.active ? 'Active' : 'Inactive'} /></td>
            <td><div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn-sm btn-ghost" title="Staff" onClick={() => openStaff(w)}><Users size={14} /></button>
              <button className="btn btn-sm btn-ghost" title="Edit" onClick={() => openEdit(w)}><Edit2 size={14} /></button>
              <button className="btn btn-sm btn-ghost" title="Delete" onClick={() => setConfirmDel(w)}><Trash2 size={14} /></button>
            </div></td>
          </tr>)}</tbody>
        </table>
      )}
    </div></div>

    {editing !== null && <Modal title={editing === 'new' ? 'New Warehouse' : 'Edit Warehouse'} onClose={() => setEditing(null)} footer={<>
      <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
      <button className="btn btn-primary" onClick={save}>Save Warehouse</button>
    </>}>
      <div className="form-grid">
        <Field label="Code *" hint="2-20 chars, uppercase letters/numbers/_/-"><input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></Field>
        <Field label="Name *"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label="Type"><select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
          {['main', 'branch', 'regional', 'transit', 'returns', 'virtual'].map((t) => <option key={t} value={t}>{t}</option>)}
        </select></Field>
        <Field label="Manager">{users.length ? (
          <select value={form.manager_id} onChange={(e) => setForm({ ...form, manager_id: e.target.value })}>
            <option value="">No manager</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.full_name || u.username} ({u.role})</option>)}
          </select>
        ) : (
          <input type="number" min={1} value={form.manager_id} onChange={(e) => setForm({ ...form, manager_id: e.target.value })} placeholder="Optional user ID (admin only list)" />
        )}</Field>
        <Field label="City"><input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
        <Field label="Phone"><input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
      </div>
      <Field label="Address"><input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
      <Field label="Notes"><textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
      <div className="row" style={{ marginTop: 8 }}>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={form.is_default} onChange={(e) => setForm({ ...form, is_default: e.target.checked })} /> Default warehouse</label>
        <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active</label>
      </div>
    </Modal>}

    {staffFor && <Modal title={`Staff — ${staffFor.name}`} onClose={() => setStaffFor(null)} footer={<button className="btn" onClick={() => setStaffFor(null)}>Close</button>}>
      <div className="row" style={{ marginBottom: 14 }}>
        <select value={assign.user_id} onChange={(e) => setAssign({ ...assign, user_id: e.target.value })} style={{ flex: 1 }}>
          <option value="">Select user…</option>
          {users.map((u) => <option key={u.id} value={u.id}>{u.full_name || u.username} ({u.role})</option>)}
        </select>
        <select value={assign.role} onChange={(e) => setAssign({ ...assign, role: e.target.value })} style={{ width: 130 }}>
          {['manager', 'staff', 'viewer'].map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <button className="btn btn-primary" onClick={addStaff}><UserPlus size={14} /> Assign</button>
      </div>
      {!staff.length ? <Empty text="No staff assigned to this warehouse" /> : <div className="table-wrap"><table>
        <thead><tr><th>User</th><th>Role</th><th></th></tr></thead>
        <tbody>{staff.map((s) => <tr key={s.id}>
          <td><div className="cell-strong">{s.full_name || s.username}</div><div className="cell-sub">{s.email}</div></td>
          <td><Badge value={s.role} /></td>
          <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => removeStaff(s.user_id)}><X size={14} /></button></td>
        </tr>)}</tbody>
      </table></div>}
    </Modal>}

    {confirmDel && <Confirm title="Delete warehouse" message={`Delete ${confirmDel.name}? Warehouses with stock or history cannot be deleted — deactivate them instead.`}
      onConfirm={() => remove(confirmDel)} onClose={() => setConfirmDel(null)} />}
  </>;
}
