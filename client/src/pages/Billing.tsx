import React, { useCallback, useEffect, useState } from 'react';
import { Download, Eye, Plus, Printer, RefreshCw, Search, Trash2 } from 'lucide-react';
import { api, download, money, shortDate, titleCase } from '../api';
import type { Invoice, Paged, Payment, Subscriber } from '../types';
import { Badge, Confirm, Empty, Field, Modal, Pagination, useToast } from '../components/ui';

type Aging = { buckets: Record<string, { count: number; amount: number; invoices: Invoice[] }>; total_outstanding: number };

export default function Billing({ mode, navigate }: { mode: 'invoices' | 'payments' | 'billing'; navigate: (r: string) => void }) {
  const toast = useToast();
  const [invoices, setInvoices] = useState<Paged<Invoice> & { summary: any } | null>(null);
  const [payments, setPayments] = useState<Paged<Payment> & { total_amount: number } | null>(null);
  const [aging, setAging] = useState<Aging | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [method, setMethod] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<Invoice | null>(null);
  const [payFor, setPayFor] = useState<Invoice | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('cash');
  const [delPay, setDelPay] = useState<Payment | null>(null);
  const [subs, setSubs] = useState<Subscriber[]>([]);
  const [newPay, setNewPay] = useState(false);
  const [npSub, setNpSub] = useState('');
  const [npAmount, setNpAmount] = useState('');
  const [npMethod, setNpMethod] = useState('cash');
  const [runPeriod, setRunPeriod] = useState(new Date().toISOString().slice(0, 7));
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), limit: '20' });
    if (search) q.set('search', search);
    if (mode === 'invoices' || mode === 'billing') {
      if (status) q.set('status', status);
      setInvoices(await api(`/invoices?${q}`));
      setAging(await api('/billing/aging'));
    }
    if (mode === 'payments' || mode === 'billing') {
      if (method) q.set('method', method);
      setPayments(await api(`/payments?${q}`));
    }
  }, [page, search, status, method, mode]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api<{ data: Subscriber[] }>('/subscribers?limit=200').then((r) => setSubs(r.data)); }, []);

  const openDetail = async (id: number) => setDetail((await api<{ invoice: Invoice }>(`/invoices/${id}`)).invoice);
  const openInvoicePay = (inv: Invoice) => {
    setPayFor(inv);
    setPayAmount(String(((inv.total_cents - inv.paid_cents) / 100).toFixed(2)));
    setPayMethod('cash');
  };

  const submitPayment = async (subscriberId: number, invoiceId: number | null, amount: string, payMethod: string) => {
    try {
      await api('/payments', { method: 'POST', body: { subscriber_id: subscriberId, invoice_id: invoiceId, amount: Number(amount), method: payMethod } });
      toast('Payment recorded'); setPayFor(null); setNewPay(false); setNpAmount(''); load();
      if (detail) openDetail(detail.id);
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const runBilling = async () => {
    setRunning(true);
    try {
      const r = await api<{ created: number; skipped: number; period: string }>('/billing/run', { method: 'POST', body: { period: runPeriod } });
      toast(`Billing run ${r.period}: ${r.created} invoices created, ${r.skipped} skipped`);
      load();
    } catch (e: any) { toast(e.message, 'error'); } finally { setRunning(false); }
  };

  if (mode === 'billing') {
    return <>
      <div className="page-header">
        <div><h1 className="page-title">Billing & Collections</h1><p className="page-desc">Generate monthly invoices and monitor accounts receivable aging.</p></div>
        <div className="spacer" />
        <div className="row" style={{ gap: 8 }}>
          <input type="month" style={{ width: 160 }} value={runPeriod} onChange={(e) => setRunPeriod(e.target.value)} />
          <button className="btn btn-primary" disabled={running} onClick={runBilling}><RefreshCw size={15} /> {running ? 'Running…' : 'Run Billing Cycle'}</button>
        </div>
      </div>
      <div className="grid grid-4" style={{ marginBottom: 18 }}>
        {[['current', 'Current', 'info'], ['1_30', '1–30 Days', 'warning'], ['31_60', '31–60 Days', 'warning'], ['60_plus', '60+ Days', 'danger']].map(([key, label, tone]) => {
          const b = aging?.buckets[key] || { count: 0, amount: 0 };
          return <div key={key} className="card kpi">
            <div className="kpi-label">{label}</div>
            <div className="kpi-value">{money(b.amount * 100)}</div>
            <div className="kpi-foot">{b.count} unpaid invoice{b.count === 1 ? '' : 's'}</div>
            <span className={`badge badge-${tone}`} style={{ position: 'absolute', right: 16, top: 16 }}>{b.count}</span>
          </div>;
        })}
      </div>
      <div className="card">
        <div className="card-header"><div className="card-title">Overdue & Outstanding Invoices</div><div className="spacer" />
          <span className="badge badge-danger">Total {money((aging?.total_outstanding || 0) * 100)}</span></div>
        <div className="toolbar" style={{ padding: '14px 16px', marginBottom: 0 }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
            <input style={{ paddingLeft: 34 }} placeholder="Search invoices…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option><option value="overdue">Overdue</option><option value="unpaid">Unpaid</option>
            <option value="partial">Partial</option><option value="paid">Paid</option>
          </select>
        </div>
        <InvoicesTable invoices={invoices?.data || []} openDetail={openDetail} openPay={openInvoicePay} navigate={navigate} />
        {invoices && <Pagination page={invoices.page} pages={invoices.pages} total={invoices.total} limit={invoices.limit} onChange={setPage} />}
      </div>
      {renderModals()}
    </>;
  }

  if (mode === 'payments') {
    return <>
      <div className="page-header">
        <div><h1 className="page-title">Payments</h1><p className="page-desc">All recorded customer collections and payment methods.</p></div>
        <div className="spacer" />
        <button className="btn" onClick={() => download('/payments/export.csv', 'payments.csv')}><Download size={15} /> Export CSV</button>
        <button className="btn btn-primary" onClick={() => setNewPay(true)}><Plus size={15} /> Record Payment</button>
      </div>
      <div className="card">
        <div className="card-body" style={{ paddingBottom: 12 }}>
          <div className="toolbar" style={{ marginBottom: 0 }}>
            <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
              <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
              <input style={{ paddingLeft: 34 }} placeholder="Search reference, customer…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
            </div>
            <select value={method} onChange={(e) => { setMethod(e.target.value); setPage(1); }}>
              <option value="">All methods</option>
              {['cash', 'bank_transfer', 'mobile_money', 'card', 'other'].map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
            </select>
            <span className="spacer" />
            <span className="badge badge-success">Total {money((payments?.total_amount || 0) * 100)}</span>
          </div>
        </div>
        <div className="table-wrap"><table>
          <thead><tr><th>Reference</th><th>Received</th><th>Subscriber</th><th>Invoice</th><th>Method</th><th className="text-right">Amount</th><th className="text-right">Action</th></tr></thead>
          <tbody>{payments?.data.map((p) => <tr key={p.id}>
            <td className="mono cell-strong">{p.reference}</td><td className="cell-sub">{shortDate(p.received_at)}</td>
            <td><div className="cell-strong">{p.full_name}</div><div className="cell-sub">{p.account_no}</div></td>
            <td className="mono cell-sub">{p.invoice_number || 'Account credit'}</td>
            <td><Badge value={titleCase(p.method)} label={titleCase(p.method)} /></td>
            <td className="text-right tabular cell-strong" style={{ color: 'var(--success)' }}>{money(p.amount_cents)}</td>
            <td className="text-right"><button className="btn btn-sm btn-ghost" onClick={() => setDelPay(p)}><Trash2 size={14} /></button></td>
          </tr>)}
          {payments && !payments.data.length && <tr><td colSpan={7}><Empty text="No payments found" /></td></tr>}
          </tbody>
        </table></div>
        {payments && <Pagination page={payments.page} pages={payments.pages} total={payments.total} limit={payments.limit} onChange={setPage} />}
      </div>
      {renderModals()}
      {delPay && <Confirm title="Delete payment?" message={`Delete payment ${delPay.reference} (${money(delPay.amount_cents)})? Invoice and account balance will be recalculated.`}
        onConfirm={async () => { await api(`/payments/${delPay.id}`, { method: 'DELETE' }); toast('Payment deleted'); setDelPay(null); load(); }}
        onClose={() => setDelPay(null)} />}
    </>;
  }

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Invoices</h1><p className="page-desc">Customer statements, tax and payment tracking.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={() => download('/invoices/export.csv', 'invoices.csv')}><Download size={15} /> Export CSV</button>
      <button className="btn btn-primary" onClick={() => setNewPay(true)}><Plus size={15} /> Record Payment</button>
    </div>
    <div className="card">
      <div className="card-body" style={{ paddingBottom: 12 }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: 300 }}>
            <Search size={15} style={{ position: 'absolute', left: 11, top: 10, color: 'var(--text-muted)' }} />
            <input style={{ paddingLeft: 34 }} placeholder="Search invoice, customer…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </div>
          <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option><option value="overdue">Overdue</option><option value="unpaid">Unpaid</option>
            <option value="partial">Partial</option><option value="paid">Paid</option><option value="void">Void</option>
          </select>
          <span className="spacer" />
          <span className="cell-sub">Billed {money(invoices?.summary.billed)} · Outstanding {money(invoices?.summary.outstanding)}</span>
        </div>
      </div>
      <InvoicesTable invoices={invoices?.data || []} openDetail={openDetail} openPay={openInvoicePay} navigate={navigate} />
      {invoices && <Pagination page={invoices.page} pages={invoices.pages} total={invoices.total} limit={invoices.limit} onChange={setPage} />}
    </div>
    {renderModals()}
  </>;

  function renderModals() {
    return <>
      {detail && <Modal title={`Invoice ${detail.number}`} onClose={() => setDetail(null)} large footer={
        <>
          <button className="btn" onClick={() => window.print()}><Printer size={15} /> Print</button>
          <button className="btn" onClick={() => { setDetail(null); openInvoicePay(detail); }}>Record Payment</button>
          <button className="btn btn-primary" onClick={() => setDetail(null)}>Close</button>
        </>
      }>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 22 }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 800 }}>{detail.org?.org_name || 'ISP Suite'}</div>
            <div className="cell-sub">{detail.org?.org_address}<br />{detail.org?.org_email} · {detail.org?.org_phone}</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 18, fontWeight: 750 }}>INVOICE</div>
            <div className="mono">{detail.number}</div>
            <Badge value={detail.is_overdue ? 'overdue' : detail.status} />
          </div>
        </div>
        <div className="grid grid-2" style={{ marginBottom: 20 }}>
          <div><div className="kpi-label">Bill To</div><div className="cell-strong">{detail.full_name}</div>
            <div className="cell-sub">{detail.company}<br />{detail.address}, {detail.city}<br />{detail.email} · {detail.phone}</div></div>
          <div style={{ textAlign: 'right' }}>
            <div><span className="cell-sub">Issued:</span> <strong>{shortDate(detail.issue_date)}</strong></div>
            <div><span className="cell-sub">Due:</span> <strong>{shortDate(detail.due_date)}</strong></div>
            <div><span className="cell-sub">Service Period:</span> <strong>{shortDate(detail.period_start)} – {shortDate(detail.period_end)}</strong></div>
          </div>
        </div>
        <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 9 }}>
          <table><thead><tr><th>Description</th><th className="text-right">Qty</th><th className="text-right">Unit</th><th className="text-right">Amount</th></tr></thead>
            <tbody>{detail.items?.map((it) => <tr key={it.id}>
              <td>{it.description}</td><td className="text-right">{it.quantity}</td>
              <td className="text-right tabular">{money(it.unit_price_cents)}</td>
              <td className="text-right tabular cell-strong">{money(it.amount_cents)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <div style={{ marginLeft: 'auto', width: 260, marginTop: 16 }}>
          <TotalRow label="Subtotal" value={money(detail.subtotal_cents)} />
          <TotalRow label={`Tax (${detail.org?.tax_rate ?? 0}%)`} value={money(detail.tax_cents)} />
          <TotalRow label="Total" value={money(detail.total_cents)} bold />
          <TotalRow label="Paid" value={money(detail.paid_cents)} color="var(--success)" />
          <TotalRow label="Balance Due" value={money(detail.total_cents - detail.paid_cents)} bold color="var(--danger)" />
        </div>
        {detail.notes && <p className="cell-sub">Notes: {detail.notes}</p>}
      </Modal>}

      {payFor && <Modal title={`Record payment — ${payFor.number}`} onClose={() => setPayFor(null)} footer={
        <><button className="btn" onClick={() => setPayFor(null)}>Cancel</button>
          <button className="btn btn-primary" onClick={() => submitPayment(payFor.subscriber_id, payFor.id, payAmount, payMethod)}>Record payment</button></>
      }>
        <Field label="Amount"><input type="number" step="0.01" min="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} autoFocus /></Field>
        <Field label="Method"><select value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
          {['cash', 'bank_transfer', 'mobile_money', 'card', 'other'].map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
        </select></Field>
      </Modal>}

      {newPay && <Modal title="Record Payment" onClose={() => setNewPay(false)} footer={
        <><button className="btn" onClick={() => setNewPay(false)}>Cancel</button>
          <button className="btn btn-primary" disabled={!npSub || !Number(npAmount)}
            onClick={() => submitPayment(Number(npSub), null, npAmount, npMethod)}>Record payment</button></>
      }>
        <Field label="Subscriber"><select value={npSub} onChange={(e) => setNpSub(e.target.value)}>
          <option value="">Choose subscriber…</option>
          {subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} — {s.full_name} ({money(s.balance_cents)} due)</option>)}
        </select></Field>
        <Field label="Amount"><input type="number" step="0.01" min="0.01" value={npAmount} onChange={(e) => setNpAmount(e.target.value)} /></Field>
        <Field label="Method"><select value={npMethod} onChange={(e) => setNpMethod(e.target.value)}>
          {['cash', 'bank_transfer', 'mobile_money', 'card', 'other'].map((m) => <option key={m} value={m}>{titleCase(m)}</option>)}
        </select></Field>
        <p className="hint">Automatically applied to the oldest unpaid invoice.</p>
      </Modal>}
    </>;
  }
}

