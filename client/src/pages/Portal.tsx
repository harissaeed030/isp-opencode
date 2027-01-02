import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity, ArrowLeft, Bell, BookOpen, CreditCard, FileText, Globe, LogOut,
  Plus, Printer, Send, ShieldCheck, Ticket, Wifi,
} from 'lucide-react';
import { dateTime, duration, gb, getPortalToken, money, num, portalApi, setPortalToken, shortDate, titleCase } from '../api';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

type Subscriber = any;
type Me = { subscriber: Subscriber; stats: any; org: any; features: any };

export default function Portal({ onExit }: { onExit: () => void }) {
  const toast = useToast();
  const [token, setToken] = useState<string | null>(getPortalToken());
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [tab, setTab] = useState('overview');
  const [invoices, setInvoices] = useState<any[]>([]);
  const [payments, setPayments] = useState<any[]>([]);
  const [sessions, setSessions] = useState<any[]>([]);
  const [tickets, setTickets] = useState<any[]>([]);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [notices, setNotices] = useState<any[]>([]);
  const [quotaInfo, setQuotaInfo] = useState<any>(null);
  const [payInv, setPayInv] = useState<any | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('card');
  const [newTicket, setNewTicket] = useState(false);
  const [ticketForm, setTicketForm] = useState({ title: '', description: '', category: 'network' });
  const [openTicket, setOpenTicket] = useState<any | null>(null);
  const [comment, setComment] = useState('');
  const [viewInv, setViewInv] = useState<any | null>(null);
  const [kbArticles, setKbArticles] = useState<any[]>([]);
  const [kbSearch, setKbSearch] = useState('');
  const [kbView, setKbView] = useState<any | null>(null);

  const loadAll = useCallback(async () => {
    if (!getPortalToken()) return;
    try {
      const [m, inv, pay, sess, tkt, notes, status, quota] = await Promise.all([
        portalApi<Me>('/me'),
        portalApi<any>('/invoices?limit=100'),
        portalApi<any>('/payments?limit=100'),
        portalApi<any>('/sessions?limit=50'),
        portalApi<any>('/tickets'),
        portalApi<any>('/notifications'),
        portalApi<any>('/status'),
        portalApi<any>('/quota'),
      ]);
      setMe(m); setInvoices(inv.data); setPayments(pay.data); setSessions(sess.data);
      setTickets(tkt.data); setNotifications(notes.data); setNotices(status.data); setQuotaInfo(quota);
    } catch (e: any) {
      if (e.status === 401) { setToken(null); setMe(null); toast('Session expired', 'error'); }
    }
  }, [toast]);

  useEffect(() => { loadAll(); }, [loadAll]);

  const loadKb = useCallback(async (q = '') => {
    try {
      const r = await portalApi<any>(`/kb${q ? `?q=${encodeURIComponent(q)}` : ''}`);
      setKbArticles(r.data || []);
    } catch { /* knowledge base is optional */ }
  }, []);

  useEffect(() => { if (tab === 'help') loadKb(kbSearch.trim()); }, [tab, kbSearch, loadKb]);

  const openKb = async (id: number) => {
    try {
      const r = await portalApi<any>(`/kb/${id}`);
      setKbView(r.article);
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const kbFeedback = async (helpful: boolean) => {
    if (!kbView) return;
    try {
      const r = await portalApi<any>(`/kb/${kbView.id}/feedback`, { method: 'POST', body: { helpful } });
      setKbView({ ...kbView, helpful_count: r.helpful_count, not_helpful_count: r.not_helpful_count });
      toast('Thanks for your feedback');
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await portalApi<{ token: string }>('/login', { method: 'POST', body: { account_no: account, password } });
      setPortalToken(r.token);
      await loadAll();
    } catch (err: any) { toast(err.message || 'Login failed', 'error'); }
    finally { setBusy(false); }
  };

  const logout = () => { setPortalToken(null); setMe(null); setAccount(''); setPassword(''); };

  const submitPayment = async () => {
    if (!payInv) return;
    try {
      await portalApi('/payments', { method: 'POST', body: { invoice_id: payInv.id, amount: Number(payAmount), method: payMethod } });
      toast('Payment claim submitted — it will be credited after verification.');
      setPayInv(null); loadAll();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const createTicket = async () => {
    try {
      await portalApi('/tickets', { method: 'POST', body: ticketForm });
      toast('Support ticket submitted'); setNewTicket(false);
      setTicketForm({ title: '', description: '', category: 'network' }); loadAll();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const openTicketDetail = async (id: number) => {
    const r = await portalApi<{ ticket: any }>(`/tickets/${id}`);
    setOpenTicket(r.ticket);
  };

  const postComment = async () => {
    if (!openTicket || !comment.trim()) return;
    try {
      await portalApi(`/tickets/${openTicket.id}/comments`, { method: 'POST', body: { body: comment } });
      setComment(''); toast('Reply posted'); openTicketDetail(openTicket.id); loadAll();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const showInvoice = async (id: number) => {
    const r = await portalApi<{ invoice: any }>(`/invoices/${id}`);
    setViewInv(r.invoice);
  };

  if (!token || !me) {
    return <div className="login-page">
      <div className="login-hero">
        <div>
          <div className="row" style={{ gap: 12 }}>
            <div className="brand-mark" style={{ width: 44, height: 44 }}><Wifi size={24} /></div>
            <div><div style={{ fontSize: 20, fontWeight: 750 }}>Customer Portal</div><div style={{ fontSize: 12, color: '#a5b4fc' }}>Self-service account center</div></div>
          </div>
          <h1 style={{ marginTop: 72 }}>Your connection,<br />in your hands.</h1>
          <p>View your plan, check invoices, make payments, monitor usage and contact support — any time, from any device.</p>
          <div className="login-features">
            <div className="login-feature"><CreditCard size={18} /> Pay invoices & download receipts</div>
            <div className="login-feature"><Activity size={18} /> Track data usage and sessions</div>
            <div className="login-feature"><Ticket size={18} /> Raise and follow support tickets</div>
            <div className="login-feature"><Bell size={18} /> Network notices & account alerts</div>
          </div>
        </div>
        <button className="btn" style={{ alignSelf: 'flex-start', background: 'rgba(255,255,255,.12)', borderColor: 'rgba(255,255,255,.2)', color: '#fff' }} onClick={onExit}>
          <ArrowLeft size={15} /> Staff sign in
        </button>
      </div>
      <div className="login-form-wrap">
        <div className="card login-card">
          <div className="row" style={{ marginBottom: 18 }}><div className="brand-mark"><Wifi size={20} /></div>
            <div><h2 style={{ margin: 0 }}>Account sign in</h2><div className="cell-sub">Use your account number & PPPoE password</div></div></div>
          <form onSubmit={login}>
            <div className="form-field"><label>Account Number or PPPoE Username</label>
              <input required value={account} onChange={(e) => setAccount(e.target.value)} placeholder="NS-1001" autoFocus /></div>
            <div className="form-field"><label>Password</label>
              <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            <button className="btn btn-primary" style={{ width: '100%', padding: 10 }} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
          </form>
          <div className="demo-accounts">
            <div style={{ fontWeight: 700, marginBottom: 6 }}>Demo customer access</div>
            <div className="hint">Enter an account number (e.g. <span className="mono">NS-1001</span> / <span className="mono">fiber1000</span>) and that subscriber's PPPoE password. You can copy any subscriber's credentials from the staff console.</div>
          </div>
        </div>
      </div>
    </div>;
  }

  const s = me.subscriber;
  const sym = me.org.currency_symbol || '$';
  const tabItems = [['overview', 'Overview'], ['invoices', 'Invoices'], ['payments', 'Payments'],
    ['usage', 'Usage'], ['support', 'Support'], ['help', 'Help & Guides'], ['notices', 'Notices & Alerts']];

  return <>
    <div className="topbar" style={{ position: 'sticky' }}>
      <div className="brand-mark" style={{ width: 32, height: 32 }}><Wifi size={17} /></div>
      <div><div className="topbar-title">{me.org.name || 'ISP Suite'} · Customer Portal</div><div className="topbar-sub">{me.org.tagline || 'Self-service'}</div></div>
      <div className="topbar-actions">
        <button className="btn btn-sm" onClick={onExit}><ShieldCheck size={14} /> Staff Console</button>
        <button className="btn btn-sm" onClick={logout}><LogOut size={14} /> Sign out</button>
      </div>
    </div>
    <div className="content">
      <div className="card" style={{ marginBottom: 18 }}>
        <div className="card-body" style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
          <div className="avatar" style={{ width: 48, height: 48, fontSize: 17 }}>{s.full_name.split(' ').map((x: string) => x[0]).slice(0, 2).join('')}</div>
          <div style={{ flex: 1 }}>
            <div className="row" style={{ gap: 10 }}><h1 className="page-title" style={{ fontSize: 20 }}>{s.full_name}</h1><Badge value={s.status} /></div>
            <div className="cell-sub mono">{s.account_no} · {s.plan_name || 'No plan'} · {s.download_mbps || 0}/{s.upload_mbps || 0} Mbps</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="kpi-label">Current Balance</div>
            <div className="kpi-value" style={{ margin: 0, color: s.balance_cents > 0 ? 'var(--danger)' : 'var(--success)' }}>{money(s.balance_cents, sym)}</div>
          </div>
        </div>
      </div>

      <div className="tabs">{tabItems.map(([k, label]) =>
        <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>)}</div>

      {tab === 'overview' && <>
        <div className="grid grid-4" style={{ marginBottom: 18 }}>
          <MiniKpi label="Service Plan" value={s.plan_name || '—'} sub={`${s.download_mbps || 0} / ${s.upload_mbps || 0} Mbps`} icon={<Wifi size={18} />} />
          <MiniKpi label="Unpaid Invoices" value={num(me.stats.unpaid_invoices)} sub="Action may be needed" icon={<FileText size={18} />} />
          <MiniKpi label="Active Sessions" value={num(me.stats.active_sessions)} sub="Connected now" icon={<Activity size={18} />} />
          <MiniKpi label="Open Tickets" value={num(me.stats.open_tickets)} sub="Support requests" icon={<Ticket size={18} />} />
        </div>
        {me.features.payments && s.balance_cents > 0 && <div className="card" style={{ marginBottom: 18, background: 'var(--primary-soft)', borderColor: 'var(--primary)' }}>
          <div className="card-body row">
            <div style={{ flex: 1 }}><div className="cell-strong">You have an outstanding balance of {money(s.balance_cents, sym)}</div>
              <div className="cell-sub">Settle your invoice to keep your service active and avoid suspension.</div></div>
            <button className="btn btn-primary" onClick={() => { setPayInv(invoices.find((i) => i.status !== 'paid' && i.status !== 'void') || null); setPayAmount(((s.balance_cents || 0) / 100).toFixed(2)); }}>
              <CreditCard size={15} /> Pay Now
            </button>
          </div>
        </div>}
        <div className="grid grid-2">
          <div className="card"><div className="card-header"><div className="card-title">Recent Invoices</div>
            <div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={() => setTab('invoices')}>All →</button></div>
            <div className="table-wrap"><table><thead><tr><th>Invoice</th><th>Due</th><th className="text-right">Total</th><th>Status</th></tr></thead>
              <tbody>{invoices.slice(0, 5).map((i) => <tr key={i.id}>
                <td className="mono cell-strong" style={{ cursor: 'pointer' }} onClick={() => showInvoice(i.id)}>{i.number}</td>
                <td className="cell-sub">{shortDate(i.due_date)}</td>
                <td className="text-right tabular">{money(i.total_cents, sym)}</td>
                <td><Badge value={i.is_overdue ? 'overdue' : i.status} /></td>
              </tr>)}{!invoices.length && <tr><td colSpan={4}><Empty text="No invoices yet" /></td></tr>}</tbody>
            </table></div>
          </div>
          <div className="card"><div className="card-header"><div className="card-title">Network Notices</div>
            <div className="spacer" /><button className="btn btn-sm btn-ghost" onClick={() => setTab('notices')}>All →</button></div>
            <div className="card-body">
              {notices.slice(0, 4).map((n) => <div key={n.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
                <div className="row" style={{ gap: 8 }}><Badge value={n.status} /><Badge value={n.severity} label={n.severity} />
                  <span className="cell-sub" style={{ marginLeft: 'auto' }}>{shortDate(n.starts_at)}</span></div>
                <div className="cell-strong" style={{ marginTop: 6 }}>{n.title}</div>
                <div className="cell-sub">{n.description}</div>
              </div>)}
              {!notices.length && <Empty text="No scheduled maintenance or incidents" />}
            </div>
          </div>
        </div>
      </>}

      {tab === 'invoices' && <div className="card"><div className="card-header">
        <div className="card-title">My Invoices</div><div className="spacer" /><span className="cell-sub">{invoices.length} statements</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Invoice</th><th>Period</th><th>Issued</th><th>Due</th><th className="text-right">Total</th><th className="text-right">Paid</th><th>Status</th><th className="text-right">Action</th></tr></thead>
          <tbody>{invoices.map((i) => <tr key={i.id}>
            <td className="mono cell-strong" style={{ cursor: 'pointer' }} onClick={() => showInvoice(i.id)}>{i.number}</td>
            <td className="cell-sub">{shortDate(i.period_start)} – {shortDate(i.period_end)}</td>
            <td className="cell-sub">{shortDate(i.issue_date)}</td><td className="cell-sub">{shortDate(i.due_date)}</td>
            <td className="text-right tabular">{money(i.total_cents, sym)}</td>
            <td className="text-right tabular">{money(i.paid_cents, sym)}</td>
            <td><Badge value={i.is_overdue ? 'overdue' : i.status} /></td>
            <td className="text-right">
              <button className="btn btn-sm btn-ghost" onClick={() => showInvoice(i.id)}>View</button>
              {me.features.payments && i.total_cents > i.paid_cents && i.status !== 'void' &&
                <button className="btn btn-sm btn-primary" style={{ marginLeft: 6 }} onClick={() => { setPayInv(i); setPayAmount(((i.total_cents - i.paid_cents) / 100).toFixed(2)); }}>Pay</button>}
            </td>
          </tr>)}
          {!invoices.length && <tr><td colSpan={8}><Empty text="No invoices yet" /></td></tr>}</tbody>
        </table></div>
      </div>}

      {tab === 'payments' && <div className="card"><div className="card-header">
        <div className="card-title">Payment History</div><div className="spacer" />
        <span className="cell-sub">{payments.length} payments</span>
      </div>
        <div className="table-wrap"><table>
          <thead><tr><th>Reference</th><th>Date</th><th>Invoice</th><th>Method</th><th className="text-right">Amount</th></tr></thead>
          <tbody>{payments.map((p) => <tr key={p.id}>
            <td className="mono cell-strong">{p.reference}</td><td className="cell-sub">{shortDate(p.received_at)}</td>
            <td className="mono cell-sub">{p.invoice_number || 'Account credit'}</td>
            <td><Badge value={titleCase(p.method)} label={titleCase(p.method)} /></td>
            <td className="text-right tabular cell-strong" style={{ color: 'var(--success)' }}>{money(p.amount_cents, sym)}</td>
          </tr>)}
          {!payments.length && <tr><td colSpan={5}><Empty text="No payments recorded" /></td></tr>}</tbody>
        </table></div>
      </div>}

      {tab === 'usage' && <div className="stack">
        <div className="card"><div className="card-header"><div className="card-title">Monthly Data Allowance · {quotaInfo?.period || ''}</div>
          <div className="spacer" />{quotaInfo?.quota && <Badge value={quotaInfo.quota.state === 'ok' ? 'active' : quotaInfo.quota.state === 'warning' ? 'pending' : 'overdue'}
            label={quotaInfo.quota.throttled ? 'Speed Limited' : quotaInfo.quota.state === 'warning' ? 'Approaching Cap' : quotaInfo.quota.state === 'exceeded' ? 'Cap Reached' : 'Normal'} />}</div>
          <div className="card-body">
            {quotaInfo?.quota ? <>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <div><span className="kpi-value" style={{ fontSize: 24 }}>{quotaInfo.quota.used_gb} GB</span>
                  <span className="cell-sub"> of {quotaInfo.quota.cap_gb > 0 ? `${quotaInfo.quota.cap_gb} GB` : 'Unlimited'} used</span></div>
                <span className="cell-sub">↓ {quotaInfo.quota.down_gb} GB · ↑ {quotaInfo.quota.up_gb} GB</span>
              </div>
              {quotaInfo.quota.cap_gb > 0 && <div style={{ height: 9, borderRadius: 99, background: 'var(--border)', overflow: 'hidden' }}>
                <div style={{ width: `${Math.min(100, quotaInfo.quota.pct)}%`, height: '100%', borderRadius: 99,
                  background: quotaInfo.quota.state === 'exceeded' ? 'var(--danger)' : quotaInfo.quota.state === 'warning' ? 'var(--warning)' : 'var(--primary)' }} />
              </div>}
              {quotaInfo.quota.throttled && <p className="hint" style={{ marginTop: 10 }}>
                Your fair usage cap has been reached, so speeds are temporarily reduced to {quotaInfo.throttle_mbps} Mbps until the next billing cycle.
              </p>}
            </> : <Empty text="Usage quota data is not available yet" />}
          </div>
        </div>
        <div className="card"><div className="card-header"><div className="card-title">Connection & Usage History</div><div className="spacer" />
          <span className="badge badge-info">{sessions.filter((x) => x.status === 'active').length} active</span></div>
          <div className="table-wrap"><table>
          <thead><tr><th>Session</th><th>NAS</th><th>Started</th><th>Duration</th><th className="text-right">Download</th><th className="text-right">Upload</th><th>Status</th></tr></thead>
          <tbody>{sessions.map((r) => <tr key={r.id}>
            <td className="mono cell-sub">{r.session_id}</td><td>{r.nas_short_name || '—'}</td>
            <td className="cell-sub">{dateTime(r.start_time)}</td><td>{duration(r.duration_sec)}</td>
            <td className="text-right tabular">{gb(r.output_octets)}</td><td className="text-right tabular">{gb(r.input_octets)}</td>
            <td><Badge value={r.status} /></td>
          </tr>)}
          {!sessions.length && <tr><td colSpan={7}><Empty text="No sessions recorded yet" /></td></tr>}</tbody>
          </table></div>
        </div>
      </div>}

      {tab === 'support' && <>
        <div className="page-header"><div><h1 className="page-title" style={{ fontSize: 18 }}>My Support Tickets</h1>
          <p className="page-desc">Report faults and track our engineering responses.</p></div><div className="spacer" />
          <button className="btn btn-primary" onClick={() => setNewTicket(true)}><Plus size={15} /> New Ticket</button></div>
        <div className="card"><div className="table-wrap"><table>
          <thead><tr><th>Ticket</th><th>Subject</th><th>Category</th><th>Status</th><th>Created</th><th></th></tr></thead>
          <tbody>{tickets.map((t) => <tr key={t.id}>
            <td className="mono cell-strong">{t.number}</td><td>{t.title}</td>
            <td><Badge value={titleCase(t.category)} label={titleCase(t.category)} /></td>
            <td><Badge value={t.status} /></td><td className="cell-sub">{shortDate(t.created_at)}</td>
            <td className="text-right"><button className="btn btn-sm" onClick={() => openTicketDetail(t.id)}>Open</button></td>
          </tr>)}
          {!tickets.length && <tr><td colSpan={6}><Empty text="You have no support tickets" /></td></tr>}</tbody>
        </table></div></div>
      </>}

      {tab === 'help' && <>
        <div className="page-header"><div><h1 className="page-title" style={{ fontSize: 18 }}>Help Center</h1>
          <p className="page-desc">Self-service guides for common questions and troubleshooting.</p></div></div>
        <div className="card" style={{ marginBottom: 16 }}><div className="card-body" style={{ position: 'relative' }}>
          <BookOpen size={15} style={{ position: 'absolute', left: 11, top: 22, color: 'var(--text-muted)' }} />
          <input style={{ paddingLeft: 34 }} placeholder="Search help articles…" value={kbSearch} onChange={(e) => setKbSearch(e.target.value)} />
        </div></div>
        <div className="grid grid-2">
          {kbArticles.map((a) => <div key={a.id} className="card" style={{ padding: 16, cursor: 'pointer' }} onClick={() => openKb(a.id)}>
            <div className="row" style={{ gap: 8, marginBottom: 6 }}>
              <span className="cell-strong" style={{ flex: 1 }}>{a.title}</span>
              {a.category_name && <span className="badge" style={{ textTransform: 'none' }}>{a.category_name}</span>}
            </div>
            <div className="cell-sub">{a.summary || 'Read article →'}</div>
          </div>)}
        </div>
        {!kbArticles.length && <div className="card"><Empty text={kbSearch ? 'No articles match your search' : 'No help articles published yet'} /></div>}
      </>}

      {tab === 'notices' && <div className="stack">
        <div className="card"><div className="card-header"><div className="card-title">Network Status & Maintenance</div>
          <div className="spacer" /><button className="btn btn-sm" onClick={async () => {
            const r = await (await fetch('/api/public/status')).json();
            toast(`Network status: ${r.overall}`);
          }}><Globe size={14} /> Public Status</button></div>
          <div className="card-body">
            {notices.map((n) => <div key={n.id} style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
              <div className="row" style={{ gap: 8 }}><Badge value={n.status} /><Badge value={n.severity} label={n.severity} />
                <span className="cell-sub">{shortDate(n.starts_at)}{n.ends_at ? ` → ${shortDate(n.ends_at)}` : ''}</span></div>
              <div className="cell-strong" style={{ marginTop: 6 }}>{n.title}</div>
              <div className="cell-sub">{n.description}</div>
            </div>)}
            {!notices.length && <Empty text="All clear — no active notices for your area" />}
          </div></div>
        <div className="card"><div className="card-header"><div className="card-title">Account Notifications</div>
          <div className="spacer" /><span className="badge badge-neutral"><Bell size={12} /> {notifications.length}</span></div>
          <div className="card-body">
            {notifications.map((n) => <div key={n.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
              <div className="row" style={{ gap: 8 }}><span className="cell-strong">{n.subject}</span>
                <span className="spacer" /><span className="cell-sub">{shortDate(n.created_at)}</span></div>
              <div className="cell-sub">{n.body}</div>
            </div>)}
            {!notifications.length && <Empty text="No notifications" />}
          </div></div>
      </div>}
    </div>

    {payInv && <Modal title={`Pay Invoice ${payInv.number}`} onClose={() => setPayInv(null)} footer={
      <><button className="btn" onClick={() => setPayInv(null)}>Cancel</button>
        <button className="btn btn-primary" onClick={submitPayment}>Submit Payment</button></>
    }>
      <Field label={`Amount (max ${((payInv.total_cents - payInv.paid_cents) / 100).toFixed(2)})`}>
        <input type="number" step="0.01" min="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} autoFocus /></Field>
      <Field label="Payment Method"><select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
        {['card', 'mobile_money', 'bank_transfer', 'cash'].map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
      </select></Field>
      <p className="hint">Demo portal: records a payment declaration against your invoice. No live card gateway is charged.</p>
    </Modal>}

    {newTicket && <Modal title="Open Support Ticket" onClose={() => setNewTicket(false)} footer={
      <><button className="btn" onClick={() => setNewTicket(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={createTicket}>Submit Ticket</button></>
    }>
      <Field label="Subject *"><input required value={ticketForm.title} onChange={(e) => setTicketForm({ ...ticketForm, title: e.target.value })} /></Field>
      <Field label="Category"><select value={ticketForm.category} onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value })}>
        {['network', 'billing', 'installation', 'hardware', 'other'].map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
      </select></Field>
      <Field label="Describe the issue"><textarea value={ticketForm.description} onChange={(e) => setTicketForm({ ...ticketForm, description: e.target.value })} /></Field>
    </Modal>}

    {openTicket && <Modal title={`${openTicket.number} · ${openTicket.title}`} onClose={() => setOpenTicket(null)} large footer={
      <button className="btn btn-primary" onClick={() => setOpenTicket(null)}>Close</button>
    }>
      <div className="row" style={{ gap: 8, marginBottom: 14 }}><Badge value={openTicket.status} />
        <Badge value={titleCase(openTicket.category)} label={titleCase(openTicket.category)} />
        <span className="spacer" /><span className="cell-sub">Opened {shortDate(openTicket.created_at)}</span></div>
      <div className="card" style={{ padding: 12, background: 'var(--surface-2)', marginBottom: 14 }}>{openTicket.description || '—'}</div>
      <div className="kpi-label" style={{ marginBottom: 8 }}>Conversation</div>
      {(openTicket.comments || []).map((c: any) => <div key={c.id} className="card" style={{ padding: 12, marginBottom: 8 }}>
        <div className="row" style={{ gap: 8, marginBottom: 4 }}><span className="cell-strong">{c.author_name || 'You'}</span>
          <span className="cell-sub">{dateTime(c.created_at)}</span></div>
        <div>{c.body}</div></div>)}
      <Field label="Add a reply"><textarea value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Write a message…" /></Field>
      <button className="btn btn-primary btn-sm" disabled={!comment.trim()} onClick={postComment}><Send size={14} /> Send Reply</button>
    </Modal>}

    {kbView && <Modal title={kbView.title} onClose={() => setKbView(null)} large footer={
      <><button className="btn btn-sm" onClick={() => kbFeedback(true)}>Helpful ({kbView.helpful_count})</button>
        <button className="btn btn-sm" onClick={() => kbFeedback(false)}>Not helpful ({kbView.not_helpful_count})</button>
        <button className="btn btn-primary" onClick={() => setKbView(null)}>Close</button></>
    }>
      {kbView.summary && <p className="cell-sub" style={{ fontSize: 13.5, marginTop: 0 }}>{kbView.summary}</p>}
      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.6, margin: 0 }}>{kbView.body}</pre>
    </Modal>}

    {viewInv && <Modal title={`Invoice ${viewInv.number}`} onClose={() => setViewInv(null)} large footer={
      <><button className="btn" onClick={() => window.print()}><Printer size={15} /> Print</button>
        <button className="btn btn-primary" onClick={() => setViewInv(null)}>Close</button></>
    }>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 18 }}>
        <div><div style={{ fontSize: 18, fontWeight: 800 }}>{me.org.name}</div>
          <div className="cell-sub">{me.org.address}<br />{me.org.email} · {me.org.phone}</div></div>
        <div style={{ textAlign: 'right' }}><div style={{ fontSize: 17, fontWeight: 750 }}>INVOICE</div>
          <div className="mono">{viewInv.number}</div><Badge value={viewInv.is_overdue ? 'overdue' : viewInv.status} /></div>
      </div>
      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <div><div className="kpi-label">Bill To</div><div className="cell-strong">{s.full_name}</div>
          <div className="cell-sub">{s.address}, {s.city}<br />{s.email} · {s.phone}</div></div>
        <div style={{ textAlign: 'right' }}>
          <div><span className="cell-sub">Issued:</span> <strong>{shortDate(viewInv.issue_date)}</strong></div>
          <div><span className="cell-sub">Due:</span> <strong>{shortDate(viewInv.due_date)}</strong></div>
        </div>
      </div>
      <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 8 }}>
        <table><thead><tr><th>Description</th><th className="text-right">Qty</th><th className="text-right">Amount</th></tr></thead>
          <tbody>{viewInv.items?.map((it: any) => <tr key={it.id}><td>{it.description}</td>
            <td className="text-right">{it.quantity}</td><td className="text-right tabular">{money(it.amount_cents, sym)}</td></tr>)}</tbody></table>
      </div>
      <div style={{ marginLeft: 'auto', width: 240, marginTop: 14 }}>
        <Row label="Subtotal" value={money(viewInv.subtotal_cents, sym)} />
        <Row label="Tax" value={money(viewInv.tax_cents, sym)} />
        <Row label="Total" value={money(viewInv.total_cents, sym)} bold />
        <Row label="Paid" value={money(viewInv.paid_cents, sym)} color="var(--success)" />
        <Row label="Balance" value={money(viewInv.total_cents - viewInv.paid_cents, sym)} bold color="var(--danger)" />
      </div>
    </Modal>}
  </>;
}

function MiniKpi({ label, value, sub, icon }: { label: string; value: string; sub: string; icon: React.ReactNode }) {
  return <div className="card kpi"><div className="kpi-label">{label}</div>
    <div className="kpi-value" style={{ fontSize: 20 }}>{value}</div><div className="kpi-foot">{sub}</div>
    <div className="kpi-icon" style={{ background: 'var(--primary-soft)', color: 'var(--primary)' }}>{icon}</div></div>;
}
function Row({ label, value, bold, color }: { label: string; value: string; bold?: boolean; color?: string }) {
  return <div className="row" style={{ justifyContent: 'space-between', padding: '5px 0', borderBottom: '1px solid var(--border)', fontWeight: bold ? 750 : 500, color }}>
    <span className="cell-sub">{label}</span><span className="tabular">{value}</span></div>;
}
