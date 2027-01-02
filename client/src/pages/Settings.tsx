import React, { useCallback, useEffect, useState } from 'react';
import { Download, Plus, RotateCcw, Save, Shield, Trash2, Upload } from 'lucide-react';
import { api, dateTime, download, titleCase } from '../api';
import type { User } from '../types';
import { Badge, Confirm, Empty, Field, Modal, useToast } from '../components/ui';

export default function Settings({ user }: { user: User }) {
  const toast = useToast();
  const [tab, setTab] = useState('general');
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [users, setUsers] = useState<User[]>([]);
  const [audit, setAudit] = useState<any[]>([]);
  const [showUser, setShowUser] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);
  const [uForm, setUForm] = useState<any>({ username: '', full_name: '', email: '', password: '', role: 'support', active: '1' });
  const [delUser, setDelUser] = useState<User | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [pw, setPw] = useState({ current_password: '', new_password: '' });

  const load = useCallback(async () => {
    setSettings((await api<{ settings: Record<string, string> }>('/settings')).settings);
    api<{ data: User[] }>('/users').then((r) => setUsers(r.data)).catch(() => {});
    api<{ data: any[] }>('/audit?limit=100').then((r) => setAudit(r.data)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const setS = (k: string, v: string) => setSettings((s) => ({ ...s, [k]: v }));
  const saveSettings = async () => {
    try { await api('/settings', { method: 'PUT', body: settings }); toast('Settings saved'); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const changePassword = async () => {
    try { await api('/auth/change-password', { method: 'POST', body: pw }); toast('Password changed'); setPw({ current_password: '', new_password: '' }); }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const saveUser = async () => {
    try {
      const body = { ...uForm, active: Number(uForm.active) };
      if (editingUser) await api(`/users/${editingUser.id}`, { method: 'PUT', body });
      else await api('/users', { method: 'POST', body });
      toast(editingUser ? 'Staff user updated' : 'Staff user created'); setShowUser(false); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const restore = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await api('/backup/restore', { method: 'POST', body: JSON.parse(text) });
      toast('Backup restored successfully'); load();
    } catch (err: any) { toast(err.message || 'Invalid backup file', 'error'); }
    e.target.value = '';
  };

  const isAdmin = user.role === 'admin';

  return <>
    <div className="page-header"><div><h1 className="page-title">Settings & Staff</h1><p className="page-desc">Organization profile, RADIUS server, staff access and data management.</p></div></div>
    <div className="tabs">
      {[['general', 'General'], ['portal', 'Portal & Automation'], ['radius', 'RADIUS Server'], ['staff', 'Staff & Roles'], ['audit', 'Audit Log'], ['backup', 'Backup & Data']].map(([k, label]) =>
        <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
    </div>

    {tab === 'general' && <div className="grid grid-2">
      <div className="card"><div className="card-header"><div className="card-title">Organization & Invoicing</div></div><div className="card-body">
        <div className="form-grid">
          <Field label="Organization Name"><input disabled={!isAdmin} value={settings.org_name || ''} onChange={(e) => setS('org_name', e.target.value)} /></Field>
          <Field label="Tagline"><input disabled={!isAdmin} value={settings.org_tagline || ''} onChange={(e) => setS('org_tagline', e.target.value)} /></Field>
          <Field label="Billing Email"><input disabled={!isAdmin} value={settings.org_email || ''} onChange={(e) => setS('org_email', e.target.value)} /></Field>
          <Field label="Support Phone"><input disabled={!isAdmin} value={settings.org_phone || ''} onChange={(e) => setS('org_phone', e.target.value)} /></Field>
          <Field label="Currency Code"><input disabled={!isAdmin} value={settings.currency || ''} onChange={(e) => setS('currency', e.target.value)} /></Field>
          <Field label="Currency Symbol"><input disabled={!isAdmin} value={settings.currency_symbol || ''} onChange={(e) => setS('currency_symbol', e.target.value)} /></Field>
          <Field label="Tax Rate (%)"><input disabled={!isAdmin} type="number" step="0.1" min="0" value={settings.tax_rate || ''} onChange={(e) => setS('tax_rate', e.target.value)} /></Field>
          <Field label="Invoice Prefix"><input disabled={!isAdmin} value={settings.invoice_prefix || ''} onChange={(e) => setS('invoice_prefix', e.target.value)} /></Field>
          <Field label="Payment Prefix"><input disabled={!isAdmin} value={settings.payment_prefix || ''} onChange={(e) => setS('payment_prefix', e.target.value)} /></Field>
          <Field label="Invoice Due (days)"><input disabled={!isAdmin} type="number" min="1" value={settings.billing_due_days || ''} onChange={(e) => setS('billing_due_days', e.target.value)} /></Field>
        </div>
        <Field label="Business Address"><textarea disabled={!isAdmin} value={settings.org_address || ''} onChange={(e) => setS('org_address', e.target.value)} /></Field>
        {isAdmin && <button className="btn btn-primary" onClick={saveSettings}><Save size={15} /> Save Settings</button>}
      </div></div>
      <div className="card" style={{ alignSelf: 'start' }}><div className="card-header"><div className="card-title">Change My Password</div></div><div className="card-body">
        <Field label="Current Password"><input type="password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></Field>
        <Field label="New Password" hint="Minimum 8 characters with upper, lower and a number"><input type="password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></Field>
        <button className="btn btn-primary" disabled={!pw.current_password || pw.new_password.length < 8} onClick={changePassword}>Update Password</button>
      </div></div>
    </div>}

    {tab === 'portal' && <div className="grid grid-2">
      <div className="card"><div className="card-header"><div className="card-title">Customer Self-Service Portal</div></div><div className="card-body">
        <p className="cell-sub" style={{ marginTop: 0 }}>Customers sign in with their account number (or PPPoE username) and PPPoE password to view invoices, submit payments, monitor usage, raise tickets and read network notices.</p>
        <div className="form-grid">
          <Field label="Enable Portal"><select disabled={!isAdmin} value={settings.portal_enabled || 'true'} onChange={(e) => setS('portal_enabled', e.target.value)}>
            <option value="true">Enabled</option><option value="false">Disabled</option>
          </select></Field>
          <Field label="Allow Online Payments"><select disabled={!isAdmin} value={settings.portal_allow_payments || 'true'} onChange={(e) => setS('portal_allow_payments', e.target.value)}>
            <option value="true">Enabled</option><option value="false">Disabled</option>
          </select></Field>
          <Field label="Automated Dunning"><select disabled={!isAdmin} value={settings.dunning_enabled || 'true'} onChange={(e) => setS('dunning_enabled', e.target.value)}>
            <option value="true">Enabled</option><option value="false">Disabled</option>
          </select></Field>
          <Field label="Reminder After (days overdue)"><input disabled={!isAdmin} type="number" min="0" value={settings.dunning_reminder_days || '7'} onChange={(e) => setS('dunning_reminder_days', e.target.value)} /></Field>
          <Field label="Auto-Suspend After (days overdue)"><input disabled={!isAdmin} type="number" min="1" value={settings.dunning_suspend_days || '45'} onChange={(e) => setS('dunning_suspend_days', e.target.value)} /></Field>
        </div>
        <div className="card-title" style={{ margin: '18px 0 10px' }}>Fair Usage Policy (FUP)</div>
        <div className="form-grid">
          <Field label="Enable FUP Throttling"><select disabled={!isAdmin} value={settings.fup_enabled || 'true'} onChange={(e) => setS('fup_enabled', e.target.value)}>
            <option value="true">Enabled</option><option value="false">Disabled</option>
          </select></Field>
          <Field label="Warning Threshold (%)"><input disabled={!isAdmin} type="number" min="1" max="100" value={settings.fup_warning_pct || '80'} onChange={(e) => setS('fup_warning_pct', e.target.value)} /></Field>
          <Field label="Throttled Speed (Mbps)"><input disabled={!isAdmin} type="number" min="1" max="1000" value={settings.fup_throttle_mbps || '2'} onChange={(e) => setS('fup_throttle_mbps', e.target.value)} /></Field>
        </div>
        {isAdmin && <button className="btn btn-primary" onClick={saveSettings}><Save size={15} /> Save Portal Settings</button>}
      </div></div>
      <div className="card" style={{ alignSelf: 'start' }}><div className="card-header"><div className="card-title">Quick Links</div></div><div className="card-body stack">
        <button className="btn" onClick={() => { window.location.hash = '/portal'; }}>Open Customer Portal →</button>
        <button className="btn" onClick={() => { window.location.hash = '/notifications'; }}>Collections & Notification Log</button>
        <button className="btn" onClick={() => { window.location.hash = '/events'; }}>Network Status & Maintenance</button>
        <p className="hint">Portal sessions are signed separately from staff sessions (24h TTL) and can only access their own subscriber's data.</p>
      </div></div>
    </div>}

    {tab === 'radius' && <div className="card" style={{ maxWidth: 720 }}>
      <div className="card-header"><div className="card-title">Built-in RADIUS Server</div><span className="spacer" /><Badge value={settings.radius_enabled === 'true' ? 'active' : 'suspended'} label={settings.radius_enabled === 'true' ? 'Enabled' : 'Disabled'} /></div>
      <div className="card-body">
        <p className="cell-sub" style={{ marginTop: 0 }}>The server listens on UDP for Access-Request (RFC 2865), Accounting-Request (RFC 2864) and Disconnect-Request (CoA port 3799). Point your NAS devices to this host and register their IP and shared secret in NAS Devices.</p>
        <div className="form-grid">
          <Field label="Enable RADIUS Listener"><select disabled={!isAdmin} value={settings.radius_enabled || 'true'} onChange={(e) => setS('radius_enabled', e.target.value)}>
            <option value="true">Enabled</option><option value="false">Disabled</option>
          </select></Field>
          <Field label="Bind Host"><input disabled={!isAdmin} value={settings.radius_bind_host || ''} onChange={(e) => setS('radius_bind_host', e.target.value)} /></Field>
          <Field label="Authentication Port"><input disabled={!isAdmin} type="number" value={settings.radius_auth_port || ''} onChange={(e) => setS('radius_auth_port', e.target.value)} /></Field>
          <Field label="Accounting Port"><input disabled={!isAdmin} type="number" value={settings.radius_acct_port || ''} onChange={(e) => setS('radius_acct_port', e.target.value)} /></Field>
          <Field label="Default Shared Secret"><input disabled={!isAdmin} value={settings.radius_secret || ''} onChange={(e) => setS('radius_secret', e.target.value)} /></Field>
          <Field label="Session Timeout (seconds)"><input disabled={!isAdmin} type="number" value={settings.session_timeout_sec || ''} onChange={(e) => setS('session_timeout_sec', e.target.value)} /></Field>
        </div>
        {isAdmin && <button className="btn btn-primary" onClick={saveSettings}><Save size={15} /> Save RADIUS Settings</button>}
      </div>
    </div>}

    {tab === 'staff' && <div className="card">
      <div className="card-header"><div className="card-title">Staff Accounts</div><div className="spacer" />
        {isAdmin && <button className="btn btn-sm btn-primary" onClick={() => { setEditingUser(null); setUForm({ username: '', full_name: '', email: '', password: '', role: 'support', active: '1' }); setShowUser(true); }}><Plus size={14} /> Add Staff</button>}
      </div>
      <div className="table-wrap"><table>
        <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th>Last Login</th><th></th></tr></thead>
        <tbody>{users.map((u) => <tr key={u.id}>
          <td><div className="cell-strong">{u.full_name}</div><div className="cell-sub">{u.email}</div></td>
          <td className="mono">@{u.username}</td>
          <td><Badge value={titleCase(u.role)} label={titleCase(u.role)} /></td>
          <td><Badge value={u.active ? 'active' : 'suspended'} label={u.active ? 'Active' : 'Disabled'} /></td>
          <td className="cell-sub">{dateTime(u.last_login_at)}</td>
          <td className="text-right">{isAdmin && <>
            <button className="btn btn-sm btn-ghost" onClick={() => { setEditingUser(u); setUForm({ ...u, password: '', active: String(u.active ? 1 : 0) }); setShowUser(true); }}>Edit</button>
            <button className="btn btn-sm btn-ghost" disabled={u.id === user.id} onClick={() => setDelUser(u)}><Trash2 size={14} /></button>
          </>}</td>
        </tr>)}</tbody>
      </table></div>
    </div>}

    {tab === 'audit' && <div className="card">
      <div className="card-header"><div className="card-title">Audit Log</div><div className="spacer" /><span className="badge badge-neutral"><Shield size={12} /> {audit.length} events</span></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Time</th><th>User</th><th>Action</th><th>Entity</th><th>IP</th></tr></thead>
        <tbody>{audit.map((a) => <tr key={a.id}>
          <td className="cell-sub">{dateTime(a.created_at)}</td>
          <td className="cell-strong">{a.username || 'System'}</td>
          <td className="mono">{a.action}</td>
          <td className="cell-sub">{a.entity_type} {a.entity_id ? `#${a.entity_id}` : ''}</td>
          <td className="mono cell-sub">{a.ip_address || '—'}</td>
        </tr>)}
        {!audit.length && <tr><td colSpan={5}><Empty text="No audit events (admin access required)" /></td></tr>}
        </tbody>
      </table></div>
    </div>}

    {tab === 'backup' && <div className="card" style={{ maxWidth: 720 }}>
      <div className="card-header"><div className="card-title">Backup & Restore</div></div>
      <div className="card-body stack">
        <div className="row" style={{ justifyContent: 'space-between', paddingBottom: 14, borderBottom: '1px solid var(--border)' }}>
          <div><div className="cell-strong">Download Database Backup</div><div className="cell-sub">Full JSON snapshot of all tables including settings and staff accounts.</div></div>
          <button className="btn" onClick={() => download('/backup', 'isp-backup.json')}><Download size={15} /> Download</button>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', paddingBottom: 14, borderBottom: '1px solid var(--border)' }}>
          <div><div className="cell-strong">Restore from Backup</div><div className="cell-sub">Replaces current database contents with a previously exported snapshot.</div></div>
          <label className="btn" style={{ margin: 0 }}><Upload size={15} /> Restore<input type="file" accept=".json,application/json" hidden onChange={restore} /></label>
        </div>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><div className="cell-strong">Reset Demo Data</div><div className="cell-sub">Reload the full sample ISP dataset. All current data will be erased.</div></div>
          <button className="btn btn-danger" disabled={!isAdmin} onClick={() => setConfirmReset(true)}><RotateCcw size={15} /> Reset Demo</button>
        </div>
      </div>
    </div>}

    {showUser && <Modal title={editingUser ? `Edit ${editingUser.full_name}` : 'Add Staff User'} onClose={() => setShowUser(false)} footer={
      <><button className="btn" onClick={() => setShowUser(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={saveUser}>Save user</button></>
    }>
      <div className="form-grid">
        <Field label="Username *"><input required disabled={!!editingUser} value={uForm.username} onChange={(e) => setUForm({ ...uForm, username: e.target.value })} /></Field>
        <Field label="Full Name *"><input required value={uForm.full_name} onChange={(e) => setUForm({ ...uForm, full_name: e.target.value })} /></Field>
        <Field label="Email"><input value={uForm.email} onChange={(e) => setUForm({ ...uForm, email: e.target.value })} /></Field>
        <Field label="Role"><select value={uForm.role} onChange={(e) => setUForm({ ...uForm, role: e.target.value })}>
          {['admin', 'billing', 'support', 'technician'].map((r) => <option key={r} value={r}>{titleCase(r)}</option>)}
        </select></Field>
        <Field label={editingUser ? 'New Password (blank = keep)' : 'Password *'}>
          <input type="password" required={!editingUser} value={uForm.password} onChange={(e) => setUForm({ ...uForm, password: e.target.value })} />
        </Field>
        <Field label="Status"><select value={uForm.active} onChange={(e) => setUForm({ ...uForm, active: e.target.value })}>
          <option value="1">Active</option><option value="0">Disabled</option>
        </select></Field>
      </div>
    </Modal>}
    {delUser && <Confirm title="Delete staff user?" message={`Remove @${delUser.username}?`}
      onConfirm={async () => { await api(`/users/${delUser.id}`, { method: 'DELETE' }); toast('User deleted'); setDelUser(null); load(); }}
      onClose={() => setDelUser(null)} />}
    {confirmReset && <Confirm title="Reset all data?" message="This will erase all subscribers, invoices, payments, sessions and tickets and reload the demo dataset. Continue?"
      onConfirm={async () => { await api('/system/reset-demo', { method: 'POST', body: {} }); toast('Demo data restored'); setConfirmReset(false); load(); }}
      onClose={() => setConfirmReset(false)} />}
  </>;
}
