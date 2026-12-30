import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Gauge, Play, RefreshCw, Search, ShieldAlert, Table, TrendingUp, User } from 'lucide-react';
import { api } from '../api';
import { Badge, Empty, Field, useToast } from '../components/ui';

type Anomaly = {
  subscriber_id: number; account_no: string; full_name: string; plan_name: string;
  used_gb: number; cap_gb: number; pct_cap: number; z_score: number;
  severity: 'normal' | 'warning' | 'critical'; reason: string;
  mean_gb: number; std_dev_gb: number;
};
type AnomalyResult = { period: string; scanned: number; mean_gb: number; std_dev_gb: number;
  z_threshold: number; anomalies: Anomaly[]; anomaly_count: number };

export default function Anomaly() {
  const toast = useToast();
  const [period, setPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [result, setResult] = useState<AnomalyResult | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<any>(`/anomaly/scores?period=${period}`);
      setResult(r);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setLoading(false); }
  }, [period, toast]);
  useEffect(() => { load(); }, [load]);

  const runDetection = async () => {
    setLoading(true);
    try {
      const r = await api<any>('/anomaly/scores', { method: 'POST', body: { period } });
      setResult(r);
      toast(`Anomaly detection complete: ${r.anomaly_count} anomalies found`);
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setLoading(false); }
  };

  const sevBadge = (s: string) => {
    const conf: Record<string, { color: string; label: string }> = {
      normal: { color: 'var(--muted)', label: 'Normal' },
      warning: { color: 'var(--warning)', label: 'Warning' },
      critical: { color: 'var(--danger)', label: 'Critical' },
    };
    const c = conf[s] || conf.normal;
    return <Badge value={c.label} />;
  };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">AI Anomaly Detection</h1>
        <p className="page-desc">Statistical anomaly detection on subscriber bandwidth usage. Flags usage patterns deviating from the norm.</p></div>
      <div className="spacer" />
      <button className="btn btn-primary" disabled={loading} onClick={runDetection}>
        <RefreshCw size={14} /> {loading ? 'Detecting…' : 'Run Detection'}
      </button>
    </div>

    {result && (
      <>
        <div className="grid grid-4" style={{ marginBottom: 18 }}>
          <div className="card kpi"><div className="kpi-label">Subscribers Scanned</div><div className="kpi-value">{result.scanned}</div></div>
          <div className="card kpi"><div className="kpi-label">Anomalies Found</div><div className="kpi-value" style={{ color: 'var(--danger)' }}>{result.anomaly_count}</div></div>
          <div className="card kpi"><div className="kpi-label">Mean Usage</div><div className="kpi-value">{result.mean_gb.toFixed(2)} GB</div></div>
          <div className="card kpi"><div className="kpi-label">Std Dev</div><div className="kpi-value">{result.std_dev_gb.toFixed(2)} GB</div></div>
        </div>

        <div className="card">
          <div className="card-header"><div className="card-title"><ShieldAlert size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Anomalous Subscribers</div></div>
          <div className="table-wrap">
            {!result || result.anomalies.length === 0 ? (
              <Empty text={`No anomalies detected for ${period}.`} />
            ) : (
              <table>
                <thead><tr>
                  <th>Account</th><th>Subscriber</th><th>Plan</th><th>Used (GB)</th><th>Cap (GB)</th><th>Z-Score</th><th>Severity</th><th>Reason</th>
                </tr></thead>
                <tbody>
                  {result.anomalies.map((a) => (
                    <tr key={a.subscriber_id}>
                      <td><span className="mono">{a.account_no}</span></td>
                      <td>{a.full_name}</td>
                      <td>{a.plan_name || '—'}</td>
                      <td className="mono">{a.used_gb.toFixed(2)}</td>
                      <td className="mono">{a.cap_gb > 0 ? a.cap_gb : 'Unlimited'}</td>
                      <td className="mono">{a.z_score.toFixed(2)}σ</td>
                      <td>{sevBadge(a.severity)}</td>
                      <td>{a.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </>
    )}
  </>;
}
