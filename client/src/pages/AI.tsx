import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity, AlertTriangle, BarChart3, Bot, Brain, Boxes, DollarSign, Gauge, Play,
  RefreshCw, Shield, ShieldCheck, Sparkles, Ticket, TrendingUp, User, Wrench,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, dateTime, money, num, titleCase } from '../api';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

const AGENT_ICONS: Record<string, any> = {
  network_ops: Activity, billing: DollarSign, support: Ticket, inventory: Boxes,
  security: Shield, finance: BarChart3, reporting: TrendingUp, system_admin: ShieldCheck,
};

type Tab = 'agents' | 'insights' | 'forecasts' | 'history';

export default function AI() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('agents');
  const [agents, setAgents] = useState<any[]>([]);
  const [health, setHealth] = useState<any>(null);
  const [insights, setInsights] = useState<any[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [runTotal, setRunTotal] = useState(0);
  const [selectedAgent, setSelectedAgent] = useState<string>('reporting');
  const [prompt, setPrompt] = useState('');
  const [running, setRunning] = useState(false);
  const [current, setCurrent] = useState<any | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [revenue, setRevenue] = useState<any | null>(null);
  const [bandwidth, setBandwidth] = useState<any | null>(null);
  const [inventory, setInventory] = useState<any | null>(null);
  const [churn, setChurn] = useState<any | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [budget, setBudget] = useState<any>(null);

  const loadBase = useCallback(async () => {
    try {
      const [a, h, ins, hist, b] = await Promise.all([
        api<any>('/ai/agents'),
        api<any>('/ai/health'),
        api<any>('/ai/insights?limit=50'),
        api<any>('/ai/runs?limit=25'),
        api<any>('/ai/budget'),
      ]);
      setAgents(a.data || []);
      setHealth(h);
      setBudget(b);
      setInsights(ins.data || []);
      setRuns(hist.data || []);
      setRunTotal(hist.total || 0);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast]);

  const loadForecasts = useCallback(async () => {
    try {
      const [r, b, i, c] = await Promise.all([
        api<any>('/ai/forecast/revenue?months=6&horizon=3'),
        api<any>('/ai/forecast/bandwidth?days=14&horizon=7'),
        api<any>('/ai/forecast/inventory'),
        api<any>('/ai/churn?limit=20'),
      ]);
      setRevenue(r); setBandwidth(b); setInventory(i); setChurn(c);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast]);

  useEffect(() => { loadBase(); }, [loadBase]);
  useEffect(() => { if (tab === 'forecasts') loadForecasts(); }, [tab, loadForecasts]);

  const runAgent = async (agentId?: string) => {
    const id = agentId || selectedAgent;
    if (!id) return;
    setRunning(true);
    try {
      const res = await api<any>(`/ai/agents/${id}/run`, { method: 'POST', body: { prompt } });
      setCurrent(res.run);
      setSelectedAgent(id);
      toast(`${titleCase(id.replace(/_/g, ' '))} agent finished`);
      loadBase();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally { setRunning(false); }
  };

  const openRun = async (id: number) => {
    try {
      const res = await api<any>(`/ai/runs/${id}`);
      setDetail(res.run);
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const refreshInsights = async () => {
    setRefreshing(true);
    try {
      const res = await api<any>('/ai/insights/refresh', { method: 'POST', body: {} });
      toast(`Generated ${res.generated} insight(s)`);
      loadBase();
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setRefreshing(false); }
  };

  const usage = health?.usage;
  const activeAgent = agents.find((a) => a.id === selectedAgent);

  const revenueChart = [
    ...(revenue?.history || []).map((h: any) => ({
      label: h.month, billed: h.billed_cents / 100, collected: h.collected_cents / 100, kind: 'actual',
    })),
    ...(revenue?.forecast || []).map((f: any) => ({
      label: `${f.month}*`, billed: f.billed_cents / 100, collected: f.collected_cents / 100, kind: 'forecast',
    })),
  ];
  const bandwidthChart = (bandwidth?.history || []).map((h: any) => ({
    label: h.day.slice(5), total: h.total_gb,
  }));

  return <>
    <div className="page-header">
      <div>
        <h1 className="page-title">AI Intelligence & Agents</h1>
        <p className="page-desc">Eight role-aware agents, safe read-only tools, forecasting, budgets and full audit logging.</p>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <span className="badge" style={{ textTransform: 'none' }}>
          <Sparkles size={13} /> Provider: {health?.provider?.preferred || '…'}
          {health?.provider?.configured ? '' : ' (not configured)'}
        </span>
        <button className="btn btn-sm" onClick={loadBase}><RefreshCw size={14} /> Refresh</button>
      </div>
    </div>

    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      <div className="card kpi"><div className="kpi-label">AI Requests Today</div>
        <div className="kpi-value">{num(usage?.requests || 0)}</div>
        <div className="kpi-foot">Budget {num(usage?.budget?.daily_requests || 0)}/day</div></div>
      <div className="card kpi"><div className="kpi-label">Tokens Today</div>
        <div className="kpi-value">{num((usage?.tokens_in || 0) + (usage?.tokens_out || 0))}</div>
        <div className="kpi-foot">Budget {num(usage?.budget?.daily_tokens || 0)}/day</div></div>
      <div className="card kpi"><div className="kpi-label">Active Agents</div>
        <div className="kpi-value">{agents.length}</div>
        <div className="kpi-foot">{health?.tools || 0} safe read-only tools</div></div>
      <div className="card kpi"><div className="kpi-label">Total Runs</div>
        <div className="kpi-value">{num(runTotal)}</div>
        <div className="kpi-foot">Budget remaining: {num(budget?.remaining?.requests ?? usage?.remaining?.requests ?? 0)} requests · {num(budget?.remaining?.tokens ?? usage?.remaining?.tokens ?? 0)} tokens</div></div>
    </div>

    <div className="tabs">
      {([['agents', 'Agents'], ['insights', 'Insights & Analytics'], ['forecasts', 'Forecasts & Risk'], ['history', 'Run History']] as [Tab, string][])
        .map(([k, label]) => <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
    </div>

    {tab === 'agents' && <>
      <div className="grid grid-2" style={{ marginBottom: 18 }}>
        <div className="card">
          <div className="card-header"><div><div className="card-title"><Bot size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Run an Agent</div>
            <div className="card-subtitle">Agents only call tenant-scoped, allow-listed read-only tools.</div></div></div>
          <div className="card-body">
            <Field label="Agent">
              <select value={selectedAgent} onChange={(e) => setSelectedAgent(e.target.value)}>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            {activeAgent && <div className="hint" style={{ marginBottom: 12 }}>{activeAgent.description}<br />
              <span className="mono">Tools: {(activeAgent.tools || []).join(', ')}</span> · Roles: {(activeAgent.allowed_roles || []).join(', ')}</div>}
            <Field label="Request (optional)">
              <textarea rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)}
                placeholder="e.g. Summarize overdue accounts and forecast revenue next month" />
            </Field>
            <button className="btn btn-primary" disabled={running || !selectedAgent} onClick={() => runAgent()}>
              <Play size={14} /> {running ? 'Running…' : 'Run Agent'}
            </button>
          </div>
        </div>
        <div className="card">
          <div className="card-header"><div className="card-title"><Sparkles size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Result</div>
            {current && <div className="row" style={{ gap: 8 }}>
              <Badge value={current.degraded ? 'warning' : 'completed'} label={current.degraded ? 'Fallback used' : 'Completed'} />
              <span className="cell-sub">{current.latency_ms} ms · {current.provider}/{current.model}</span>
            </div>}
          </div>
          <div className="card-body">
            {!current && <Empty text="Run an agent to see its analysis" />}
            {current && <>
              <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                <span className="badge" style={{ textTransform: 'none' }}>{current.agent}</span>
                {(current.tools_used || []).map((t: string) => <span key={t} className="badge" style={{ textTransform: 'none' }}><Wrench size={11} /> {t}</span>)}
                {current.degraded && <span className="badge badge-warning" style={{ textTransform: 'none' }}>provider: {current.error || 'fallback'}</span>}
              </div>
              <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.55, margin: 0 }}>{current.reply}</pre>
              {current.steps?.length > 0 && <details style={{ marginTop: 12 }}>
                <summary className="cell-sub" style={{ cursor: 'pointer' }}>Tool steps ({current.steps.length})</summary>
                {current.steps.map((s: any, i: number) => <div key={i} className="cell-sub" style={{ marginTop: 6, fontFamily: 'monospace', fontSize: 11.5 }}>
                  {s.tool} · {s.ok ? 'ok' : 'error'} · {s.ms} ms · {(s.summary || s.error || '').slice(0, 160)}
                </div>)}
              </details>}
            </>}
          </div>
        </div>
      </div>
      <div className="grid grid-4">
        {agents.map((a) => {
          const Icon = AGENT_ICONS[a.id] || Brain;
          return <div key={a.id} className="card" style={{ padding: 16 }}>
            <div className="row" style={{ gap: 10, marginBottom: 8 }}>
              <div className="kpi-icon" style={{ position: 'static', background: 'var(--primary-soft)', color: 'var(--primary)' }}><Icon size={17} /></div>
              <div><div className="cell-strong">{a.name}</div><div className="cell-sub mono">{a.id}</div></div>
            </div>
            <div className="cell-sub" style={{ minHeight: 52 }}>{a.description}</div>
            <button className="btn btn-sm" style={{ marginTop: 10 }} disabled={running}
              onClick={() => { setSelectedAgent(a.id); runAgent(a.id); }}><Play size={13} /> Quick Run</button>
          </div>;
        })}
      </div>
    </>}

    {tab === 'insights' && <>
      <div className="card">
        <div className="card-header">
          <div><div className="card-title">Generated Insights</div>
            <div className="card-subtitle">Deterministic analytics refreshed on demand — no external AI required.</div></div>
          <button className="btn btn-primary btn-sm" disabled={refreshing} onClick={refreshInsights}>
            <RefreshCw size={14} /> {refreshing ? 'Generating…' : 'Generate Insights'}
          </button>
        </div>
        <div className="card-body">
          {!insights.length && <Empty text="No insights yet — click Generate Insights" />}
          {insights.map((ins) => <div key={ins.id} className="card" style={{ padding: 14, marginBottom: 10 }}>
            <div className="row" style={{ gap: 8, marginBottom: 4 }}>
              <AlertTriangle size={15} style={{ color: ins.severity === 'critical' ? 'var(--danger)' : ins.severity === 'warning' ? 'var(--warning, #f59e0b)' : 'var(--primary)' }} />
              <span className="cell-strong" style={{ flex: 1 }}>{ins.title}</span>
              <Badge value={ins.severity} />
              <span className="cell-sub">{dateTime(ins.created_at)}</span>
            </div>
            <div className="cell-sub" style={{ marginBottom: 6 }}>{ins.body}</div>
            <div className="row" style={{ gap: 6 }}>
              <span className="badge" style={{ textTransform: 'none' }}>{ins.kind}</span>
              <span className="badge" style={{ textTransform: 'none' }}>{ins.subject_type}:{ins.subject_id}</span>
            </div>
          </div>)}
        </div>
      </div>
    </>}

    {tab === 'forecasts' && <>
      <div className="grid grid-2" style={{ marginBottom: 18 }}>
        <div className="card">
          <div className="card-header"><div><div className="card-title">Revenue Forecast <span className="cell-sub">(* projected)</span></div>
            <div className="card-subtitle">Linear regression · trend {revenue?.trend?.billed_direction || '—'} · R² {revenue?.confidence?.billed_r2 ?? '—'}</div></div></div>
          <div className="card-body" style={{ height: 280 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={revenueChart}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v: any) => `$${Number(v).toFixed(2)}`} contentStyle={{ borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--border)' }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="billed" name="Billed" stroke="#6366f1" strokeWidth={2} dot={{ r: 3 }} />
                <Line type="monotone" dataKey="collected" name="Collected" stroke="#10b981" strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="card">
          <div className="card-header"><div><div className="card-title">Bandwidth Forecast (GB/day)</div>
            <div className="card-subtitle">14-day RADIUS accounting · trend {bandwidth?.trend || '—'} · R² {bandwidth?.confidence?.r2 ?? '—'}</div></div></div>
          <div className="card-body" style={{ height: 280 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bandwidthChart}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v: any) => `${Number(v).toFixed(2)} GB`} contentStyle={{ borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--border)' }} />
                <Bar dataKey="total" name="Total GB" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="grid grid-2" style={{ marginBottom: 18 }}>
        <div className="card">
          <div className="card-header"><div className="card-title"><Boxes size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Inventory Stock-Out Forecast</div>
            <button className="btn btn-sm" onClick={loadForecasts}><RefreshCw size={13} /> Reload</button></div>
          <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}><table>
            <thead><tr><th>SKU</th><th>Item</th><th className="text-right">Stock</th><th className="text-right">30d Used</th><th className="text-right">Days Left</th><th>Risk</th><th className="text-right">Reorder</th></tr></thead>
            <tbody>{(inventory?.items || []).map((it: any) => <tr key={it.id}>
              <td className="mono">{it.sku}</td><td>{it.name}</td>
              <td className="text-right tabular">{it.stock_qty}</td>
              <td className="text-right tabular">{it.monthly_usage}</td>
              <td className="text-right tabular">{it.days_to_stockout ?? '—'}</td>
              <td><Badge value={it.risk_level === 'critical' ? 'critical' : it.risk_level === 'warning' ? 'warning' : 'ok'} label={it.risk_level} /></td>
              <td className="text-right tabular">{it.suggested_reorder_qty}</td>
            </tr>)}
            {!(inventory?.items || []).length && <tr><td colSpan={7}><Empty text="No inventory items" /></td></tr>}</tbody>
          </table></div>
        </div>
        <div className="card">
          <div className="card-header"><div><div className="card-title"><User size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Churn Risk</div>
            <div className="card-subtitle">{churn?.high_risk ?? 0} high · {churn?.medium_risk ?? 0} medium of {churn?.total_subscribers ?? 0} subscribers</div></div></div>
          <div className="table-wrap" style={{ maxHeight: 360, overflowY: 'auto' }}><table>
            <thead><tr><th>Subscriber</th><th>Status</th><th className="text-right">Score</th><th>Signals</th></tr></thead>
            <tbody>{(churn?.subscribers || []).map((s: any) => <tr key={s.id}>
              <td><div className="cell-strong">{s.full_name}</div><div className="cell-sub mono">{s.account_no}</div></td>
              <td><Badge value={s.status} /></td>
              <td className="text-right tabular cell-strong">{s.risk_score} <span className="cell-sub">({s.risk_level})</span></td>
              <td className="cell-sub">{(s.reasons || []).join('; ') || '—'}</td>
            </tr>)}
            {!(churn?.subscribers || []).length && <tr><td colSpan={4}><Empty text="No subscribers" /></td></tr>}</tbody>
          </table></div>
        </div>
      </div>
    </>}

    {tab === 'history' && <>
      <div className="card">
        <div className="card-header"><div><div className="card-title">AI Run History</div>
          <div className="card-subtitle">Tenant-scoped audit of every agent invocation, including tool steps.</div></div>
          <button className="btn btn-sm" onClick={loadBase}><RefreshCw size={13} /> Reload</button></div>
        <div className="table-wrap"><table>
          <thead><tr><th>When</th><th>Agent</th><th>Prompt</th><th>Provider</th><th>Tools</th><th className="text-right">Latency</th><th>Status</th><th /></tr></thead>
          <tbody>{runs.map((r) => <tr key={r.id}>
            <td className="cell-sub">{dateTime(r.created_at)}</td>
            <td className="cell-strong">{r.agent}</td>
            <td className="cell-sub" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.prompt || '—'}</td>
            <td>{r.provider}<div className="cell-sub">{r.model}</div></td>
            <td className="cell-sub">{(r.tools_used || []).join(', ') || '—'}</td>
            <td className="text-right tabular">{r.latency_ms} ms</td>
            <td><Badge value={r.degraded ? 'warning' : r.status} label={r.degraded ? 'fallback' : r.status} /></td>
            <td><button className="btn btn-sm" onClick={() => openRun(r.id)}>View</button></td>
          </tr>)}
          {!runs.length && <tr><td colSpan={8}><Empty text="No AI runs yet" /></td></tr>}</tbody>
        </table></div>
      </div>
    </>}

    {detail && <Modal title={`${detail.agent} run #${detail.id}`} onClose={() => setDetail(null)} large footer={
      <button className="btn btn-primary" onClick={() => setDetail(null)}>Close</button>
    }>
      <div className="row" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <Badge value={detail.degraded ? 'warning' : detail.status} label={detail.degraded ? 'fallback' : detail.status} />
        <span className="badge" style={{ textTransform: 'none' }}>{detail.provider}/{detail.model}</span>
        <span className="cell-sub">{dateTime(detail.created_at)} · {detail.latency_ms} ms · {detail.tokens_in + detail.tokens_out} tokens · {money(detail.cost_cents)}</span>
      </div>
      {detail.prompt && <div className="card" style={{ padding: 12, background: 'var(--surface-2)', marginBottom: 12 }}>
        <div className="kpi-label">Prompt</div>{detail.prompt}</div>}
      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.55, margin: '0 0 12px' }}>{detail.reply}</pre>
      {detail.steps?.length > 0 && <>
        <div className="kpi-label" style={{ marginBottom: 6 }}>Tool Steps</div>
        {detail.steps.map((s: any, i: number) => <div key={i} className="card" style={{ padding: 10, marginBottom: 6 }}>
          <div className="row" style={{ gap: 8 }}><span className="cell-strong">{s.tool}</span>
            <Badge value={s.ok ? 'ok' : 'critical'} label={s.ok ? 'ok' : 'error'} />
            <span className="cell-sub">{s.ms} ms</span></div>
          <div className="cell-sub mono" style={{ fontSize: 11.5, marginTop: 4, wordBreak: 'break-word' }}>{s.summary || s.error}</div>
        </div>)}
      </>}
    </Modal>}
  </>;
}
