import React, { useCallback, useEffect, useState } from 'react';
import { Download, MessageSquare, Plus, Search, Send } from 'lucide-react';
import { api, dateTime, download, shortDate, titleCase } from '../api';
import type { Paged, Ticket, User } from '../types';
import { Badge, Drawer, Empty, Field, Modal, Pagination, useToast } from '../components/ui';

const blank = { title: '', description: '', subscriber_id: '', category: 'network', priority: 'medium', assigned_to: '' };

export default function Tickets() {
  const toast = useToast();
  const [list, setList] = useState<Paged<Ticket> | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState<any>(blank);
  const [users, setUsers] = useState<User[]>([]);
  const [detail, setDetail] = useState<Ticket | null>(null);
  const [comment, setComment] = useState('');

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '20' });
    if (search) q.set('search', search);
    if (status) q.set('status', status);
    if (priority) q.set('priority', priority);
    setList(await api(`/tickets?${q}`));
  }, [page, search, status, priority]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<{ data: User[] }>('/users').then((r) => setUsers(r.data)).catch(() => {}); }, []);

  const openDetail = async (id: number) => setDetail((await api<{ ticket: Ticket }>(`/tickets/${id}`)).ticket);

  const create = async () => {
    try {
      await api('/tickets', { method: 'POST', body: {
        ...form, subscriber_id: form.subscriber_id || null, assigned_to: form.assigned_to || null,
      } });
      toast('Ticket created'); setShowNew(false); setForm(blank); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const update = async (patch: Record<string, unknown>) => {
    if (!detail) return;
    try {
      const r = await api<{ ticket: Ticket }>(`/tickets/${detail.id}`, { method: 'PUT', body: patch });
      setDetail(r.ticket); toast('Ticket updated'); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const addComment = async () => {
    if (!detail || !comment.trim()) return;
    try {
      const r = await api<{ ticket: Ticket }>(`/tickets/${detail.id}/comments`, { method: 'POST', body: { body: comment } });
      setDetail(r.ticket); setComment(''); toast('Comment added');
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }));

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Support Tickets</h1><p className="page-desc">Track network faults, billing inquiries and installation requests.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/tickets/export.csv', 'tickets.csv')}><Download size={15} /> Export CSV</button>
      <button className="btn btn-primary" onClick={() => setShowNew(true)}><Plus size={15} /> New Ticket</button>
    </div>
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
            <input style={{ paddingLeft: 34 }} placeholder="Search ticket, title, customer…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {['open', 'in_progress', 'waiting', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
          </select>
          <select value={priority} onChange={(e) => { setPriority(e.target.value); setPage(1); }}>
            <option value="">All priorities</option>
            {['low', 'medium', 'high', 'urgent'].map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}
          </select>
        </div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Ticket</th><th>Subject</th><th>Subscriber</th><th>Category</th><th>Priority</th><th>Assignee</th><th>Status</th><th>Due</th></tr></thead>
        <tbody>{list?.data.map((t) => <tr key={t.id} style={{ cursor: 'pointer' }} onClick={() => openDetail(t.id)}>
          <td className="mono cell-strong">{t.number}</td>
          <td><div className="cell-strong">{t.title}</div><div className="cell-sub">{shortDate(t.created_at)}</div></td>
          <td>{t.subscriber_name ? <><div>{t.subscriber_name}</div><div className="cell-sub mono">{t.account_no}</div></> : <span className="text-muted">—</span>}</td>
          <td><Badge value={titleCase(t.category)} label={titleCase(t.category)} /></td>
          <td><Badge value={t.priority} /></td>
          <td className="cell-sub">{t.assignee_name || 'Unassigned'}</td>
          <td><Badge value={t.status} /></td>
          <td className="cell-sub">{shortDate(t.due_at)}</td>
        </tr>)}
        {list && !list.data.length && <tr><td colSpan={8}><Empty text="No tickets match your filters" /></td></tr>}
        </tbody>
      </table></div>
      {list && <Pagination page={list.page} pages={list.pages} total={list.total} limit={list.limit} onChange={setPage} />}
    </div>

    {showNew && <Modal title="Create Support Ticket" onClose={() => setShowNew(false)} footer={
      <><button className="btn" onClick={() => setShowNew(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={create}>Create ticket</button></>
    } large>
      <Field label="Subject *"><input required value={form.title} onChange={(e) => set('title', e.target.value)} /></Field>
      <Field label="Description"><textarea value={form.description} onChange={(e) => set('description', e.target.value)} /></Field>
      <div className="form-grid-3">
        <Field label="Category"><select value={form.category} onChange={(e) => set('category', e.target.value)}>
          {['network', 'billing', 'installation', 'hardware', 'other'].map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
        </select></Field>
        <Field label="Priority"><select value={form.priority} onChange={(e) => set('priority', e.target.value)}>
          {['low', 'medium', 'high', 'urgent'].map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}
        </select></Field>
        <Field label="Assign To"><select value={form.assigned_to} onChange={(e) => set('assigned_to', e.target.value)}>
          <option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
        </select></Field>
      </div>
    </Modal>}

    {detail && <Drawer title={`${detail.number} · ${detail.title}`} onClose={() => setDetail(null)}>
      <div className="row" style={{ gap: 8, marginBottom: 16 }}>
        <Badge value={detail.status} /><Badge value={detail.priority} />
        <Badge value={titleCase(detail.category)} label={titleCase(detail.category)} />
        <span className="spacer" /><span className="cell-sub">Due {shortDate(detail.due_at)}</span>
      </div>
      <div className="form-grid">
        <Field label="Status"><select value={detail.status} onChange={(e) => update({ status: e.target.value })}>
          {['open', 'in_progress', 'waiting', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
        </select></Field>
        <Field label="Priority"><select value={detail.priority} onChange={(e) => update({ priority: e.target.value })}>
          {['low', 'medium', 'high', 'urgent'].map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}
        </select></Field>
        <Field label="Assigned To"><select value={detail.assigned_to || ''} onChange={(e) => update({ assigned_to: e.target.value || null })}>
          <option value="">Unassigned</option>{users.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
        </select></Field>
        <Field label="Subscriber"><div className="cell-strong" style={{ paddingTop: 8 }}>
          {detail.subscriber_name ? `${detail.subscriber_name} (${detail.account_no})` : '—'}</div></Field>
      </div>
      <div className="card" style={{ padding: 14, marginBottom: 16, background: 'var(--surface-2)' }}>
        <div className="kpi-label" style={{ marginBottom: 6 }}>Initial Report</div>
        <div>{detail.description || '—'}</div>
      </div>
      <div className="kpi-label" style={{ marginBottom: 10 }}>Activity ({detail.comments?.length || 0})</div>
      <div className="stack" style={{ gap: 10 }}>
        {detail.comments?.map((c) => <div key={c.id} className="card" style={{ padding: 12 }}>
          <div className="row" style={{ gap: 8, marginBottom: 6 }}>
            <span className="cell-strong">{c.author_name || 'System'}</span>
            <span className="cell-sub">{dateTime(c.created_at)}</span>
          </div>
          <div>{c.body}</div>
        </div>)}
      </div>
      <div style={{ marginTop: 'auto', paddingTop: 16 }}>
        <Field label="Add Comment"><textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Write an update…" /></Field>
        <button className="btn btn-primary" style={{ width: '100%' }} disabled={!comment.trim()} onClick={addComment}>
          <Send size={14} /> Post Update
        </button>
      </div>
    </Drawer>}
  </>;
}
