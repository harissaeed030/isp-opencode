import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Eye, Megaphone, Send, Trash2, Users } from 'lucide-react';
import { api, dateTime, titleCase } from '../api';
import type { Paged, Subscriber } from '../types';
import { Badge, Empty, Field, Pagination, useToast } from '../components/ui';

type Announcement = { id: number; subject: string; body: string; template: string; segment: any;
  recipient_count: number; author_name: string; created_at: string };

const TEMPLATES = ['announcement', 'maintenance', 'general', 'welcome', 'overdue_reminder', 'quota_warning'];

const blank = { subject: '', body: '', template: 'announcement', status: 'all', plan_id: '', city: '', nas_id: '' };

export default function Announcements() {
  const toast = useToast();
  const [rows, setRows] = useState<Paged<Announcement> | null>(null);
  const [page, setPage] = useState(1);
  const [subs, setSubs] = useState<Subscriber[]>([]);
  const [plans, setPlans] = useState<any[]>([]);
  const [nas, setNas] = useState<any[]>([]);
  const [form, setForm] = useState<any>(blank);
  const [preview, setPreview] = useState<any | null>(null);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    setRows(await api<Paged<Announcement>>(`/announcements?page=${page}&limit=20`));
  }, [page]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api<{ data: Subscriber[] }>('/subscribers?limit=200').then((r) => setSubs(r.data)).catch(() => {});
    api<{ data: any[] }>('/plans').then((r) => setPlans(r.data)).catch(() => {});
    api<{ data: any[] }>('/network/nas').then((r) => setNas(r.data)).catch(() => {});
  }, []);

  const segment = () => ({
    status: form.status && form.status !== 'all' ? form.status : undefined,
    plan_id: form.plan_id ? Number(form.plan_id) : undefined,
    city: form.city || undefined,
    nas_id: form.nas_id ? Number(form.nas_id) : undefined,
  });
  const set = (k: string, v: any) => { setForm((f: any) => ({ ...f, [k]: v })); setPreview(null); };

  const runPreview = async () => {
    try { setPreview(await api<any>('/announcements/preview', { method: 'POST', body: { segment: segment() } })); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const send = async () => {
    setSending(true);
    try {
      const r = await api<any>('/announcements', { method: 'POST', body: {
        subject: form.subject, body: form.body, template: form.template, segment: segment(),
      } });
      toast(`Broadcast delivered to ${r.recipient_count} subscriber${r.recipient_count === 1 ? '' : 's'}`);
      setForm(blank); setPreview(null); setPage(1); load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setSending(false); }
  };

  const remove = async (a: Announcement) => {
    if (!window.confirm(`Delete announcement "${a.subject}"? Delivered notifications will remain in customer inboxes.`)) return;
    try { await api(`/announcements/${a.id}`, { method: 'DELETE' }); toast('Announcement removed'); load(); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const cities = [...new Set(subs.map((s) => s.city).filter(Boolean))].sort();
  const describe = (seg: any) => {
    if (!seg || !Object.keys(seg).length) return 'All subscribers';
    return Object.entries(seg).map(([k, v]) => `${titleCase(k)}: ${v}`).join(' · ');
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Bulk Announcements</h1>
        <p className="page-desc">Broadcast targeted messages to customer inboxes by status, plan, city or NAS.</p></div>
    </div>

    <div className="grid grid-2" style={{ marginBottom: 18 }}>
      <div className="card"><div className="card-header"><div className="card-title"><Megaphone size={16} style={{ verticalAlign: -3, marginRight: 6 }} /> Compose Broadcast</div></div>
        <div className="card-body">
          <Field label="Subject *"><input required value={form.subject} onChange={(e) => set('subject', e.target.value)} placeholder="e.g. Scheduled maintenance this Sunday" /></Field>
          <Field label="Message *"><textarea required rows={5} value={form.body} onChange={(e) => set('body', e.target.value)} placeholder="Write the message customers will see in their portal…" /></Field>
          <div className="form-grid">
            <Field label="Notification Template"><select value={form.template} onChange={(e) => set('template', e.target.value)}>
              {TEMPLATES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}
            </select></Field>
            <Field label="Account Status"><select value={form.status} onChange={(e) => set('status', e.target.value)}>
              <option value="all">All statuses</option>
              {['active', 'suspended', 'pending', 'expired'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}
            </select></Field>
            <Field label="Service Plan"><select value={form.plan_id} onChange={(e) => set('plan_id', e.target.value)}>
              <option value="">Any plan</option>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></Field>
            <Field label="City"><select value={form.city} onChange={(e) => set('city', e.target.value)}>
              <option value="">All cities</option>{cities.map((c) => <option key={c} value={c}>{c}</option>)}
            </select></Field>
            <Field label="NAS / POP"><select value={form.nas_id} onChange={(e) => set('nas_id', e.target.value)}>
              <option value="">Any NAS</option>{nas.map((n) => <option key={n.id} value={n.id}>{n.short_name} — {n.name}</option>)}
            </select></Field>
          </div>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn" onClick={runPreview}><Eye size={15} /> Preview Audience</button>
            <div className="spacer" />
            <button className="btn btn-primary" disabled={sending || !form.subject.trim() || !form.body.trim()}
              onClick={send}><Send size={15} /> {sending ? 'Sending…' : 'Send Broadcast'}</button>
          </div>
          {preview && <div style={{ marginTop: 14, padding: 12, borderRadius: 8, background: 'var(--primary-soft)' }}>
            <div className="row" style={{ gap: 8 }}><Users size={16} />
              <span className="cell-strong">{preview.recipient_count} recipient{preview.recipient_count === 1 ? '' : 's'} matched</span>
              <div className="spacer" /><span className="cell-sub">{Object.entries(preview.by_status || {}).map(([k, v]) => `${titleCase(k)}: ${v}`).join(' · ')}</span>
            </div>
            {preview.sample?.length > 0 && <div className="cell-sub" style={{ marginTop: 6 }}>
              Sample: {preview.sample.slice(0, 5).map((s: any) => s.account_no).join(', ')}
            </div>}
          </div>}
        </div>
      </div>

      <div className="card" style={{ alignSelf: 'start' }}><div className="card-header"><div className="card-title">Delivery Notes</div></div>
        <div className="card-body stack">
          <p className="cell-sub" style={{ marginTop: 0 }}>Messages are delivered as in-app notifications and appear instantly in each customer's portal under <strong>Notices & Alerts</strong>.</p>
          <p className="cell-sub">Audience filters are combined with AND. Leave all filters blank to reach every subscriber.</p>
          <p className="cell-sub">Use <strong>Preview Audience</strong> to check the matched count before sending. Every broadcast is recorded in the staff audit log.</p>
          <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => { window.location.hash = '/notifications'; }}>
            <Bell size={15} /> Open Notification Log
          </button>
        </div>
      </div>
    </div>

    <div className="card"><div className="card-header"><div className="card-title">Broadcast History</div>
      <div className="spacer" /><span className="cell-sub">{rows?.total ?? 0} sent</span></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Subject</th><th>Template</th><th>Audience</th><th className="text-right">Recipients</th><th>Sent By</th><th>Sent At</th><th></th></tr></thead>
        <tbody>{rows?.data.map((a) => <tr key={a.id}>
          <td><div className="cell-strong">{a.subject}</div><div className="cell-sub" style={{ maxWidth: 420, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.body}</div></td>
          <td><Badge value="in_progress" label={titleCase(a.template)} /></td>
          <td className="cell-sub">{describe(a.segment)}</td>
          <td className="text-right tabular cell-strong"><Users size={13} style={{ verticalAlign: -2, marginRight: 4 }} />{a.recipient_count}</td>
          <td className="cell-sub">{a.author_name || 'System'}</td>
          <td className="cell-sub">{dateTime(a.created_at)}</td>
          <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => remove(a)}><Trash2 size={14} /></button></td>
        </tr>)}
        {rows && !rows.data.length && <tr><td colSpan={7}><Empty text="No broadcasts sent yet" /></td></tr>}</tbody>
      </table></div>
      {rows && <Pagination page={rows.page} pages={rows.pages} total={rows.total} limit={rows.limit} onChange={setPage} />}
    </div>
  </>;
}
