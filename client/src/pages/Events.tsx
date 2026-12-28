import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CalendarClock, Edit2, Globe, Plus, Trash2 } from 'lucide-react';
import { api, dateTime, shortDate, titleCase } from '../api';
import type { NasDevice } from '../types';
import { Badge, Confirm, Empty, Field, Modal, useToast } from '../components/ui';

type Event = { id: number; title: string; description: string; type: string; severity: string; status: string;
  nas_id: number | null; nas_short_name?: string | null; affected_area: string; starts_at: string; ends_at: string | null;
  creator_name?: string; created_at?: string };

const blank = { title: '', description: '', type: 'maintenance', severity: 'info', status: 'scheduled',
  nas_id: '', affected_area: '', starts_at: new Date().toISOString().slice(0, 16), ends_at: '' };

export default function Events() {
  const toast = useToast();
  const [events, setEvents] = useState<Event[]>([]);
  const [nas, setNas] = useState<NasDevice[]>([]);
  const [status, setStatus] = useState('');
  const [show, setShow] = useState(false);
  const [editing, setEditing] = useState<Event | null>(null);
  const [form, setForm] = useState<any>(blank);
  const [del, setDel] = useState<Event | null>(null);

  const load = useCallback(async () => {
    const q = status ? `?status=${status}` : '';
    setEvents((await api<{ data: Event[] }>(`/network/events${q}`)).data);
  }, [status]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<{ data: NasDevice[] }>('/network/nas').then((r) => setNas(r.data)); }, []);

  const openNew = () => { setEditing(null); setForm(blank); setShow(true); };
  const openEdit = (e: Event) => {
    setEditing(e);
    setForm({ ...e, nas_id: e.nas_id ?? '', starts_at: e.starts_at.slice(0, 16), ends_at: e.ends_at ? e.ends_at.slice(0, 16) : '' });
    setShow(true);
  };
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  const save = async () => {
    try {
      const normalize = (v: string) => v?.length === 16 ? v + ':00.000Z' : v;
      const body = { ...form, nas_id: form.nas_id || null,
        starts_at: normalize(form.starts_at),
        ends_at: form.ends_at ? normalize(form.ends_at) : null };
      if (editing) await api(`/network/events/${editing.id}`, { method: 'PUT', body });
      else await api('/network/events', { method: 'POST', body });
      toast(editing ? 'Event updated' : 'Event published'); setShow(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Network Status & Maintenance</h1><p className="page-desc">Publish outages, scheduled work and incident updates to staff and the customer portal.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={async () => {
        const r = await api<any>('/public/status');
        toast(`Public status: ${r.overall} (${r.events.length} notices)`);
      }}><Globe size={15} /> Check Public Status</button>
      <button className="btn btn-primary" onClick={openNew}><Plus size={15} /> New Notice</button>
    </div>

    <div className="card">
      <div className="card-body" style={{ paddingBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {['active', 'scheduled', 'resolved'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </select>
          <span className="spacer" /><span className="cell-sub">{events.length} notices</span>
        </div>
      </div>
      <div className="card-body stack" style={{ gap: 12, paddingTop: 0 }}>
        {events.map((e) => <div key={e.id} className="card" style={{ padding: 16, boxShadow: 'none' }}>
          <div className="row" style={{ gap: 8, marginBottom: 8 }}>
            <Badge value={e.status} />
            <Badge value={e.severity} label={titleCase(e.severity)} />
            <Badge value={titleCase(e.type)} label={titleCase(e.type)} />
            {e.severity === 'critical' && e.status === 'active' && <AlertTriangle size={15} style={{ color: 'var(--danger)' }} />}
            <span className="spacer" />
            <span className="cell-sub row" style={{ gap: 5 }}><CalendarClock size={13} /> {shortDate(e.starts_at)}{e.ends_at ? ` → ${shortDate(e.ends_at)}` : ''}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => openEdit(e)}><Edit2 size={14} /></button>
            <button className="btn btn-sm btn-ghost" onClick={() => setDel(e)}><Trash2 size={14} /></button>
          </div>
          <div className="cell-strong" style={{ fontSize: 15 }}>{e.title}</div>
          <div className="cell-sub" style={{ marginTop: 4 }}>{e.description}</div>
          <div className="row" style={{ gap: 12, marginTop: 10 }}>
            {e.nas_short_name && <span className="badge badge-neutral">NAS: {e.nas_short_name}</span>}
            {e.affected_area && <span className="badge badge-neutral">Area: {e.affected_area}</span>}
            <span className="spacer" /><span className="cell-sub">Published {dateTime(e.created_at)}</span>
          </div>
        </div>)}
        {!events.length && <Empty text="No network notices" />}
      </div>
    </div>

    {show && <Modal title={editing ? `Edit Notice #${editing.id}` : 'Publish Network Notice'} onClose={() => setShow(false)} large footer={
      <><button className="btn" onClick={() => setShow(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={save}>{editing ? 'Save notice' : 'Publish notice'}</button></>
    }>
      <Field label="Title *"><input required value={form.title} onChange={(e) => set('title', e.target.value)} /></Field>
      <Field label="Details"><textarea value={form.description} onChange={(e) => set('description', e.target.value)} /></Field>
      <div className="form-grid-3">
        <Field label="Type"><select value={form.type} onChange={(e) => set('type', e.target.value)}>
          {['maintenance', 'outage', 'incident', 'upgrade'].map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}
        </select></Field>
        <Field label="Severity"><select value={form.severity} onChange={(e) => set('severity', e.target.value)}>
          {['info', 'warning', 'critical'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
        </select></Field>
        <Field label="Status"><select value={form.status} onChange={(e) => set('status', e.target.value)}>
          {['scheduled', 'active', 'resolved'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
        </select></Field>
      </div>
      <div className="form-grid">
        <Field label="Affected NAS"><select value={form.nas_id} onChange={(e) => set('nas_id', e.target.value)}>
          <option value="">All devices</option>{nas.map((n) => <option key={n.id} value={n.id}>{n.short_name} — {n.name}</option>)}
        </select></Field>
        <Field label="Affected Area / City"><input value={form.affected_area} onChange={(e) => set('affected_area', e.target.value)} placeholder="Leave blank for all areas" /></Field>
        <Field label="Starts At *"><input type="datetime-local" required value={form.starts_at} onChange={(e) => set('starts_at', e.target.value)} /></Field>
        <Field label="Ends At (optional)"><input type="datetime-local" value={form.ends_at} onChange={(e) => set('ends_at', e.target.value)} /></Field>
      </div>
    </Modal>}

    {del && <Confirm title="Delete notice?" message={`Remove "${del.title}" from the staff and customer status views?`}
      onConfirm={async () => { await api(`/network/events/${del.id}`, { method: 'DELETE' }); toast('Notice deleted'); setDel(null); load(); }}
      onClose={() => setDel(null)} />}
  </>;
}
