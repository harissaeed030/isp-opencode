import React, { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Download } from 'lucide-react';
import { api, download, money, num } from '../api';
import { Badge } from '../components/ui';

export default function Reports() {
  const [rev, setRev] = useState<any>(null);
  const [subs, setSubs] = useState<any>(null);
  const [bw, setBw] = useState<any>(null);

  useEffect(() => {
    Promise.all([api('/reports/revenue'), api('/reports/subscribers'), api('/reports/bandwidth?days=14')])
      .then(([r, s, b]) => { setRev(r); setSubs(s); setBw(b); });
  }, []);

  if (!rev || !subs || !bw) return <div className="card empty">Loading reports…</div>;

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Reports & Analytics</h1><p className="page-desc">Financial performance, subscriber base and network utilization.</p></div>
      <div className="spacer" />
      {[['revenue', 'Revenue CSV'], ['subscribers', 'Subscribers CSV'], ['collections', 'Collections CSV']].map(([k, label]) =>
        <button key={k} className="btn btn-sm" onClick={() => download(`/reports/export/${k}`, `${k}-report.csv`)}><Download size={14} /> {label}</button>)}
    </div>

    <div className="grid grid-3" style={{ marginBottom: 18 }}>
      <div className="card kpi"><div className="kpi-label">Total Billed (12 mo)</div><div className="kpi-value">{money(rev.total_billed * 100)}</div></div>
      <div className="card kpi"><div className="kpi-label">Total Collected (12 mo)</div><div className="kpi-value" style={{ color: 'var(--success)' }}>{money(rev.total_collected * 100)}</div></div>
      <div className="card kpi"><div className="kpi-label">Collection Rate</div><div className="kpi-value">{rev.total_billed ? Math.round(rev.total_collected / rev.total_billed * 1000) / 10 : 100}%</div></div>
    </div>

    <div className="grid grid-2">
      <div className="card">
        <div className="card-header"><div className="card-title">Revenue Trend</div><div className="card-subtitle">Billed vs collected by month</div></div>
        <div className="card-body" style={{ height: 290 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rev.series} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <Tooltip formatter={(v: any) => money(Number(v) * 100)} contentStyle={{ borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--border)' }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="billed" name="Billed" fill="#6366f1" radius={[4, 4, 0, 0]} />
              <Bar dataKey="collected" name="Collected" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="card">
        <div className="card-header"><div className="card-title">Subscriber Growth</div><div className="card-subtitle">New activations per month</div></div>
        <div className="card-body" style={{ height: 290 }}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={subs.growth} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={{ borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--border)' }} />
              <Line type="monotone" dataKey="new_subscribers" name="New Subscribers" stroke="#06b6d4" strokeWidth={2.5} dot={{ r: 4 }} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>

    <div className="grid grid-2">
      <div className="card">
        <div className="card-header"><div className="card-title">Bandwidth Utilization</div><div className="card-subtitle">Last 14 days (GB)</div></div>
        <div className="card-body" style={{ height: 280 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={bw.series} margin={{ top: 8, right: 8, left: -14, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="day" tickFormatter={(v) => String(v).slice(5)} tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <Tooltip formatter={(v: any) => `${v} GB`} contentStyle={{ borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--border)' }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="download_gb" name="Download" stackId="a" fill="#4f46e5" />
              <Bar dataKey="upload_gb" name="Upload" stackId="a" fill="#06b6d4" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="card">
        <div className="card-header"><div className="card-title">Plan Distribution & MRR</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Plan</th><th className="text-right">Active</th><th className="text-right">MRR</th></tr></thead>
          <tbody>{subs.byPlan.map((p: any) => <tr key={p.id}>
            <td><div className="cell-strong">{p.name}</div><div className="cell-sub mono">{p.code} · {p.price_cents / 100}/mo</div></td>
            <td className="text-right tabular">{num(p.active)}</td>
            <td className="text-right tabular cell-strong">{money(p.mrr * 100)}</td>
          </tr>)}</tbody>
        </table></div>
      </div>
    </div>

    <div className="grid grid-2">
      <div className="card">
        <div className="card-header"><div className="card-title">Top Bandwidth Consumers</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Subscriber</th><th>Plan</th><th className="text-right">Sessions</th><th className="text-right">Total Traffic</th></tr></thead>
          <tbody>{bw.top_subscribers.map((t: any) => <tr key={t.account_no}>
            <td><div className="cell-strong">{t.full_name}</div><div className="cell-sub mono">{t.account_no}</div></td>
            <td className="cell-sub">{t.plan_name || '—'}</td>
            <td className="text-right tabular">{t.sessions}</td>
            <td className="text-right tabular cell-strong">{t.total_gb} GB</td>
          </tr>)}</tbody>
        </table></div>
      </div>
      <div className="card">
        <div className="card-header"><div className="card-title">Subscriber Status & Geography</div></div>
        <div className="card-body">
          <div className="row" style={{ marginBottom: 16 }}>
            {subs.byStatus.map((s: any) => <span key={s.status} className="badge badge-neutral">{s.status}: {s.c}</span>)}
          </div>
          <div className="kpi-label" style={{ marginBottom: 8 }}>By City</div>
          {subs.byCity.map((c: any) => <div key={c.city} className="row" style={{ padding: '7px 0', borderBottom: '1px solid var(--border)' }}>
            <span className="cell-strong">{c.city}</span><span className="spacer" /><span className="tabular">{c.c} subscribers</span>
          </div>)}
        </div>
      </div>
    </div>
  </>;
}
