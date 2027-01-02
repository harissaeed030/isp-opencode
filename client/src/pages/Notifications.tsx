import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Play, Save, ShieldAlert } from 'lucide-react';
import { api, dateTime, titleCase } from '../api';
import { Badge, Empty, Field, Pagination, useToast } from '../components/ui';

export default function Notifications({ user }: { user?: any }) {
  const toast = useToast();
  const isAdmin = ['admin', 'super_admin'].includes(user?.role);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [list, setList] = useState<any | null>(null);
  const [template, setTemplate] = useState('');
  const [page, setPage] = useState(1);
  const [preview, setPreview] = useState<any | null>(null);
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '25' });
    if (template) q.set('template', template);
    const [s, n] = await Promise.all([
      api<{ settings: Record<string, string> }>('/settings'),
      api<any>(`/notifications?${q}`),
    ]);
    setSettings(s.settings); setList(n);
  }, [page, template]);
  useEffect(() => { load(); }, [load]);

  const run = async (dryRun: boolean) => {
    setRunning(true);
    try {
      const r = await api<any>('/dunning/run', { method: 'POST', body: { dry_run: dryRun } });
      setPreview(r);
      toast(dryRun ? 'Preview completed' : `Dunning complete: ${r.reminders} reminders, ${r.suspensions} suspensions`);
      if (!dryRun) load();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setRunning(false); }
  };

  const save = async () => {
    try {
      await api('/settings', { method: 'PUT', body: settings });
      toast('Dunning rules saved');
    } catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Collections & Notifications</h1><p className="page-desc">Automated overdue reminders, suspension rules and the customer notification log.</p></div>
      <div className="spacer" />
      <button className="btn" disabled={running} onClick={() => run(true)}>Preview Rules</button>
      <button className="btn btn-primary" disabled={running} onClick={() => run(false)}><Play size={15} /> {running ? 'Running…' : 'Run Dunning Now'}</button>
    </div>

    <div className="grid grid-2" style={{ marginBottom: 18 }}>
      <div className="card"><div className="card-header">
        <div className="card-title">Automated Dunning Rules</div><div className="spacer" />
        <Badge value={settings.dunning_enabled === 'true' ? 'active' : 'suspended'} label={settings.dunning_enabled === 'true' ? 'Enabled' : 'Disabled'} /></div>
        <div className="card-body">
          <div className="form-grid">
            <Field label="Automation"><select disabled={!isAdmin} value={settings.dunning_enabled || 'true'} onChange={(e) => setSettings({ ...settings, dunning_enabled: e.target.value })}>
              <option value="true">Enabled</option><option value="false">Disabled</option></select></Field>
            <Field label="Send Reminder After (days overdue)"><input type="number" min="0" disabled={!isAdmin} value={settings.dunning_reminder_days || '7'}
              onChange={(e) => setSettings({ ...settings, dunning_reminder_days: e.target.value })} /></Field>
            <Field label="Auto-Suspend After (days overdue)"><input type="number" min="1" disabled={!isAdmin} value={settings.dunning_suspend_days || '45'}
              onChange={(e) => setSettings({ ...settings, dunning_suspend_days: e.target.value })} /></Field>
          </div>
          {isAdmin ? <button className="btn btn-primary btn-sm" onClick={save}><Save size={14} /> Save Rules</button>
            : <p className="hint">Only administrators can change dunning rules.</p>}
          <p className="hint">When a run executes, overdue unpaid invoices trigger one reminder after the threshold and automatically suspend the subscriber after the suspension threshold. Customers see these notices in their portal.</p>
          {preview && <div className="card" style={{ marginTop: 14, padding: 12, background: 'var(--surface-2)' }}>
            <div className="row" style={{ gap: 8, marginBottom: 6 }}><ShieldAlert size={15} />
              <strong>{preview.dryRun ? 'Dry-run preview' : 'Last run result'}</strong></div>
            <div className="cell-sub">Scanned {preview.scanned} overdue invoices · {preview.reminders} reminder(s) · {preview.suspensions} suspension(s)</div>
          </div>}
        </div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title">Notification Channels</div></div>
        <div className="card-body stack" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
            <div><div className="cell-strong">In-App Customer Portal</div><div className="cell-sub">Delivered to the subscriber's Notices & Alerts tab.</div></div>
            <Badge value="active" label="Active" /></div>
          <div className="row" style={{ justifyContent: 'space-between', paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
            <div><div className="cell-strong">Payment Receipts</div><div className="cell-sub">Automatically generated whenever a payment is recorded.</div></div>
            <Badge value="active" label="Active" /></div>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div><div className="cell-strong">Templates</div><div className="cell-sub">invoice_due · overdue_reminder · suspension_notice · payment_received · maintenance</div></div>
            <Bell size={18} style={{ color: 'var(--text-muted)' }} /></div>
        </div>
      </div>
    </div>

    <div className="card">
      <div className="card-body" style={{ paddingBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <select value={template} onChange={(e) => { setTemplate(e.target.value); setPage(1); }}>
            <option value="">All templates</option>
            {['overdue_reminder', 'suspension_notice', 'payment_received', 'maintenance', 'general'].map((t) =>
              <option key={t} value={t}>{titleCase(t)}</option>)}
          </select>
          <span className="spacer" /><span className="cell-sub">{list?.total ?? 0} notifications</span>
        </div>
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Subject</th><th>Subscriber</th><th>Template</th><th>Channel</th><th>Sent</th></tr></thead>
        <tbody>{list?.data.map((n: any) => <tr key={n.id}>
          <td><div className="cell-strong">{n.subject}</div><div className="cell-sub">{n.body}</div></td>
          <td><div className="cell-strong">{n.full_name}</div><div className="cell-sub mono">{n.account_no}</div></td>
          <td><Badge value={titleCase(n.template)} label={titleCase(n.template)} /></td>
          <td className="cell-sub">{titleCase(n.channel)}</td>
          <td className="cell-sub">{dateTime(n.created_at)}</td>
        </tr>)}
        {list && !list.data.length && <tr><td colSpan={5}><Empty text="No notifications yet" /></td></tr>}</tbody>
      </table></div>
      {list && <Pagination page={list.page} pages={list.pages} total={list.total} limit={list.limit} onChange={setPage} />}
    </div>
  </>;
}
