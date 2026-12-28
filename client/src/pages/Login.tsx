import React, { useState } from 'react';
import { BarChart3, Radio, ShieldCheck, Wifi, Zap } from 'lucide-react';
import { api, setToken } from '../api';
import type { User } from '../types';

export default function Login({ onLogin }: { onLogin: (user: User) => void }) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('admin123');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api<{ token: string; user: User }>('/auth/login', { method: 'POST', body: { username, password } });
      setToken(res.token);
      onLogin(res.user);
    } catch (err: any) {
      setError(err.message || 'Login failed');
    } finally { setBusy(false); }
  };

  const quick = (u: string, p: string) => { setUsername(u); setPassword(p); };

  return <div className="login-page">
    <div className="login-hero">
      <div>
        <div className="row" style={{ gap: 12 }}>
          <div className="brand-mark" style={{ width: 44, height: 44 }}><Wifi size={24} /></div>
          <div><div style={{ fontSize: 20, fontWeight: 750 }}>ISP Suite</div><div style={{ fontSize: 12, color: '#a5b4fc' }}>Internet Service Provider Platform</div></div>
        </div>
        <h1 style={{ marginTop: 72 }}>Run your network.<br />Bill your customers.<br />Grow your fiber.</h1>
        <p>One integrated platform for subscriber management, automated billing, RADIUS/PPPoE authentication, accounting, and support operations.</p>
        <div className="login-features">
          <div className="login-feature"><UsersIcon /> Subscriber CRM, packages & PPPoE credentials</div>
          <div className="login-feature"><BarChart3 size={18} /> Invoicing, collections, aging & revenue reports</div>
          <div className="login-feature"><Radio size={18} /> Built-in RADIUS server (RFC 2865/2864) & CoA</div>
          <div className="login-feature"><ShieldCheck size={18} /> Customer portal, CPE inventory & hotspot vouchers</div>
        </div>
        <button className="btn btn-sm" style={{ alignSelf: 'flex-start', background: 'rgba(255,255,255,.12)', borderColor: 'rgba(255,255,255,.2)', color: '#fff' }}
          onClick={() => { window.location.hash = '/portal'; }}>
          Customer Portal →
        </button>
      </div>
      <div style={{ color: '#818cf8', fontSize: 12 }}>Northstar Fiber · Demo Environment</div>
    </div>
    <div className="login-form-wrap">
      <div className="card login-card">
        <div className="row" style={{ marginBottom: 20 }}>
          <div className="brand-mark"><Wifi size={20} /></div>
          <div><h2 style={{ margin: 0 }}>Sign in</h2><div className="cell-sub">Access the operations console</div></div>
        </div>
        {error && <div className="badge badge-danger" style={{ display: 'flex', padding: '9px 12px', marginBottom: 14, borderRadius: 8 }}>{error}</div>}
        <form onSubmit={submit}>
          <div className="form-field">
            <label>Username</label>
            <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
          </div>
          <div className="form-field">
            <label>Password</label>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
          </div>
          <button className="btn btn-primary" style={{ width: '100%', padding: 10 }} disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
        <div className="demo-accounts">
          <div style={{ fontWeight: 700, marginBottom: 6 }}>Demo accounts (click to fill)</div>
          {[['admin', 'admin123', 'Administrator'], ['billing', 'billing123', 'Billing'], ['support', 'support123', 'Support'], ['tech', 'tech123', 'Technician']].map(([u, p, role]) =>
            <div key={u} className="row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
              <button onClick={() => quick(u, p)}>{u} / {p}</button>
              <span className="text-muted">{role}</span>
            </div>)}
        </div>
      </div>
    </div>
  </div>;
}

function UsersIcon() { return <Zap size={18} />; }
