import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Clock, Play, ShieldCheck, TrendingUp, User } from 'lucide-react';
import { api } from '../api';
import { Badge, Empty, Field, useToast } from '../components/ui';

export default function SLA() {
  const toast = useToast();
  const [report, setReport] = useState<any>(null);
  const [credits, setCredits] = useState<any>(null);
  const [policies, setPolicies] = useState<any[]>([]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(false);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const [r, c, p] = await Promise.all([
        api<any>(`/sla/report?from=${from || ''}&to=${to || ''}`),
        api<any>(`/sla/credits?from=${from || ''}&to=${to || ''}`),
        api<any>('/sla/policies'),
      ]);
      setReport(r); setCredits(c); setPolicies(p.data || []);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setLoading(false); }
  }, [from, to, toast]);
  useEffect(() => { loadReport(); }, [loadReport]);

  const applyCredits = async () => {
    try {
      const r = await api<any>('/sla/credits/apply', { method: 'POST' });
      toast(`SLA credits applied: ${r.applied_count} subscribers`);
      loadReport();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const uptimeColor = (p: number) => p >= 99.9 ? 'var(--success)' : p >= 99 ? 'var(--warning)' : 'var(--danger)';

  return <>
    <div className="page-header">
      <div><h1 className="page-title">SLA Management</h1>
        <p className="page-desc">Service Level Agreements — uptime guarantees, breach detection, penalty calculation and service credits.</p></div>
      <div className="spacer" />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <Field label="From"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <button className="btn" onClick={loadReport}>Refresh</button>
        <button className="btn btn-primary" onClick={applyCredits} disabled={loading}>
          <ShieldCheck size={14} /> Apply Credits
        </button>
      </div>
    </div>

    {report && (
      <>
        <div className="grid grid-4" style={{ marginBottom: 18 }}>
          <div className="card kpi"><div className="kpi-label">Uptime</div>
            <div className="kpi-value" style={{ color: uptimeColor(report.uptime_pct) }}>{report.uptime_pct.toFixed(2)}%</div></div>
          <div className="card kpi"><div className="kpi-label">Downtime (min)</div><div className="kpi-value">{report.down_minutes}</div></div>
          <div className="card kpi"><div className="kpi-label">Incidents</div><div className="kpi-value">{report.incident_count}</div></div>
          <div className="card kpi"><div className="kpi-label">Credits Available</div><div className="kpi-value">{credits?.credits?.length || 0}</div></div>
        </div>

        <div className="grid grid-2" style={{ marginBottom: 18 }}>
          <div className="card">
            <div className="card-header"><div className="card-title"><Clock size={15} style={{ verticalAlign: -3, marginRight: 6 }} />SLA Policies</div></div>
            <div className="table-wrap">
              {policies.length === 0 ? <Empty text="No SLA policies defined." /> : (
                <table>
                  <thead><tr><th>Plan</th><th>Uptime Guarantee</th><th>Penalty %</th><th>Credit (cents)</th></tr></thead>
                  <tbody>
                    {policies.map((p: any) => (
                      <tr key={p.id}>
                        <td>{p.plan_name || 'All Plans'}</td>
                        <td className="mono">{p.uptime_guarantee}%</td>
                        <td className="mono">{p.penalty_pct}%</td>
                        <td className="mono">{p.credit_cents}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
          <div className="card">
            <div className="card-header"><div className="card-title"><AlertTriangle size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Credit Calculations</div></div>
            <div className="table-wrap">
              {!credits || credits.credits.length === 0 ? <Empty text="No SLA breaches detected." /> : (
                <table>
                  <thead><tr><th>Plan</th><th>Guarantee</th><th>Actual</th><th>Breach %</th><th>Credit (cents)</th></tr></thead>
                  <tbody>
                    {credits.credits.map((c: any) => (
                      <tr key={c.policy_id}>
                        <td>{c.plan_name}</td>
                        <td className="mono">{c.uptime_guarantee}%</td>
                        <td className="mono">{c.actual_uptime.toFixed(2)}%</td>
                        <td className="mono" style={{ color: 'var(--danger)' }}>{c.breach_pct.toFixed(2)}%</td>
                        <td className="mono">{c.credit_cents}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>

        {report.incidents.length > 0 && (
          <div className="card">
            <div className="card-header"><div className="card-title"><TrendingUp size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Recent Incidents</div></div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Target</th><th>Started</th><th>Resolved</th><th>Severity</th></tr></thead>
                <tbody>
                  {report.incidents.map((i: any) => (
                    <tr key={i.id}>
                      <td>{i.target_name || 'Unknown'}</td>
                      <td className="mono">{i.started_at}</td>
                      <td className="mono">{i.resolved_at || '—'}</td>
                      <td><Badge value={i.severity} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </>
    )}
  </>;
}
