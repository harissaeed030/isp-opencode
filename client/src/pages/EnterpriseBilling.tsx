import React, { useCallback, useEffect, useState } from 'react';
import { Banknote, CreditCard, Download, Landmark, Plus, Receipt, RefreshCw, TrendingUp, Trash2 } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, dateTime, money, num } from '../api';
import { Badge, Empty, Field, useToast } from '../components/ui';

export default function EnterpriseBilling() {
  const toast = useToast();
  const [tab, setTab] = useState<'finance' | 'gateways' | 'expenses' | 'mandates'>('finance');
  const [ov, setOv] = useState<any>(null);
  const [subs, setSubs] = useState<any[]>([]);
  const [invoices, setInvoices] = useState<any[]>([]);
  const [gateways, setGateways] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [mandates, setMandates] = useState<any[]>([]);
  const [reconciliations, setReconciliations] = useState<any[]>([]);
  const [lastCheckout, setLastCheckout] = useState<any>(null);
  const [mandateForm, setMandateForm] = useState({ subscriber_id: '', provider: 'jazzcash', mandate_ref: '' });
  const [expense, setExpense] = useState({ category: 'operations', description: '', amount: '', reference: '' });
  const [checkout, setCheckout] = useState({ provider: 'jazzcash', subscriber_id: '', amount: '' });
  const [bank, setBank] = useState({ subscriber_id: '', amount: '', reference: '' });
  const [invEdit, setInvEdit] = useState({ id: 0, discount: '', tax_rate: '', currency: 'USD' });

  const load = useCallback(async () => {
    try {
      const [f, s, i, g] = await Promise.all([
        api<any>('/finance/overview'), api<any>('/subscribers?limit=300'), api<any>('/invoices?limit=100'),
        api<any>('/gateways'),
      ]);
      setOv(f); setSubs(s.data); setInvoices(i.data || []); setGateways((g?.providers || []));
      setTransactions(g?.transactions || []); setMandates(g?.mandates || []); setReconciliations(g?.reconciliations || []);
    } catch (e: any) { toast(e.message, 'error'); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<any>, msg: string) => {
    try { const r = await fn(); toast(msg); load(); return r; }
    catch (e: any) { toast(e.message, 'error'); }
  };

  const pl = ov?.profit_loss;
  const col = ov?.collections;
  const providers = gateways;

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Enterprise Billing & Payments</h1>
        <p className="page-desc">Multi-currency finance, tax snapshots, expenses, P&L, JazzCash / Easypaisa / bank reconciliation.</p></div>
    </div>

    <div className="grid grid-4" style={{ marginBottom: 18 }}>
      <div className="card kpi"><div className="kpi-label">Revenue Collected</div><div className="kpi-value" style={{ color: 'var(--success)' }}>{money(pl?.revenue_cents)}</div></div>
      <div className="card kpi"><div className="kpi-label">Operating Expenses</div><div className="kpi-value">{money(pl?.expense_cents)}</div></div>
      <div className="card kpi"><div className="kpi-label">Net Profit</div><div className="kpi-value" style={{ color: pl?.profit_cents >= 0 ? 'var(--success)' : 'var(--danger)' }}>{money(pl?.profit_cents)}</div><div className="kpi-foot">{pl?.margin_pct ?? 0}% margin</div></div>
      <div className="card kpi"><div className="kpi-label">Outstanding Receivables</div><div className="kpi-value">{money(col?.outstanding_cents)}</div><div className="kpi-foot">{col?.collection_rate_pct ?? 0}% collection rate</div></div>
    </div>

    <div className="tabs">
      {(['finance', 'gateways', 'expenses', 'mandates'] as const).map((t) => <button key={t} className={`tab ${tab === t ? 'active' : ''}`} onClick={() => setTab(t)}>
        {t === 'finance' ? 'Financial Overview' : t === 'gateways' ? 'Payment Gateways & Reconciliation' : t === 'expenses' ? 'Expenses & Currency' : 'Recurring Mandates'}
      </button>)}
    </div>

    {tab === 'finance' && <>
      <div className="grid grid-2" style={{ marginBottom: 18 }}>
        <div className="card"><div className="card-header"><div className="card-title"><TrendingUp size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Monthly Revenue</div></div>
          <div className="card-body" style={{ height: 270 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={(ov?.monthly_revenue || []).map((r: any) => ({ month: r.month, collected: r.total_cents / 100 }))}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis dataKey="month" tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v: any) => money(Number(v) * 100)} contentStyle={{ borderRadius: 10, background: 'var(--surface)', border: '1px solid var(--border)' }} />
                <Bar dataKey="collected" name="Collected" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="card"><div className="card-header"><div className="card-title"><Receipt size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Invoice Tax / Discount Snapshot</div>
          <div className="card-subtitle">Set per-invoice discount, tax rate and currency</div></div>
          <div className="card-body">
            <div className="form-grid-3" style={{ alignItems: 'end' }}>
              <Field label="Invoice"><select value={invEdit.id} onChange={(e) => setInvEdit({ ...invEdit, id: Number(e.target.value) })}>
                <option value={0}>Select invoice…</option>
                {invoices.map((i) => <option key={i.id} value={i.id}>{i.number} — {money(i.total_cents)}</option>)}
              </select></Field>
              <Field label="Discount"><input value={invEdit.discount} onChange={(e) => setInvEdit({ ...invEdit, discount: e.target.value })} placeholder="Amount" /></Field>
              <Field label="Tax Rate %"><input value={invEdit.tax_rate} onChange={(e) => setInvEdit({ ...invEdit, tax_rate: e.target.value })} placeholder="e.g. 16" /></Field>
            </div>
            <button className="btn btn-primary" disabled={!invEdit.id} onClick={() => run(() => api(`/invoices/${invEdit.id}/finance`, {
              method: 'PUT', body: { discount: invEdit.discount ? Number(invEdit.discount) : undefined,
                tax_rate: invEdit.tax_rate !== '' ? Number(invEdit.tax_rate) : undefined },
            }), 'Invoice totals recalculated')}>Apply Snapshot</button>
          </div>
        </div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title">Collections by Method</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Method</th><th className="text-right">Transactions</th><th className="text-right">Collected</th></tr></thead>
          <tbody>{(col?.by_method || []).map((m: any) => <tr key={m.method}>
            <td className="cell-strong" style={{ textTransform: 'capitalize' }}>{m.method.replace(/_/g, ' ')}</td>
            <td className="text-right tabular">{num(m.count)}</td><td className="text-right tabular cell-strong">{money(m.total_cents)}</td>
          </tr>)}
          {!(col?.by_method || []).length && <tr><td colSpan={3}><Empty text="No payments recorded" /></td></tr>}</tbody>
        </table></div>
      </div>
    </>}

    {tab === 'gateways' && <>
      <div className="grid grid-2" style={{ marginBottom: 18 }}>
        <div className="card"><div className="card-header"><div className="card-title"><CreditCard size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Initiate Checkout</div>
          <div className="card-subtitle">Signed, idempotent JazzCash / Easypaisa / bank instructions</div></div>
          <div className="card-body">
            <div className="form-grid">
              <Field label="Provider"><select value={checkout.provider} onChange={(e) => setCheckout({ ...checkout, provider: e.target.value })}>
                {['jazzcash', 'easypaisa', 'bank_transfer'].map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}
              </select></Field>
              <Field label="Subscriber"><select value={checkout.subscriber_id} onChange={(e) => setCheckout({ ...checkout, subscriber_id: e.target.value })}>
                <option value="">Select…</option>{subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} · {s.full_name}</option>)}
              </select></Field>
            </div>
            <Field label="Amount"><input value={checkout.amount} onChange={(e) => setCheckout({ ...checkout, amount: e.target.value })} placeholder="PKR amount" /></Field>
            <button className="btn btn-primary" disabled={!checkout.subscriber_id || !checkout.amount}
              onClick={async () => {
                const r = await run(() => api('/gateways/checkout', { method: 'POST', body: {
                  provider: checkout.provider, subscriber_id: Number(checkout.subscriber_id),
                  amount: Number(checkout.amount),
                } }), 'Checkout created');
                if (r?.form) setLastCheckout(r);
              }}>Create Checkout</button>
            {lastCheckout && <div className="card" style={{ marginTop: 12, padding: 12, background: 'var(--surface-2)' }}>
              <div className="row" style={{ gap: 8 }}><strong className="mono">{lastCheckout.transaction.external_id}</strong>
                <span className="spacer" /><button className="btn btn-sm btn-ghost" onClick={() => setLastCheckout(null)}>Dismiss</button></div>
              <div className="cell-sub" style={{ marginTop: 6 }}>Action: {lastCheckout.form.action || 'Bank instructions (see below)'}</div>
              <pre className="mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: '8px 0 0' }}>{JSON.stringify(lastCheckout.form.fields || lastCheckout.form.instructions, null, 2)}</pre>
            </div>}
          </div>
        </div>
        <div className="card"><div className="card-header"><div className="card-title"><Landmark size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Verify Bank Transfer</div>
          <div className="card-subtitle">Manual settlement with audit trail and reconciliation entry</div></div>
          <div className="card-body">
            <div className="form-grid">
              <Field label="Subscriber"><select value={bank.subscriber_id} onChange={(e) => setBank({ ...bank, subscriber_id: e.target.value })}>
                <option value="">Select…</option>{subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} · {s.full_name}</option>)}
              </select></Field>
              <Field label="Amount"><input value={bank.amount} onChange={(e) => setBank({ ...bank, amount: e.target.value })} /></Field>
            </div>
            <Field label="Bank Reference"><input value={bank.reference} onChange={(e) => setBank({ ...bank, reference: e.target.value })} placeholder="FT-2026-..." /></Field>
            <button className="btn btn-primary" disabled={!bank.subscriber_id || !bank.amount}
              onClick={() => run(() => api('/gateways/bank/reconcile', { method: 'POST', body: {
                subscriber_id: Number(bank.subscriber_id), amount: Number(bank.amount), reference: bank.reference,
              } }), 'Bank transfer reconciled')}>Reconcile & Post Payment</button>
          </div>
        </div>
      </div>
      <div className="card" style={{ marginBottom: 18 }}><div className="card-header"><div className="card-title">Gateway Transactions</div>
        <div className="spacer" /><span className="cell-sub">{providers.length} providers · {transactions.length} transactions</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>External ID</th><th>Provider</th><th>Customer</th><th>Amount</th><th>Signature</th><th>Status</th><th>When</th><th></th></tr></thead>
          <tbody>{transactions.map((g: any) => <tr key={g.id}>
            <td className="mono cell-strong">{g.external_id}</td><td style={{ textTransform: 'uppercase' }}>{g.provider}</td>
            <td className="cell-sub">{g.account_no ? `${g.account_no} · ${g.full_name}` : '—'}</td>
            <td className="tabular">{money(g.amount_cents, g.currency === 'PKR' ? 'Rs ' : '')}</td>
            <td>{g.signature_valid ? <Badge value="active" label="Valid" /> : <Badge value="neutral" label="Manual" />}</td>
            <td><Badge value={g.status === 'verified' ? 'active' : g.status === 'failed' ? 'suspended' : 'pending'} /></td>
            <td className="cell-sub">{dateTime(g.created_at)}</td>
            <td className="text-right">{g.status === 'pending' && <button className="btn btn-sm btn-ghost" onClick={() => run(() => api(`/gateways/verify/${g.id}`, { method: 'POST' }), 'Transaction verified and settled')}>Verify</button>}</td>
          </tr>)}
          {!transactions.length && <tr><td colSpan={8}><Empty text="No gateway transactions yet" /></td></tr>}</tbody>
        </table></div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title">Reconciliation Entries</div>
        <div className="spacer" /><span className="cell-sub">{reconciliations.length} entries</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>When</th><th>Transaction</th><th>Payment Ref</th><th>Status</th><th>Note</th></tr></thead>
          <tbody>{reconciliations.map((r: any) => <tr key={r.id}>
            <td className="cell-sub">{dateTime(r.created_at)}</td><td className="mono">#{r.gateway_transaction_id}</td>
            <td className="mono">{r.payment_reference || '—'}</td><td><Badge value={r.status} /></td><td className="cell-sub">{r.note || '—'}</td>
          </tr>)}
          {!reconciliations.length && <tr><td colSpan={5}><Empty text="No reconciliation entries yet" /></td></tr>}</tbody>
        </table></div>
      </div>
    </>}

    {tab === 'expenses' && <>
      <div className="grid grid-2" style={{ marginBottom: 18 }}>
        <div className="card"><div className="card-header"><div className="card-title"><Banknote size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Record Expense</div></div>
          <div className="card-body">
            <div className="form-grid">
              <Field label="Description *"><input value={expense.description} onChange={(e) => setExpense({ ...expense, description: e.target.value })} placeholder="Fiber lease / Power / Salaries" /></Field>
              <Field label="Category"><input value={expense.category} onChange={(e) => setExpense({ ...expense, category: e.target.value })} /></Field>
            </div>
            <div className="form-grid">
              <Field label="Amount *"><input value={expense.amount} onChange={(e) => setExpense({ ...expense, amount: e.target.value })} placeholder="1000.00" /></Field>
              <Field label="Reference"><input value={expense.reference} onChange={(e) => setExpense({ ...expense, reference: e.target.value })} /></Field>
            </div>
            <button className="btn btn-primary" disabled={!expense.description || !expense.amount}
              onClick={() => run(() => api('/finance/expenses', { method: 'POST', body: { ...expense, amount: Number(expense.amount) } }), 'Expense recorded')
                .then(() => setExpense({ category: 'operations', description: '', amount: '', reference: '' }))}><Plus size={14} /> Add Expense</button>
          </div>
        </div>
        <div className="card"><div className="card-header"><div className="card-title">Currencies & FX Rates</div></div>
          <div className="table-wrap"><table>
            <thead><tr><th>Code</th><th>Name</th><th className="text-right">Rate to USD</th></tr></thead>
            <tbody>{(ov?.currencies || []).map((c: any) => <tr key={c.code}>
              <td className="cell-strong">{c.code} <span className="cell-sub">{c.symbol}</span></td><td className="cell-sub">{c.name}</td>
              <td className="text-right tabular">{c.rate_to_usd}</td>
            </tr>)}</tbody>
          </table></div>
        </div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title">Expense Ledger</div></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Date</th><th>Description</th><th>Category</th><th>Reference</th><th className="text-right">Amount</th><th></th></tr></thead>
          <tbody>{(ov?.expenses || []).map((e: any) => <tr key={e.id}>
            <td className="cell-sub">{e.incurred_at}</td><td className="cell-strong">{e.description}</td>
            <td className="cell-sub">{e.category}</td><td className="cell-sub">{e.reference || '—'}</td>
            <td className="text-right tabular cell-strong">{money(e.amount_cents, e.currency === 'PKR' ? 'Rs ' : '')}</td>
            <td><button className="btn btn-sm btn-ghost" onClick={() => window.confirm('Delete expense?') && run(() => api(`/finance/expenses/${e.id}`, { method: 'DELETE' }), 'Expense deleted')}><Trash2 size={13} /></button></td>
          </tr>)}
          {!(ov?.expenses || []).length && <tr><td colSpan={6}><Empty text="No expenses recorded" /></td></tr>}</tbody>
        </table></div>
      </div>
    </>}

    {tab === 'mandates' && <>
      <div className="card" style={{ marginBottom: 18 }}><div className="card-header"><div className="card-title"><Plus size={15} style={{ verticalAlign: -3, marginRight: 6 }} />Add Recurring Mandate</div></div>
        <div className="card-body">
          <div className="form-grid-3" style={{ alignItems: 'end' }}>
            <Field label="Subscriber"><select value={mandateForm.subscriber_id} onChange={(e) => setMandateForm({ ...mandateForm, subscriber_id: e.target.value })}>
              <option value="">Select…</option>{subs.map((s) => <option key={s.id} value={s.id}>{s.account_no} · {s.full_name}</option>)}
            </select></Field>
            <Field label="Provider"><select value={mandateForm.provider} onChange={(e) => setMandateForm({ ...mandateForm, provider: e.target.value })}>
              {['jazzcash', 'easypaisa', 'bank_transfer'].map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}
            </select></Field>
            <Field label="Mandate Reference *"><input value={mandateForm.mandate_ref} onChange={(e) => setMandateForm({ ...mandateForm, mandate_ref: e.target.value })} placeholder="MAND-2026-..." /></Field>
          </div>
          <button className="btn btn-primary" disabled={!mandateForm.subscriber_id || !mandateForm.mandate_ref.trim()}
            onClick={async () => {
              const r = await run(() => api('/gateways/mandates', { method: 'POST', body: {
                subscriber_id: Number(mandateForm.subscriber_id), provider: mandateForm.provider, mandate_ref: mandateForm.mandate_ref.trim(),
              } }), 'Mandate created');
              if (r) setMandateForm({ subscriber_id: '', provider: 'jazzcash', mandate_ref: '' });
            }}><Plus size={14} /> Add Mandate</button>
        </div>
      </div>
      <div className="card"><div className="card-header"><div className="card-title">Recurring Payment Mandates</div>
        <div className="spacer" /><span className="cell-sub">{mandates.length} mandates</span></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Subscriber</th><th>Provider</th><th>Mandate Reference</th><th>Status</th><th></th></tr></thead>
          <tbody>{mandates.map((m: any) => <tr key={m.id}>
            <td className="cell-strong">{m.account_no} · {m.full_name}</td><td style={{ textTransform: 'uppercase' }}>{m.provider}</td>
            <td className="mono">{m.mandate_ref}</td><td><Badge value={m.status === 'active' ? 'active' : 'expired'} /></td>
            <td>{m.status === 'active' && <button className="btn btn-sm btn-ghost" onClick={() => run(() => api(`/gateways/mandates/${m.id}`, { method: 'DELETE' }), 'Mandate revoked')}>Revoke</button>}</td>
          </tr>)}
          {!mandates.length && <tr><td colSpan={5}><Empty text="No recurring mandates" /></td></tr>}</tbody>
        </table></div>
      </div>
    </>}
  </>;
}
