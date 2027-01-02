import React, { useCallback, useEffect, useState } from 'react';
import { KeyRound, Lock, LogOut, Shield, ShieldCheck, Smartphone } from 'lucide-react';
import { api, dateTime } from '../api';
import { Badge, Empty, Field, useToast } from '../components/ui';

type Tab = '2fa' | 'sessions' | 'logins' | 'policy' | 'events' | 'permissions';
export default function Security({ user }: { user: any }) {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('2fa');
  const [overview, setOverview] = useState<any>(null);
  const [sessions, setSessions] = useState<any[]>([]);
  const [logins, setLogins] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [permissions, setPermissions] = useState<Record<string, string[]>>({});
  const [setup, setSetup] = useState<any>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [policy, setPolicy] = useState<any>({});

  const isAdmin = ['admin', 'super_admin'].includes(user?.role);
  const load = useCallback(async () => {
    try {
      const se = await api<any>('/security/sessions');
      setSessions(se.data || []);
    } catch (e: any) { toast(e.message, 'error'); }
    if (!isAdmin) return;
    try {
      const [ov, li, ev, pe] = await Promise.all([
        api<any>('/security/overview'), api<any>('/security/login-history'),
        api<any>('/security/events'), api<any>('/security/permissions'),
      ]);
      setOverview(ov); setLogins(li.data || []); setEvents(ev.data || []);
      setPermissions(pe.data || {}); setPolicy(ov.policy || {});
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast, isAdmin]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<any>, msg: string) => {
    try { await fn(); toast(msg); load(); } catch (e: any) { toast(e.message, 'error'); }
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Enterprise Security</h1>
        <p className="page-desc">Two-factor authentication, session control, IP policy, login history and granular permissions.</p></div>
    </div>

    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      <div className="card kpi"><div className="kpi-label">Active Sessions</div><div className="kpi-value">{overview?.active_sessions ?? '—'}</div><div className="kpi-foot">Across all staff</div></div>
      <div className="card kpi"><div className="kpi-label">2FA Enabled</div><div className="kpi-value">{overview?.two_factor_users ?? '—'}</div><div className="kpi-foot">Staff accounts</div></div>
      <div className="card kpi"><div className="kpi-label">Failed Logins / Lockout</div><div className="kpi-value">{policy?.max_failed_logins ?? '—'}</div><div className="kpi-foot">{policy?.lockout_minutes ?? '—'} min lockout</div></div>
      <div className="card kpi"><div className="kpi-label">Session Lifetime</div><div className="kpi-value">{policy?.session_hours ?? '—'}h</div><div className="kpi-foot">Revocable JWT sessions</div></div>
    </div>

    <div className="tabs">
      {((isAdmin
        ? [['2fa', 'Two-Factor Auth'], ['sessions', 'Sessions'], ['logins', 'Login History'],
           ['policy', 'Security Policy'], ['events', 'Security Events'], ['permissions', 'RBAC Matrix']]
        : [['2fa', 'Two-Factor Auth'], ['sessions', 'Sessions']]) as [Tab, string][])
        .map(([id, label]) => <button key={id} className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>{label}</button>)}
    </div>

    {tab === '2fa' && <div className="grid grid-2">
      <div className="card"><div className="card-header"><div className="card-title"><Smartphone size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Authenticator App (TOTP)</div></div>
        <div className="card-body stack">
          <Badge value={user.two_factor_enabled ? 'active' : 'pending'} label={user.two_factor_enabled ? '2FA Enabled' : '2FA Not Enrolled'} />
          <p className="cell-sub" style={{ margin: 0 }}>Enroll with Google Authenticator, Authy or any RFC 6238 compatible app. Keep the one-time backup codes in a safe place.</p>
          <button className="btn btn-primary" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => api('/security/2fa/setup', { method: 'POST' }).then((r) => setSetup(r)), 'Secret generated — enter the 6-digit code to enable 2FA')}>
            <KeyRound size={15} /> {setup ? 'Regenerate Secret' : 'Start 2FA Setup'}
          </button>
          {setup && <div style={{ padding: 14, borderRadius: 10, background: 'var(--surface-2)' }}>
            <div className="kpi-label">Secret Key</div>
            <div className="mono" style={{ fontSize: 16, fontWeight: 700, letterSpacing: 2, margin: '6px 0' }}>{setup.secret}</div>
            <div className="cell-sub" style={{ wordBreak: 'break-all', fontSize: 11 }}>{setup.otpauth_uri}</div>
            <div className="kpi-label" style={{ marginTop: 12 }}>Backup Codes (shown once)</div>
            <div className="mono" style={{ fontSize: 12, marginTop: 4 }}>{setup.backup_codes.join('  ·  ')}</div>
            <div className="row" style={{ marginTop: 14 }}>
              <input style={{ maxWidth: 160 }} value={code} onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" />
              <button className="btn btn-primary" onClick={() => run(() => api('/security/2fa/enable', { method: 'POST', body: { code } }), '2FA enabled')}>Verify & Enable</button>
            </div>
          </div>}
        </div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title"><Lock size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Disable 2FA</div></div>
        <div className="card-body stack">
          <p className="cell-sub" style={{ margin: 0 }}>Disabling 2FA requires your current password plus a valid authenticator or backup code.</p>
          <Field label="Current Password"><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <Field label="Authenticator / Backup Code"><input value={code} onChange={(e) => setCode(e.target.value)} /></Field>
          <button className="btn btn-danger" style={{ alignSelf: 'flex-start' }} disabled={!password || !code}
            onClick={() => run(() => api('/security/2fa/disable', { method: 'POST', body: { password, code } }), '2FA disabled')}>Disable 2FA</button>
          <div style={{ height: 12 }} />
          <div className="kpi-label">Password Reset Request</div>
          <p className="cell-sub">Reset tokens are emailed through the configured SMTP adapter. Never returned in the API response in production.</p>
        </div>
      </div>
    </div>}

    {tab === 'sessions' && <div className="card">
      <div className="card-header"><div className="card-title">Active & Revoked Sessions</div>
        <div className="spacer" /><button className="btn btn-sm btn-danger" onClick={() => run(() => api('/security/sessions/revoke-all', { method: 'POST' }), 'All other sessions revoked')}><LogOut size={14} /> Revoke All My Sessions</button></div>
      <div className="table-wrap"><table>
        <thead><tr><th>User</th><th>IP Address</th><th>Device / User Agent</th><th>Created</th><th>Expires</th><th>Status</th><th></th></tr></thead>
        <tbody>{sessions.map((s) => <tr key={s.token_jti}>
          <td className="cell-strong">{s.username || `User #${s.user_id}`}</td>
          <td className="mono">{s.ip_address || '—'}</td>
          <td className="cell-sub" style={{ maxWidth: 300, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.user_agent || '—'}</td>
          <td className="cell-sub">{dateTime(s.created_at)}</td>
          <td className="cell-sub">{dateTime(s.expires_at)}</td>
          <td>{s.revoked_at ? <Badge value="expired" /> : s.is_current ? <Badge value="active" label="Current" /> : <Badge value="open" label="Active" />}</td>
          <td className="text-right">{!s.revoked_at && !s.is_current && <button className="btn btn-sm btn-ghost" onClick={() => run(() => api(`/security/sessions/${encodeURIComponent(s.token_jti)}`, { method: 'DELETE' }), 'Session revoked')}>Revoke</button>}</td>
        </tr>)}
        {!sessions.length && <tr><td colSpan={7}><Empty text="No sessions recorded" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {tab === 'logins' && <div className="card"><div className="card-header"><div className="card-title">Login History</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>When</th><th>Username</th><th>Result</th><th>IP Address</th><th>Reason</th><th>User Agent</th></tr></thead>
        <tbody>{logins.map((l) => <tr key={l.id}>
          <td className="cell-sub">{dateTime(l.created_at)}</td><td className="cell-strong">{l.username}</td>
          <td><Badge value={l.status === 'success' ? 'active' : 'failed'} label={l.status} /></td>
          <td className="mono">{l.ip_address}</td><td className="cell-sub">{l.reason || '—'}</td>
          <td className="cell-sub" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.user_agent || '—'}</td>
        </tr>)}
        {!logins.length && <tr><td colSpan={6}><Empty text="No login events" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {tab === 'policy' && <div className="grid grid-2">
      <div className="card"><div className="card-header"><div className="card-title"><Shield size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Authentication Policy</div></div>
        <div className="card-body">
          <Field label="Require 2FA for Administrators"><select value={policy.require_2fa_admin ? 'true' : 'false'} disabled={user?.role !== 'super_admin'} onChange={(e) => setPolicy((p: any) => ({ ...p, require_2fa_admin: e.target.value === 'true' }))}>
            <option value="false">Optional</option><option value="true">Required for admin / super_admin</option></select></Field>
          <div className="form-grid">
            <Field label="Session Lifetime (hours)"><input type="number" min={1} max={8760} value={policy.session_hours ?? 168} onChange={(e) => setPolicy((p: any) => ({ ...p, session_hours: Number(e.target.value) }))} /></Field>
            <Field label="Max Failed Logins"><input type="number" min={1} max={50} value={policy.max_failed_logins ?? 5} onChange={(e) => setPolicy((p: any) => ({ ...p, max_failed_logins: Number(e.target.value) }))} /></Field>
            <Field label="Lockout Minutes"><input type="number" min={1} max={1440} value={policy.lockout_minutes ?? 15} onChange={(e) => setPolicy((p: any) => ({ ...p, lockout_minutes: Number(e.target.value) }))} /></Field>
          </div>
          <button className="btn btn-primary" onClick={() => run(() => api('/security/policy', { method: 'PUT', body: {
            ...(user?.role === 'super_admin' ? { security_require_2fa_admin: policy.require_2fa_admin ? 'true' : 'false' } : {}),
            security_session_hours: Number(policy.session_hours ?? 168),
            security_max_failed_logins: Number(policy.max_failed_logins ?? 5),
            security_lockout_minutes: Number(policy.lockout_minutes ?? 15),
          } }), 'Policy updated')}><ShieldCheck size={15} /> Save Policy</button>
        </div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title">Access Controls</div></div>
        <div className="card-body stack">
          <p className="cell-sub" style={{ margin: 0 }}>Per-user and per-tenant IP allowlists accept single IPv4 addresses or CIDR ranges (e.g. 203.0.113.0/24). Restrictions are enforced on every authenticated API request.</p>
          <Field label="Your IP Allowlist (comma-separated CIDRs)"><input defaultValue="" placeholder="e.g. 203.0.113.10, 198.51.100.0/24" id="ip-allowlist" /></Field>
          <button className="btn" onClick={() => run(() => api(`/security/users/${user.id}/ip-allowlist`, { method: 'PUT', body: { ip_allowlist: (document.getElementById('ip-allowlist') as HTMLInputElement)?.value || '' } }), 'IP allowlist updated')}>Apply IP Restriction</button>
          <div className="kpi-label" style={{ marginTop: 12 }}>Portal Controls</div>
          <div className="row"><label><input type="checkbox" checked={policy.portal_enabled === true || policy.portal_enabled === 'true'} onChange={(e) => setPolicy((p: any) => ({ ...p, portal_enabled: e.target.checked }))} /> Customer portal enabled</label></div>
          <div className="row"><label><input type="checkbox" checked={policy.portal_allow_payments === true || policy.portal_allow_payments === 'true'} onChange={(e) => setPolicy((p: any) => ({ ...p, portal_allow_payments: e.target.checked }))} /> Portal online payments enabled</label></div>
          <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => run(() => api('/security/policy', { method: 'PUT', body: {
            portal_enabled: (policy.portal_enabled === true || policy.portal_enabled === 'true') ? 'true' : 'false',
            portal_allow_payments: (policy.portal_allow_payments === true || policy.portal_allow_payments === 'true') ? 'true' : 'false',
          } }), 'Portal policy updated')}>Save Portal Policy</button>
        </div>
      </div>
    </div>}

    {tab === 'events' && <div className="card"><div className="card-header"><div className="card-title">Security Event Stream</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>When</th><th>Kind</th><th>Severity</th><th>IP</th><th>Detail</th></tr></thead>
        <tbody>{events.map((e) => <tr key={e.id}>
          <td className="cell-sub">{dateTime(e.created_at)}</td><td className="mono cell-strong">{e.kind}</td>
          <td><Badge value={e.severity === 'critical' ? 'suspended' : e.severity === 'warning' ? 'pending' : 'open'} label={e.severity} /></td>
          <td className="mono">{e.ip_address || '—'}</td><td className="cell-sub">{e.detail || '—'}</td>
        </tr>)}
        {!events.length && <tr><td colSpan={5}><Empty text="No security events yet" /></td></tr>}</tbody>
      </table></div>
    </div>}

    {tab === 'permissions' && <div className="card"><div className="card-header"><div className="card-title">Role Permission Matrix</div><div className="card-subtitle">Granular capability-based access control</div></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Role</th><th>Permissions</th></tr></thead>
        <tbody>{Object.entries(permissions).map(([role, list]) => <tr key={role}>
          <td className="cell-strong" style={{ textTransform: 'capitalize' }}>{role.replace('_', ' ')}</td>
          <td><div className="row" style={{ flexWrap: 'wrap', gap: 5 }}>{list.map((p) => <span key={p} className="badge badge-neutral" style={{ fontSize: 11 }}>{p}</span>)}</div></td>
        </tr>)}</tbody>
      </table></div>
    </div>}
  </>;
}
