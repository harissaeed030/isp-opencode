import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, Plus, Receipt } from 'lucide-react';
import { api, dateTime, duration, gb, money, shortDate, titleCase } from '../api';
import type { Invoice, Payment, Session, Subscriber, Ticket } from '../types';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

type Detail = {
  subscriber: Subscriber; invoices: Invoice[]; payments: Payment[]; sessions: Session[]; tickets: Ticket[];
  assets?: any[]; notifications?: any[]; quota?: any; ip_allocation?: any;
};

export default function SubscriberDetail({ id, navigate, user }: { id: number; navigate: (r: string) => void; user?: { role?: string } }) {
  const toast = useToast();
  const canManageCredentials = ['admin', 'super_admin', 'technician'].includes(user?.role || '');
  const [data, setData] = useState<Detail | null>(null);
  const [creds, setCreds] = useState<{ pppoe_username: string; pppoe_password: string } | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [tab, setTab] = useState('invoices');
  const [payModal, setPayModal] = useState(false);
  const [invModal, setInvModal] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [invDesc, setInvDesc] = useState('');
  const [invAmount, setInvAmount] = useState('');

  const load = useCallback(async () => {
    setData(await api<Detail>(`/subscribers/${id}`));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (!data) return <div className="card empty">Loading subscriber…</div>;
  const s = data.subscriber;

  const reveal = async () => {
    if (showPassword) { setShowPassword(false); return; }
    try {
      const r = await api<{ pppoe_username: string; pppoe_password: string }>(`/subscribers/${s.id}/credentials`);
      setCreds(r);
      setShowPassword(true);
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const regenerate = async () => {
    try {
      const r = await api<{ pppoe_password: string }>(`/subscribers/${s.id}/credentials`, { method: 'POST', body: {} });
      setCreds({ pppoe_username: creds?.pppoe_username || s.pppoe_username, pppoe_password: r.pppoe_password });
      setShowPassword(true);
      toast(`New PPPoE password: ${r.pppoe_password}`);
      load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const recordPayment = async () => {
    try {
      await api('/payments', { method: 'POST', body: { subscriber_id: s.id, amount: Number(amount), method } });
      toast('Payment recorded'); setPayModal(false); setAmount(''); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const createInvoice = async () => {
    try {
      await api('/invoices', { method: 'POST', body: {
        subscriber_id: s.id, description: invDesc || undefined,
        amount: invAmount ? Number(invAmount) : undefined,
      } });
      toast('Invoice created'); setInvModal(false); setInvDesc(''); setInvAmount(''); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  return <div className="stack">
    <div className="row"><button className="btn btn-sm" onClick={() => navigate('subscribers')}><ArrowLeft size={14} /> Back to Subscribers</button></div>
    <div className="card">
      <div className="card-body">
        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div className="avatar" style={{ width: 48, height: 48, fontSize: 17 }}>{s.full_name.split(' ').map((x) => x[0]).slice(0, 2).join('')}</div>
          <div style={{ flex: 1 }}>
            <div className="row" style={{ gap: 10 }}>
              <h1 className="page-title" style={{ fontSize: 20 }}>{s.full_name}</h1>
              <Badge value={s.status} />
              <span className="mono cell-sub">{s.account_no}</span>
            </div>
            <div className="cell-sub">{s.company ? `${s.company} · ` : ''}{s.email} · {s.phone}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="kpi-label">Account Balance</div>
            <div className="kpi-value" style={{ margin: '2px 0', color: s.balance_cents > 0 ? 'var(--danger)' : 'var(--success)' }}>{money(s.balance_cents)}</div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn btn-sm" onClick={() => setInvModal(true)}><Receipt size={14} /> New Invoice</button>
            <button className="btn btn-sm btn-primary" onClick={() => setPayModal(true)}><Plus size={14} /> Record Payment</button>
          </div>
        </div>
      </div>
    </div>

    <div className="grid grid-3">
      <div className="card"><div className="card-header"><div className="card-title">Service & Connection</div></div><div className="card-body">
        <KeyValue label="Plan" value={s.plan_name || '—'} />
        <KeyValue label="Speed" value={s.download_mbps ? `${s.download_mbps} / ${s.upload_mbps} Mbps` : '—'} />
        <KeyValue label="Connection" value={titleCase(s.connection_type)} />
        <KeyValue label="Access Node" value={s.nas_name || '—'} />
        <KeyValue label="Framed / Static IP" value={(s as any).framed_ip || s.static_ip || 'Dynamic'} />
        <KeyValue label="IP Pool" value={data.ip_allocation?.pool_name || '—'} />
        <KeyValue label="VLAN" value={s.vlan_id ? String(s.vlan_id) : '—'} />
        {data.quota && <KeyValue label={`Data (${data.quota.pct}% of ${data.quota.cap_gb || '∞'} GB)`}
          value={<><span className="mono">{data.quota.used_gb} GB</span> <Badge value={data.quota.state === 'ok' ? 'active' : data.quota.state === 'warning' ? 'pending' : 'overdue'}
            label={data.quota.throttled ? 'Throttled' : titleCase(data.quota.state)} /></>} />}
      </div></div>
      <div className="card"><div className="card-header"><div className="card-title">PPPoE Credentials</div></div><div className="card-body">
        <KeyValue label="Username" value={<span className="mono">{(showPassword && creds?.pppoe_username) || s.pppoe_username}</span>} />
        <KeyValue label="Password" value={<span className="mono">{showPassword && creds ? creds.pppoe_password : '••••••••'}</span>} />
        <KeyValue label="MAC Address" value={<span className="mono">{s.mac_address || '—'}</span>} />
        {canManageCredentials ? <>
          <button className="btn btn-sm" style={{ marginTop: 8, marginRight: 8 }} onClick={reveal}>
            <KeyRound size={14} /> {showPassword ? 'Hide Password' : 'Reveal Password'}
          </button>
          <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={regenerate}><KeyRound size={14} /> Regenerate Password</button>
        </> : <p className="hint" style={{ marginTop: 8 }}>Credentials are hidden. Ask an administrator or technician to reveal or reset the password.</p>}
      </div></div>
      <div className="card"><div className="card-header"><div className="card-title">Billing & Contact</div></div><div className="card-body">
        <KeyValue label="Billing Day" value={`Day ${s.billing_day} of month`} />
        <KeyValue label="Joined" value={shortDate(s.joined_at)} />
        <KeyValue label="Expires" value={shortDate(s.expires_at)} />
        <KeyValue label="Address" value={`${s.address}, ${s.city}`} />
        <KeyValue label="Notes" value={s.notes || '—'} />
      </div></div>
    </div>

    <div className="card">
      <div className="tabs" style={{ padding: '0 16px' }}>
        {[['invoices', `Invoices (${data.invoices.length})`], ['payments', `Payments (${data.payments.length})`],
          ['sessions', `Sessions (${data.sessions.length})`], ['tickets', `Tickets (${data.tickets.length})`],
          ['assets', `CPE Assets (${data.assets?.length || 0})`], ['notifications', `Alerts (${data.notifications?.length || 0})`]].map(([k, label]) =>
          <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>{label}</button>)}
      </div>
      {tab === 'invoices' && <div className="table-wrap"><table>
        <thead><tr><th>Invoice</th><th>Period</th><th>Due</th><th className="text-right">Total</th><th className="text-right">Paid</th><th>Status</th></tr></thead>
        <tbody>{data.invoices.map((i) => <tr key={i.id}>
          <td className="mono cell-strong">{i.number}</td>
          <td className="cell-sub">{shortDate(i.period_start)} – {shortDate(i.period_end)}</td>
          <td>{shortDate(i.due_date)}</td>
          <td className="text-right tabular">{money(i.total_cents)}</td>
          <td className="text-right tabular">{money(i.paid_cents)}</td>
          <td><Badge value={i.is_overdue ? 'overdue' : i.status} /></td>
        </tr>)}
        {!data.invoices.length && <tr><td colSpan={6}><Empty text="No invoices yet" /></td></tr>}
        </tbody>
      </table></div>}
      {tab === 'payments' && <div className="table-wrap"><table>
        <thead><tr><th>Reference</th><th>Date</th><th>Invoice</th><th>Method</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{data.payments.map((p) => <tr key={p.id}>
          <td className="mono cell-strong">{p.reference}</td><td>{shortDate(p.received_at)}</td>
          <td className="mono cell-sub">{(p as any).invoice_number || 'Account credit'}</td>
          <td><Badge value={titleCase(p.method)} label={titleCase(p.method)} /></td>
          <td className="text-right tabular" style={{ color: 'var(--success)' }}>{money(p.amount_cents)}</td>
        </tr>)}
        {!data.payments.length && <tr><td colSpan={5}><Empty text="No payments recorded" /></td></tr>}
        </tbody>
      </table></div>}
      {tab === 'sessions' && <div className="table-wrap"><table>
        <thead><tr><th>Session</th><th>Start</th><th>Duration</th><th className="text-right">Download</th><th className="text-right">Upload</th><th>Status</th></tr></thead>
        <tbody>{data.sessions.map((r) => <tr key={r.id}>
          <td className="mono cell-sub">{r.session_id}</td><td>{dateTime(r.start_time)}</td>
          <td>{duration(r.duration_sec)}</td><td className="text-right tabular">{gb(r.output_octets)}</td>
          <td className="text-right tabular">{gb(r.input_octets)}</td><td><Badge value={r.status} /></td>
        </tr>)}
        {!data.sessions.length && <tr><td colSpan={6}><Empty text="No sessions recorded" /></td></tr>}
        </tbody>
      </table></div>}
      {tab === 'tickets' && <div className="table-wrap"><table>
        <thead><tr><th>Ticket</th><th>Title</th><th>Priority</th><th>Status</th><th>Created</th></tr></thead>
        <tbody>{data.tickets.map((t) => <tr key={t.id}>
          <td className="mono cell-strong">{t.number}</td><td>{t.title}</td>
          <td><Badge value={t.priority} /></td><td><Badge value={t.status} /></td><td className="cell-sub">{shortDate(t.created_at)}</td>
        </tr>)}
        {!data.tickets.length && <tr><td colSpan={5}><Empty text="No tickets for this subscriber" /></td></tr>}
        </tbody>
      </table></div>}
      {tab === 'assets' && <div className="table-wrap"><table>
        <thead><tr><th>Serial Number</th><th>Equipment</th><th>Assigned</th><th>Status</th></tr></thead>
        <tbody>{(data.assets || []).map((a) => <tr key={a.id}>
          <td className="mono cell-strong">{a.serial_number}</td>
          <td><div className="cell-strong">{a.item_name}</div><div className="cell-sub mono">{a.sku}</div></td>
          <td className="cell-sub">{shortDate(a.assigned_at)}</td>
          <td><Badge value="active" label={a.status === 'assigned' ? 'Assigned' : 'Returned'} /></td>
        </tr>)}
        {!data.assets?.length && <tr><td colSpan={4}><Empty text="No CPE assets assigned" /></td></tr>}
        </tbody>
      </table></div>}
      {tab === 'notifications' && <div className="card-body">
        {(data.notifications || []).map((n) => <div key={n.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
          <div className="row" style={{ gap: 8 }}><strong>{n.subject}</strong>
            <Badge value={titleCase(n.template)} label={titleCase(n.template)} />
            <span className="spacer" /><span className="cell-sub">{dateTime(n.created_at)}</span></div>
          <div className="cell-sub">{n.body}</div>
        </div>)}
        {!data.notifications?.length && <Empty text="No notifications sent to this subscriber" />}
      </div>}
    </div>

    {payModal && <Modal title={`Record payment — ${s.account_no}`} onClose={() => setPayModal(false)} footer={
      <><button className="btn" onClick={() => setPayModal(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={recordPayment}>Record payment</button></>
    }>
      <Field label="Amount (currency units, e.g. 49.00)"><input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus /></Field>
      <Field label="Payment Method"><select value={method} onChange={(e) => setMethod(e.target.value)}>
        {['cash', 'bank_transfer', 'mobile_money', 'card', 'other'].map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
      </select></Field>
      <p className="hint">Applied automatically to the oldest outstanding invoice, or recorded as account credit.</p>
    </Modal>}

    {invModal && <Modal title={`Create invoice — ${s.account_no}`} onClose={() => setInvModal(false)} footer={
      <><button className="btn" onClick={() => setInvModal(false)}>Cancel</button>
        <button className="btn btn-primary" onClick={createInvoice}>Create invoice</button></>
    }>
      <Field label="Line item description" hint="Leave blank to use the subscriber's current plan"><input value={invDesc} onChange={(e) => setInvDesc(e.target.value)} /></Field>
      <Field label="Custom amount (optional)" hint="Leave blank to use plan price"><input type="number" step="0.01" min="0" value={invAmount} onChange={(e) => setInvAmount(e.target.value)} /></Field>
    </Modal>}
  </div>;
}

function KeyValue({ label, value }: { label: string; value: React.ReactNode }) {
  return <div style={{ padding: '6px 0', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', gap: 12 }}>
    <span className="cell-sub">{label}</span><span style={{ fontWeight: 600, textAlign: 'right' }}>{value}</span>
  </div>;
}
