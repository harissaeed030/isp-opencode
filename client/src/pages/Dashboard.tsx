import React, { useEffect, useState } from 'react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { AlertTriangle, ArrowRight, CreditCard, FileText, Radio, Ticket, Users, Wallet, Wifi } from 'lucide-react';
import { api, dateTime, money, num, titleCase } from '../api';
import { Badge } from '../components/ui';

const PIE_COLORS = ['#4f46e5', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];

type Dash = any;

export default function Dashboard({ navigate }: { navigate: (r: string) => void }) {
  const [data, setData] = useState<Dash | null>(null);
  useEffect(() => { api<Dash>('/dashboard').then(setData).catch(() => {}); }, []);
  if (!data) return <div className="card empty">Loading dashboard…</div>;

  const s = data.currency_symbol || '$';
  const k = data.kpis;
  const kpis = [
    { label: 'Active Subscribers', value: num(k.active_subscribers), foot: `${num(k.total_subscribers)} total accounts`, icon: Users, color: '#4f46e5', bg: 'var(--primary-soft)', go: 'subscribers' },
    { label: 'Monthly Recurring', value: money(k.mrr * 100, s), foot: `ARR ${money(k.arr * 100, s)}`, icon: Wallet, color: '#059669', bg: 'var(--success-soft)', go: 'plans' },
    { label: 'Outstanding', value: money(k.outstanding * 100, s), foot: `${money(k.overdue * 100, s)} overdue · ${k.collection_rate}% collected`, icon: FileText, color: '#d97706', bg: 'var(--warning-soft)', go: 'invoices' },
    { label: 'Active Sessions', value: num(k.active_sessions), foot: `${k.traffic_total_gb} GB active traffic`, icon: Wifi, color: '#0284c7', bg: 'var(--info-soft)', go: 'sessions' },
    { label: 'Open Tickets', value: num(k.open_tickets), foot: `${k.urgent_tickets} urgent priority`, icon: Ticket, color: '#dc2626', bg: 'var(--danger-soft)', go: 'tickets' },
    { label: 'Total Collected', value: money(k.collected_total * 100, s), foot: `of ${money(k.billed_total * 100, s)} billed`, icon: CreditCard, color: '#8b5cf6', bg: 'var(--primary-soft)', go: 'payments' },
  ];

  return <div className="stack">
    <div className="grid grid-3" style={{ gap: 14 }}>
      {kpis.map((card) => <div key={card.label} className="card kpi" onClick={() => navigate(card.go)} style={{ cursor: 'pointer' }}>
        <div className="kpi-label">{card.label}</div>
        <div className="kpi-value">{card.value}</div>
        <div className="kpi-foot">{card.foot}</div>
        <div className="kpi-icon" style={{ background: card.bg, color: card.color }}><card.icon size={19} /></div>
      </div>)}
    </div>

    <div className="grid grid-2">
      <div className="card">
        <div className="card-header">
          <div><div className="card-title">Revenue & Collections</div><div className="card-subtitle">Last 6 months</div></div>
          <div className="spacer" />
          <span className="badge badge-success">Billed vs Collected</span>
        </div>
        <div className="card-body" style={{ height: 270 }}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data.revenue} margin={{ top: 8, right: 10, left: -10, bottom: 0 }}>
              <defs>
                <linearGradient id="gBilled" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#6366f1" stopOpacity={.28} /><stop offset="95%" stopColor="#6366f1" stopOpacity={0} /></linearGradient>
                <linearGradient id="gCollected" x1="0" y1="0" x2="0" y2="1"><stop offset="5%" stopColor="#10b981" stopOpacity={.28} /><stop offset="95%" stopColor="#10b981" stopOpacity={0} /></linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <Tooltip formatter={(v: any) => money(Number(v) * 100, s)} contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }} />
              <Area type="monotone" dataKey="billed" name="Billed" stroke="#6366f1" strokeWidth={2.5} fill="url(#gBilled)" />
              <Area type="monotone" dataKey="collected" name="Collected" stroke="#10b981" strokeWidth={2.5} fill="url(#gCollected)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div><div className="card-title">Network Traffic</div><div className="card-subtitle">Last 7 days (GB)</div></div>
          <div className="spacer" />
          <span className="badge badge-info">RADIUS Accounting</span>
        </div>
        <div className="card-body" style={{ height: 270 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data.traffic7d} margin={{ top: 8, right: 10, left: -14, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey="day" tickFormatter={(v) => String(v).slice(5)} tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
              <Tooltip formatter={(v: any) => `${v} GB`} contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }} />
              <Bar dataKey="download_gb" name="Download" fill="#4f46e5" radius={[4, 4, 0, 0]} stackId="a" />
              <Bar dataKey="upload_gb" name="Upload" fill="#06b6d4" radius={[4, 4, 0, 0]} stackId="a" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>

    <div className="grid grid-3">
      <div className="card">
        <div className="card-header"><div className="card-title">Subscribers by Plan</div></div>
        <div className="card-body" style={{ height: 235 }}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={data.planMix.filter((p: any) => p.subscribers > 0)} dataKey="subscribers" nameKey="name"
                cx="50%" cy="50%" innerRadius={52} outerRadius={82} paddingAngle={2} stroke="none">
                {data.planMix.map((_: any, i: number) => <Cell key={i} fill={PIE_COLORS[i % PIE_COLORS.length]} />)}
              </Pie>
              <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }} />
            </PieChart>
          </ResponsiveContainer>
          <div className="row" style={{ justifyContent: 'center', gap: 10, marginTop: -6 }}>
            {data.planMix.filter((p: any) => p.subscribers > 0).map((p: any, i: number) =>
              <span key={p.code} className="cell-sub row" style={{ gap: 5 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: PIE_COLORS[i % PIE_COLORS.length] }} />{p.code}
              </span>)}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header"><div className="card-title">NAS Device Status</div><div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={() => navigate('nas')}>View <ArrowRight size={13} /></button></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Device</th><th>IP</th><th>Status</th></tr></thead>
          <tbody>{data.nasStatus.map((n: any) => <tr key={n.id}>
            <td><div className="cell-strong">{n.short_name}</div><div className="cell-sub">{n.name}</div></td>
            <td className="mono">{n.ip_address}</td>
            <td><Badge value={n.status} /></td>
          </tr>)}</tbody>
        </table></div>
      </div>

      <div className="card">
        <div className="card-header"><div className="card-title">Support Queue</div><div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={() => navigate('tickets')}>View <ArrowRight size={13} /></button></div>
        <div className="card-body">
          <div className="row" style={{ gap: 12, marginBottom: 16 }}>
            <div className="badge badge-info">{data.ticketByStatus.open || 0} Open</div>
            <div className="badge badge-primary">{data.ticketByStatus.in_progress || 0} In Progress</div>
            <div className="badge badge-warning">{data.ticketByStatus.waiting || 0} Waiting</div>
            {(k.urgent_tickets > 0) && <div className="badge badge-danger"><AlertTriangle size={12} /> {k.urgent_tickets} Urgent</div>}
          </div>
          {data.recentTickets.slice(0, 4).map((t: any) => <div key={t.id} style={{ padding: '9px 0', borderTop: '1px solid var(--border)' }}>
            <div className="row" style={{ gap: 8 }}><span className="mono cell-sub">{t.number}</span><Badge value={t.priority} /><span className="spacer" /><Badge value={t.status} /></div>
            <div style={{ fontWeight: 600, marginTop: 4 }}>{t.title}</div>
            <div className="cell-sub">{t.account_no} · {t.full_name}</div>
          </div>)}
        </div>
      </div>
    </div>

    <div className="grid grid-2">
      <div className="card">
        <div className="card-header"><div className="card-title">Recent Invoices</div><div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={() => navigate('invoices')}>All <ArrowRight size={13} /></button></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Invoice</th><th>Customer</th><th className="text-right">Total</th><th>Status</th></tr></thead>
          <tbody>{data.recentInvoices.map((i: any) => <tr key={i.id}>
            <td className="mono cell-strong">{i.number}</td>
            <td>{i.full_name}<div className="cell-sub">{i.account_no}</div></td>
            <td className="text-right tabular cell-strong">{money(i.total_cents, s)}</td>
            <td><Badge value={i.is_overdue ? 'overdue' : i.status} /></td>
          </tr>)}</tbody>
        </table></div>
      </div>
      <div className="card">
        <div className="card-header"><div className="card-title">Recent Payments</div><div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={() => navigate('payments')}>All <ArrowRight size={13} /></button></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Reference</th><th>Customer</th><th className="text-right">Amount</th><th>Method</th></tr></thead>
          <tbody>{data.recentPayments.map((p: any) => <tr key={p.id}>
            <td className="mono cell-strong">{p.reference}</td>
            <td>{p.full_name}<div className="cell-sub">{p.account_no}</div></td>
            <td className="text-right tabular cell-strong" style={{ color: 'var(--success)' }}>{money(p.amount_cents, s)}</td>
            <td><Badge value={titleCase(p.method)} label={titleCase(p.method)} /></td>
          </tr>)}</tbody>
        </table></div>
      </div>
    </div>

    <div className="card"><div className="card-header"><div className="card-title">Operations Modules</div></div>
      <div className="card-body row" style={{ flexWrap: 'wrap', gap: 10 }}>
        {[['quotas', 'Usage Quotas (FUP)'], ['ipam', 'IP Address Management'], ['announcements', 'Bulk Announcements'],
          ['inventory', 'Inventory & CPE'], ['vouchers', 'Hotspot Vouchers'], ['events', 'Network Status']].map(([r, label]) =>
          <button key={r} className="btn btn-sm" onClick={() => navigate(r)}>{label} <ArrowRight size={13} /></button>)}
      </div>
    </div>
  </div>;
}
