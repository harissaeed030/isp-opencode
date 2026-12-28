import React, { useCallback, useEffect, useState } from 'react';
import { Download, Network, Plus, RotateCcw, Search, Trash2 } from 'lucide-react';
import { api, download, shortDate, titleCase } from '../api';
import type { Paged, Subscriber } from '../types';
import { Badge, Empty, Field, Modal, Pagination, useToast } from '../components/ui';

type Pool = { id: number; name: string; cidr: string; gateway: string; broadcast: string; area: string;
  vlan_id: number | null; nas_id: number | null; nas_short_name?: string; total: number; used: number;
  allocated: number; reserved: number; free: number; utilization: number; notes: string };
type Allocation = { id: number; pool_id: number; pool_name: string; ip_address: string; status: string;
  subscriber_id: number | null; account_no: string | null; full_name: string | null; note: string; allocated_at: string | null };

export default function IPAM() {
  const toast = useToast();
  const [summary, setSummary] = useState<any>(null);
  const [pools, setPools] = useState<Pool[]>([]);
  const [alloc, setAlloc] = useState<Paged<Allocation> | null>(null);
  const [subs, setSubs] = useState<Subscriber[]>([]);
  const [nas, setNas] = useState<any[]>([]);
  const [tab, setTab] = useState('pools');
  const [poolId, setPoolId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [showPool, setShowPool] = useState(false);
  const [pForm, setPForm] = useState<any>({ name: '', cidr: '100.64.30.0/24', gateway: '', area: '', nas_id: '', vlan_id: '', notes: '' });
  const [showAlloc, setShowAlloc] = useState(false);
  const [aForm, setAForm] = useState<any>({ pool_id: '', ip_address: '', subscriber_id: '', status: '', note: '' });

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '40' });
    if (poolId) q.set('pool_id', poolId);
    if (status) q.set('status', status);
    if (search) q.set('search', search);
    const [s, al] = await Promise.all([
      api<any>('/ipam/summary'),
      api<Paged<Allocation>>(`/ipam/allocations?${q}`),
    ]);
    setSummary(s); setPools(s.pools); setAlloc(al);
  }, [page, poolId, status, search]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api<{ data: Subscriber[] }>('/subscribers?limit=200').then((r) => setSubs(r.data)).catch(() => {});
    api<{ data: any[] }>('/network/nas').then((r) => setNas(r.data)).catch(() => {});
  }, []);

  const savePool = async () => {
    try {
      await api('/ipam/pools', { method: 'POST', body: {
        ...pForm, nas_id: pForm.nas_id || null, vlan_id: pForm.vlan_id || null,
      } });
      toast('IP pool created with all usable host addresses'); setShowPool(false);
      setPForm({ name: '', cidr: '100.64.30.0/24', gateway: '', area: '', nas_id: '', vlan_id: '', notes: '' });
      load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const deletePool = async (p: Pool) => {
    if (!window.confirm(`Delete pool "${p.name}" and its free addresses?`)) return;
    try { await api(`/ipam/pools/${p.id}`, { method: 'DELETE' }); toast('Pool deleted'); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const allocate = async () => {
    try {
      const r = await api<{ allocation: Allocation }>('/ipam/allocations', { method: 'POST', body: {
        pool_id: Number(aForm.pool_id), ip_address: aForm.ip_address || undefined,
        subscriber_id: aForm.subscriber_id ? Number(aForm.subscriber_id) : null,
        status: aForm.status || undefined, note: aForm.note,
      } });
      toast(`Allocated ${r.allocation.ip_address}`); setShowAlloc(false);
      setAForm({ pool_id: '', ip_address: '', subscriber_id: '', status: '', note: '' }); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const release = async (id: number) => {
    try { await api(`/ipam/allocations/${id}/release`, { method: 'POST' }); toast('Address released back to pool'); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">IP Address Management (IPAM)</h1>
        <p className="page-desc">Subnet pools, gateway planning, subscriber IP allocation and RADIUS Framed-IP assignment.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/ipam/export.csv', 'ipam-allocations.csv')}><Download size={15} /> Export CSV</button>
      <button className="btn" onClick={() => setShowAlloc(true)}><Plus size={15} /> Allocate IP</button>
      <button className="btn btn-primary" onClick={() => setShowPool(true)}><Network size={15} /> Add IP Pool</button>
    </div>

    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      <Stat label="IP Pools" value={String(summary?.totals?.pools ?? 0)} sub="Configured subnets" icon={<Network size={18} />} />
      <Stat label="Total Addresses" value={String(summary?.totals?.total_ips ?? 0)} sub="Usable host IPs" icon={<Network size={18} />} />
      <Stat label="Allocated" value={String(summary?.totals?.allocated ?? 0)} sub={`${summary?.totals?.reserved ?? 0} reserved`} icon={<Plus size={18} />} />
      <Stat label="Utilization" value={`${summary?.totals?.utilization ?? 0}%`} sub={`${summary?.totals?.free ?? 0} addresses free`} icon={<Search size={18} />} />
    </div>

    <div className="card">
      <div className="tabs" style={{ padding: '0 16px' }}>
        <button className={`tab ${tab === 'pools' ? 'active' : ''}`} onClick={() => setTab('pools')}>Subnet Pools ({pools.length})</button>
        <button className={`tab ${tab === 'allocations' ? 'active' : ''}`} onClick={() => setTab('allocations')}>IP Allocations ({alloc?.total ?? 0})</button>
      </div>
      {tab === 'pools' && <div className="table-wrap"><table>
        <thead><tr><th>Pool</th><th>Subnet / Gateway</th><th>Area / NAS</th><th className="text-right">Total</th>
          <th className="text-right">Allocated</th><th className="text-right">Reserved</th><th className="text-right">Free</th><th>Utilization</th><th></th></tr></thead>
        <tbody>{pools.map((p) => <tr key={p.id}>
          <td><div className="cell-strong">{p.name}</div><div className="cell-sub">{p.notes || 'PPPoE / static pool'}</div></td>
          <td><div className="mono cell-strong">{p.cidr}</div><div className="cell-sub mono">GW {p.gateway} · Bcast {p.broadcast}</div></td>
          <td><div className="cell-sub">{p.area || '—'}{p.vlan_id ? ` · VLAN ${p.vlan_id}` : ''}</div><div className="cell-sub mono">{p.nas_short_name || 'Any NAS'}</div></td>
          <td className="text-right tabular">{p.total}</td>
          <td className="text-right tabular cell-strong">{p.allocated}</td>
          <td className="text-right tabular cell-sub">{p.reserved}</td>
          <td className="text-right tabular" style={{ color: p.free === 0 ? 'var(--danger)' : undefined }}>{p.free}</td>
          <td style={{ minWidth: 130 }}>
            <div className="row" style={{ justifyContent: 'space-between', fontSize: 11, marginBottom: 4 }}><span className="cell-sub">{p.utilization}%</span></div>
            <div style={{ height: 6, borderRadius: 99, background: 'var(--border)', overflow: 'hidden' }}>
              <div style={{ width: `${p.utilization}%`, height: '100%', background: p.utilization >= 90 ? 'var(--danger)' : 'var(--primary)' }} />
            </div>
          </td>
          <td className="text-right"><button className="btn btn-sm btn-ghost" disabled={p.used > 0} title={p.used ? 'Release addresses before deleting' : 'Delete pool'}
            onClick={() => deletePool(p)}><Trash2 size={14} /></button></td>
        </tr>)}
        {!pools.length && <tr><td colSpan={9}><Empty text="No IP pools configured" /></td></tr>}</tbody>
      </table></div>}

      {tab === 'allocations' && <>
        <div className="toolbar" style={{ padding: '12px 16px 0' }}>
          <select value={poolId} onChange={(e) => { setPoolId(e.target.value); setPage(1); }}>
            <option value="">All pools</option>{pools.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.cidr})</option>)}
          </select>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option><option value="allocated">Allocated</option>
            <option value="reserved">Reserved</option><option value="free">Free</option>
          </select>
          <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
            <input style={{ paddingLeft: 34 }} placeholder="Search IP, subscriber, note…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
        </div>
        <div className="table-wrap"><table>
          <thead><tr><th>IP Address</th><th>Pool</th><th>Status</th><th>Subscriber</th><th>Note</th><th>Allocated</th><th></th></tr></thead>
          <tbody>{alloc?.data.map((a) => <tr key={a.id}>
            <td className="mono cell-strong">{a.ip_address}</td>
            <td className="cell-sub">{a.pool_name}</td>
            <td><Badge value={a.status === 'allocated' ? 'active' : a.status === 'free' ? 'expired' : 'pending'}
              label={titleCase(a.status)} /></td>
            <td>{a.subscriber_id ? <><div className="cell-strong">{a.full_name}</div><div className="cell-sub mono">{a.account_no}</div></> : <span className="cell-sub">—</span>}</td>
            <td className="cell-sub">{a.note || '—'}</td>
            <td className="cell-sub">{shortDate(a.allocated_at)}</td>
            <td className="text-right">{a.status !== 'free' && <button className="btn btn-sm" onClick={() => release(a.id)}><RotateCcw size={13} /> Release</button>}</td>
          </tr>)}
          {alloc && !alloc.data.length && <tr><td colSpan={7}><Empty text="No addresses found" /></td></tr>}</tbody>
        </table></div>
        {alloc && <Pagination page={alloc.page} pages={alloc.pages} total={alloc.total} limit={alloc.limit} onChange={setPage} />}
      </>}
    </div>

    {showPool && <Modal title="Create IP Pool" onClose={() => setShowPool(false)} footer={
      <><button className="btn" onClick={() => setShowPool(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={savePool}>Create Pool</button></>
    }>
      <div className="form-grid">
        <Field label="Pool Name *"><input required value={pForm.name} onChange={(e) => setPForm({ ...pForm, name: e.target.value })} placeholder="PPPoE Pool — Eastside" /></Field>
        <Field label="Subnet (CIDR) *" hint="IPv4 /8–/30, max 1024 usable hosts"><input required value={pForm.cidr} onChange={(e) => setPForm({ ...pForm, cidr: e.target.value })} placeholder="100.64.30.0/24" /></Field>
        <Field label="Gateway" hint="Defaults to first host if blank"><input value={pForm.gateway} onChange={(e) => setPForm({ ...pForm, gateway: e.target.value })} placeholder="100.64.30.1" /></Field>
        <Field label="Area / POP"><input value={pForm.area} onChange={(e) => setPForm({ ...pForm, area: e.target.value })} /></Field>
        <Field label="NAS Device"><select value={pForm.nas_id} onChange={(e) => setPForm({ ...pForm, nas_id: e.target.value })}>
          <option value="">Any NAS</option>{nas.map((n) => <option key={n.id} value={n.id}>{n.short_name}</option>)}
        </select></Field>
        <Field label="VLAN ID"><input type="number" min="1" max="4094" value={pForm.vlan_id} onChange={(e) => setPForm({ ...pForm, vlan_id: e.target.value })} /></Field>
      </div>
      <Field label="Notes"><textarea value={pForm.notes} onChange={(e) => setPForm({ ...pForm, notes: e.target.value })} /></Field>
    </Modal>}

    {showAlloc && <Modal title="Allocate IP Address" onClose={() => setShowAlloc(false)} footer={
      <><button className="btn" onClick={() => setShowAlloc(false)}>Cancel</button>
        <button className="btn btn-primary" disabled={!aForm.pool_id} onClick={allocate}>Allocate</button></>
    }>
      <Field label="IP Pool *"><select required value={aForm.pool_id} onChange={(e) => setAForm({ ...aForm, pool_id: e.target.value })}>
        <option value="">Choose pool…</option>{pools.filter((p) => p.free > 0).map((p) => <option key={p.id} value={p.id}>{p.name} — {p.cidr} ({p.free} free)</option>)}
      </select></Field>
      <Field label="Specific IP" hint="Leave blank to automatically allocate the next available address">
        <input value={aForm.ip_address} onChange={(e) => setAForm({ ...aForm, ip_address: e.target.value })} placeholder="100.64.10.25" />
      </Field>
      <Field label="Subscriber" hint="Assigning to a subscriber updates their static IP and RADIUS Framed-IP-Address">
        <select value={aForm.subscriber_id} onChange={(e) => setAForm({ ...aForm, subscriber_id: e.target.value })}>
          <option value="">None (reserve address)</option>
          {subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} — {s.full_name}</option>)}
        </select>
      </Field>
      <div className="form-grid">
        <Field label="Status"><select value={aForm.status} onChange={(e) => setAForm({ ...aForm, status: e.target.value })}>
          <option value="">Auto</option><option value="allocated">Allocated</option><option value="reserved">Reserved</option>
        </select></Field>
        <Field label="Note"><input value={aForm.note} onChange={(e) => setAForm({ ...aForm, note: e.target.value })} /></Field>
      </div>
    </Modal>}
  </>;
}

function Stat({ label, value, sub, icon }: { label: string; value: string; sub: string; icon: React.ReactNode }) {
  return <div className="card kpi"><div className="kpi-label">{label}</div><div className="kpi-value">{value}</div>
    <div className="kpi-foot">{sub}</div><div className="kpi-icon">{icon}</div></div>;
}