function InvoicesTable({ invoices, openDetail, openPay, navigate }: {
  invoices: Invoice[]; openDetail: (id: number) => void; openPay: (inv: Invoice) => void; navigate: (r: string) => void;
}) {
  return <div className="table-wrap"><table>
    <thead><tr><th>Invoice</th><th>Subscriber</th><th>Period</th><th>Due</th><th className="text-right">Total</th><th className="text-right">Balance</th><th>Status</th><th className="text-right">Actions</th></tr></thead>
    <tbody>{invoices.map((i) => <tr key={i.id}>
      <td className="mono cell-strong" style={{ cursor: 'pointer' }} onClick={() => openDetail(i.id)}>{i.number}</td>
      <td style={{ cursor: 'pointer' }} onClick={() => navigate(`subscriber:${i.subscriber_id}`)}>
        <div className="cell-strong">{i.full_name}</div><div className="cell-sub">{i.account_no}</div></td>
      <td className="cell-sub">{shortDate(i.period_start)} – {shortDate(i.period_end)}</td>
      <td className="cell-sub">{shortDate(i.due_date)}</td>
      <td className="text-right tabular">{money(i.total_cents)}</td>
      <td className="text-right tabular cell-strong" style={{ color: i.total_cents > i.paid_cents ? 'var(--danger)' : 'var(--text-muted)' }}>
        {money(i.total_cents - i.paid_cents)}</td>
      <td><Badge value={i.is_overdue ? 'overdue' : i.status} /></td>
      <td className="text-right">
        <button className="btn btn-sm btn-ghost" title="View invoice" onClick={() => openDetail(i.id)}><Eye size={14} /></button>
        {i.status !== 'paid' && i.status !== 'void' && <button className="btn btn-sm btn-primary" onClick={() => openPay(i)}>Pay</button>}
      </td>
    </tr>)}
    {!invoices.length && <tr><td colSpan={8}><Empty text="No invoices found" /></td></tr>}
    </tbody>
  </table></div>;
}

function TotalRow({ label, value, bold, color }: { label: string; value: string; bold?: boolean; color?: string }) {
  return <div className="row" style={{ justifyContent: 'space-between', padding: '5px 0', borderBottom: '1px solid var(--border)', fontWeight: bold ? 750 : 500, color }}>
    <span className="cell-sub">{label}</span><span className="tabular">{value}</span>
  </div>;
}
