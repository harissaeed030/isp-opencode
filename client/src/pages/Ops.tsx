import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { Badge, Empty, Field, Modal, useToast } from '../components/ui';

type Tab = 'api' | 'dns' | 'dhcp' | 'shaping' | 'tr069' | 'email' | 'chatbot';

export default function Ops() {
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('api');
  const [loading, setLoading] = useState(false);
  const [ratePlans, setRatePlans] = useState<any[]>([]);
  const [apiKeys, setApiKeys] = useState<any[]>([]);
  const [dns, setDns] = useState<any[]>([]);
  const [dhcp, setDhcp] = useState<any[]>([]);
  const [shaping, setShaping] = useState<any[]>([]);
  const [tr069, setTr069] = useState<any[]>([]);
  const [emailRules, setEmailRules] = useState<any[]>([]);
  const [intents, setIntents] = useState<any[]>([]);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [show, setShow] = useState<string | null>(null);
  const [form, setForm] = useState<any>({});
  const [editing, setEditing] = useState<number | null>(null);
  const [analytics, setAnalytics] = useState<any>(null);
  const [keyUsage, setKeyUsage] = useState<any>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [rp, ak, dr, dl, sr, td, er, ci] = await Promise.all([
        api<any>('/ops/rate-plans'), api<any>('/ops/api-keys'), api<any>('/ops/dns'), api<any>('/ops/dhcp'),
        api<any>('/ops/shaping'), api<any>('/ops/tr069'), api<any>('/ops/email-ticket-rules'), api<any>('/ops/chatbot/intents'),
      ]);
      setRatePlans(rp.data || []); setApiKeys(ak.data || []); setDns(dr.data || []); setDhcp(dl.data || []);
      setShaping(sr.data || []); setTr069(td.data || []); setEmailRules(er.data || []); setIntents(ci.data || []);
      try { setAnalytics(await api<any>('/ops/api-analytics')); } catch { setAnalytics(null); }
    } catch (e: any) { toast(e.message, 'error'); }
    finally { setLoading(false); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const save = async (path: string, body: any) => {
    try {
      await api(editing ? `${path}/${editing}` : path, { method: editing ? 'PUT' : 'POST', body });
      toast('Saved'); setShow(null); setForm({}); setEditing(null); load();
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const openEdit = (kind: string, row: any) => { setEditing(row.id); setForm({ ...row }); setShow(kind); };
  const openNew = (kind: string, defaults: any) => { setEditing(null); setForm(defaults); setShow(kind); };
  const openUsage = async (id: number) => {
    try { setKeyUsage(await api<any>(`/ops/api-keys/${id}/usage?days=30`)); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const del = async (path: string) => { if (!confirm('Delete?')) return; try { await api(path, { method: 'DELETE' }); toast('Deleted'); load(); } catch (e: any) { toast(e.message, 'error'); } };

  return <>
    <div className="page-header">
      <div><h1 className="page-title">Network Ops & Integrations</h1>
        <p className="page-desc">DNS/DHCP, bandwidth shaping, TR-069 provisioning, API rate plans, email-to-ticket, WhatsApp chatbot.</p></div>
      <div className="spacer" />
      <button className="btn" onClick={load} disabled={loading}>{loading ? 'Loading…' : 'Refresh'}</button>
    </div>

    <div className="tabs" style={{ marginBottom: 16 }}>
      {([['api','API Rate Plans'],['dns','DNS'],['dhcp','DHCP'],['shaping','Shaping'],['tr069','TR-069'],['email','Email-to-Ticket'],['chatbot','Chatbot']] as [Tab,string][]).map(([k,l]) => (
        <button key={k} className={`tab ${tab===k?'active':''}`} onClick={() => setTab(k)}>{l}</button>
      ))}
    </div>

    {tab === 'api' && <>
      {analytics && <div className="card" style={{ marginBottom: 18 }}>
        <div className="card-header"><div className="card-title">External API Usage</div><div className="spacer" />
          <span className="cell-sub">Last {analytics.period_days} days · {analytics.summary?.period_requests ?? 0} requests · {analytics.summary?.period_errors ?? 0} errors · avg {analytics.summary?.avg_latency_ms ?? 0} ms</span></div>
        <div className="grid grid-2" style={{ padding: 14 }}>
          <div><div className="cell-strong" style={{ marginBottom: 6 }}>Top paths</div>
            <table><thead><tr><th>Method</th><th>Path</th><th className="text-right">Requests</th><th className="text-right">Errors</th></tr></thead>
              <tbody>{(analytics.top_paths || []).map((p: any) => <tr key={`${p.method} ${p.path}`}>
                <td className="mono">{p.method}</td><td className="mono">{p.path}</td><td className="text-right tabular">{p.requests}</td><td className="text-right tabular">{p.errors}</td>
              </tr>)}{!(analytics.top_paths || []).length && <tr><td colSpan={4}><Empty text="No API requests recorded yet" /></td></tr>}</tbody></table></div>
          <div><div className="cell-strong" style={{ marginBottom: 6 }}>Daily volume</div>
            <table><thead><tr><th>Day</th><th className="text-right">Requests</th><th className="text-right">Errors</th><th className="text-right">Avg ms</th></tr></thead>
              <tbody>{(analytics.daily || []).slice(0, 8).map((d: any) => <tr key={d.day}>
                <td>{d.day}</td><td className="text-right tabular">{d.requests}</td><td className="text-right tabular">{d.errors}</td><td className="text-right tabular">{d.avg_latency_ms}</td>
              </tr>)}{!(analytics.daily || []).length && <tr><td colSpan={4}><Empty text="No daily data yet" /></td></tr>}</tbody></table></div>
        </div>
      </div>}
      <div className="grid grid-2">
      <div className="card"><div className="card-header"><div className="card-title">Rate Plans</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={() => openNew('rate', {rate_limit_per_min:120,burst_limit:60,monthly_quota:100000,active:true})}>+ Plan</button></div>
        <div className="table-wrap">{ratePlans.length===0?<Empty text="No rate plans."/>:<table><thead><tr><th>Name</th><th>RPM</th><th>Burst</th><th>Monthly</th><th>Active</th><th></th></tr></thead><tbody>
          {ratePlans.map(p=><tr key={p.id}><td>{p.name}</td><td className="mono">{p.rate_limit_per_min}</td><td className="mono">{p.burst_limit}</td><td className="mono">{p.monthly_quota}</td><td><Badge value={p.active?'Active':'Inactive'} /></td><td style={{display:'flex',gap:4}}><button className="btn btn-ghost btn-sm" onClick={()=>openEdit('rate',p)}>Edit</button><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/rate-plans/${p.id}`)}>Delete</button></td></tr>)}
        </tbody></table>}</div></div>
      <div className="card"><div className="card-header"><div className="card-title">API Keys</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={() => { setForm({}); setShow('key'); }}>+ Key</button></div>
        {newKey && <div style={{padding:12,background:'var(--warning)20',borderRadius:8,marginBottom:10}}><div style={{fontSize:12,marginBottom:4}}>New key (copy now):</div><code style={{wordBreak:'break-all'}}>{newKey}</code><div><button className="btn btn-ghost btn-sm" onClick={()=>setNewKey(null)}>Dismiss</button></div></div>}
        <div className="table-wrap">{apiKeys.length===0?<Empty text="No API keys."/>:<table><thead><tr><th>Name</th><th>Prefix</th><th>Plan</th><th>Last Used</th><th></th></tr></thead><tbody>
          {apiKeys.map(k=><tr key={k.id}><td>{k.name}</td><td className="mono">{k.key_prefix}…</td><td>{k.plan_name||'—'}</td><td style={{fontSize:12}}>{k.last_used_at||'never'}</td><td style={{display:'flex',gap:4}}><button className="btn btn-ghost btn-sm" onClick={()=>openUsage(k.id)}>Usage</button><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/api-keys/${k.id}`)}>Delete</button></td></tr>)}
        </tbody></table>}</div></div>
    </div>
    </>}

    {tab === 'dns' && <div className="card"><div className="card-header"><div className="card-title">DNS Records</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={()=>openNew('dns',{type:'A',ttl:3600})}>+ Record</button></div>
      <div className="table-wrap">{dns.length===0?<Empty text="No DNS records."/>:<table><thead><tr><th>Zone</th><th>Name</th><th>Type</th><th>Value</th><th>TTL</th><th></th></tr></thead><tbody>
        {dns.map(r=><tr key={r.id}><td className="mono">{r.zone}</td><td className="mono">{r.name}</td><td><Badge value={r.type} /></td><td className="mono">{r.value}</td><td>{r.ttl}</td><td style={{display:'flex',gap:4}}><button className="btn btn-ghost btn-sm" onClick={()=>openEdit('dns',r)}>Edit</button><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/dns/${r.id}`)}>Delete</button></td></tr>)}
      </tbody></table>}</div></div>}

    {tab === 'dhcp' && <div className="card"><div className="card-header"><div className="card-title">DHCP Leases</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={()=>{setForm({status:'active'}); setShow('dhcp');}}>+ Lease</button></div>
      <div className="table-wrap">{dhcp.length===0?<Empty text="No DHCP leases."/>:<table><thead><tr><th>IP</th><th>MAC</th><th>Hostname</th><th>Pool</th><th>Status</th><th></th></tr></thead><tbody>
        {dhcp.map(l=><tr key={l.id}><td className="mono">{l.ip_address}</td><td className="mono">{l.mac_address||'—'}</td><td>{l.hostname||'—'}</td><td>{l.pool_name||'—'}</td><td><Badge value={l.status} /></td><td><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/dhcp/${l.id}`)}>Delete</button></td></tr>)}
      </tbody></table>}</div></div>}

    {tab === 'shaping' && <div className="card"><div className="card-header"><div className="card-title">Bandwidth Shaping Rules</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={()=>openNew('shaping',{target_type:'plan',priority:5,active:true})}>+ Rule</button></div>
      <div className="table-wrap">{shaping.length===0?<Empty text="No shaping rules."/>:<table><thead><tr><th>Name</th><th>Target</th><th>Down/Up (kbps)</th><th>Burst</th><th>Priority</th><th>Active</th><th></th></tr></thead><tbody>
        {shaping.map(r=><tr key={r.id}><td>{r.name}</td><td>{r.target_type}{r.target_id?` #${r.target_id}`:''}</td><td className="mono">{r.download_kbps}/{r.upload_kbps}</td><td className="mono">{r.burst_kbps}</td><td>{r.priority}</td><td><Badge value={r.active?'Active':'Inactive'} /></td><td style={{display:'flex',gap:4}}><button className="btn btn-ghost btn-sm" onClick={()=>openEdit('shaping',r)}>Edit</button><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/shaping/${r.id}`)}>Delete</button></td></tr>)}
      </tbody></table>}</div></div>}

    {tab === 'tr069' && <div className="card"><div className="card-header"><div className="card-title">TR-069 Devices (ACS)</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={()=>{setForm({}); setShow('tr069');}}>+ Device</button></div>
      <div className="table-wrap">{tr069.length===0?<Empty text="No TR-069 devices."/>:<table><thead><tr><th>Serial</th><th>Manufacturer</th><th>Subscriber</th><th>Status</th><th>Last Inform</th><th></th></tr></thead><tbody>
        {tr069.map(d=><tr key={d.id}><td className="mono">{d.serial_number}</td><td>{d.manufacturer||'—'}</td><td>{d.full_name||'—'}</td><td><Badge value={d.status} /></td><td style={{fontSize:12}}>{d.last_inform_at||'—'}</td><td style={{display:'flex',gap:6}}><button className="btn btn-ghost btn-sm" onClick={async()=>{try{await api(`/ops/tr069/${d.id}/provision`,{method:'POST'}); toast('Provisioned'); load();}catch(e:any){toast(e.message,'error');}}}>Provision</button><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/tr069/${d.id}`)}>Delete</button></td></tr>)}
      </tbody></table>}</div></div>}

    {tab === 'email' && <div className="card"><div className="card-header"><div className="card-title">Email-to-Ticket Rules</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={()=>{setForm({default_category:'support',default_priority:'medium',active:true}); setShow('email');}}>+ Rule</button></div>
      <div className="table-wrap">{emailRules.length===0?<Empty text="No rules."/>:<table><thead><tr><th>Mailbox</th><th>Subject Match</th><th>Category</th><th>Priority</th><th>Active</th><th></th></tr></thead><tbody>
        {emailRules.map(r=><tr key={r.id}><td className="mono">{r.mailbox}</td><td>{r.match_subject||'(any)'}</td><td>{r.default_category}</td><td><Badge value={r.default_priority} /></td><td><Badge value={r.active?'Active':'Inactive'} /></td><td><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/email-ticket-rules/${r.id}`)}>Delete</button></td></tr>)}
      </tbody></table>}</div>
      <div style={{padding:12,borderTop:'1px solid var(--border)'}}><div style={{fontWeight:600,marginBottom:8}}>Test ingest (simulated mail webhook)</div>
        <div className="grid grid-3"><Field label="From"><input className="input" value={form.ingest_from||''} onChange={e=>setForm({...form,ingest_from:e.target.value})} /></Field><Field label="Subject"><input className="input" value={form.ingest_subject||''} onChange={e=>setForm({...form,ingest_subject:e.target.value})} /></Field><Field label="Body"><input className="input" value={form.ingest_body||''} onChange={e=>setForm({...form,ingest_body:e.target.value})} /></Field></div>
        <button className="btn" style={{marginTop:8}} onClick={async()=>{try{const r=await api<any>('/ops/email-ticket-rules/ingest',{method:'POST',body:{from:form.ingest_from,subject:form.ingest_subject,body:form.ingest_body}}); toast(`Ticket created: ${r.number}`); load();}catch(e:any){toast(e.message,'error');}}}>Create Ticket from Email</button>
      </div></div>}

    {tab === 'chatbot' && <div className="card"><div className="card-header"><div className="card-title">WhatsApp Chatbot Intents</div><div className="spacer" /><button className="btn btn-primary btn-sm" onClick={()=>{setForm({active:true}); setShow('intent');}}>+ Intent</button></div>
      <div className="table-wrap">{intents.length===0?<Empty text="No intents."/>:<table><thead><tr><th>Intent</th><th>Pattern</th><th>Response</th><th>Active</th><th></th></tr></thead><tbody>
        {intents.map(i=><tr key={i.id}><td><Badge value={i.intent} /></td><td className="mono" style={{fontSize:12}}>{i.pattern}</td><td style={{fontSize:12}}>{i.response}</td><td><Badge value={i.active?'Active':'Inactive'} /></td><td><button className="btn btn-ghost btn-sm" onClick={()=>del(`/ops/chatbot/intents/${i.id}`)}>Delete</button></td></tr>)}
      </tbody></table>}</div>
      <div style={{padding:12,borderTop:'1px solid var(--border)'}}><div style={{fontWeight:600,marginBottom:8}}>Test chatbot reply</div>
        <div style={{display:'flex',gap:8}}><input className="input" placeholder="Type a message..." value={form.chat_msg||''} onChange={e=>setForm({...form,chat_msg:e.target.value})} />
        <button className="btn" onClick={async()=>{try{const r=await api<any>('/ops/chatbot/reply',{method:'POST',body:{message:form.chat_msg||''}}); toast(`Reply: ${r.reply}`);}catch(e:any){toast(e.message,'error');}}}>Send</button></div></div></div>}

    {show==='rate' && <Modal title={editing ? 'Edit Rate Plan' : 'Create Rate Plan'} onClose={()=>{setShow(null);setEditing(null);}}><div className="grid grid-2">
      <Field label="Name"><input className="input" value={form.name||''} onChange={e=>setForm({...form,name:e.target.value})} /></Field>
      <Field label="Requests/min"><input className="input" type="number" value={form.rate_limit_per_min??120} onChange={e=>setForm({...form,rate_limit_per_min:+e.target.value})} /></Field>
      <Field label="Burst"><input className="input" type="number" value={form.burst_limit??60} onChange={e=>setForm({...form,burst_limit:+e.target.value})} /></Field>
      <Field label="Monthly quota"><input className="input" type="number" value={form.monthly_quota??100000} onChange={e=>setForm({...form,monthly_quota:+e.target.value})} /></Field>
    </div><div style={{marginTop:12}}><button className="btn btn-primary" onClick={()=>save('/ops/rate-plans',form)}>Create</button></div></Modal>}
    {show==='key' && <Modal title="Create API Key" onClose={()=>setShow(null)}><Field label="Name"><input className="input" value={form.name||''} onChange={e=>setForm({...form,name:e.target.value})} /></Field>
      <Field label="Rate Plan"><select className="input" value={form.rate_plan_id||''} onChange={e=>setForm({...form,rate_plan_id:e.target.value?+e.target.value:null})}><option value="">(none)</option>{ratePlans.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <div style={{marginTop:12}}><button className="btn btn-primary" onClick={async()=>{try{const r=await api<any>('/ops/api-keys',{method:'POST',body:form}); setNewKey(r.data?.key||null); toast('Key created'); setShow(null); setForm({}); load();}catch(e:any){toast(e.message,'error');}}}>Create</button></div></Modal>}
    {show==='dns' && <Modal title={editing ? 'Edit DNS Record' : 'Add DNS Record'} onClose={()=>{setShow(null);setEditing(null);}}><div className="grid grid-2">
      <Field label="Zone"><input className="input" value={form.zone||''} onChange={e=>setForm({...form,zone:e.target.value})} /></Field>
      <Field label="Name"><input className="input" value={form.name||''} onChange={e=>setForm({...form,name:e.target.value})} /></Field>
      <Field label="Type"><select className="input" value={form.type||'A'} onChange={e=>setForm({...form,type:e.target.value})}>{['A','AAAA','CNAME','MX','TXT','PTR','NS'].map(t=><option key={t}>{t}</option>)}</select></Field>
      <Field label="Value"><input className="input" value={form.value||''} onChange={e=>setForm({...form,value:e.target.value})} /></Field>
      <Field label="TTL"><input className="input" type="number" value={form.ttl??3600} onChange={e=>setForm({...form,ttl:+e.target.value})} /></Field>
    </div><div style={{marginTop:12}}><button className="btn btn-primary" onClick={()=>save('/ops/dns',form)}>Save</button></div></Modal>}
    {show==='dhcp' && <Modal title="Add DHCP Lease" onClose={()=>setShow(null)}><div className="grid grid-2">
      <Field label="IP Address"><input className="input" value={form.ip_address||''} onChange={e=>setForm({...form,ip_address:e.target.value})} /></Field>
      <Field label="MAC Address"><input className="input" value={form.mac_address||''} onChange={e=>setForm({...form,mac_address:e.target.value})} /></Field>
      <Field label="Hostname"><input className="input" value={form.hostname||''} onChange={e=>setForm({...form,hostname:e.target.value})} /></Field>
      <Field label="Status"><select className="input" value={form.status||'active'} onChange={e=>setForm({...form,status:e.target.value})}>{['active','reserved','expired'].map(s=><option key={s}>{s}</option>)}</select></Field>
    </div><div style={{marginTop:12}}><button className="btn btn-primary" onClick={()=>save('/ops/dhcp',form)}>Save</button></div></Modal>}
    {show==='shaping' && <Modal title={editing ? 'Edit Shaping Rule' : 'Add Shaping Rule'} onClose={()=>{setShow(null);setEditing(null);}}><div className="grid grid-2">
      <Field label="Name"><input className="input" value={form.name||''} onChange={e=>setForm({...form,name:e.target.value})} /></Field>
      <Field label="Target Type"><select className="input" value={form.target_type||'plan'} onChange={e=>setForm({...form,target_type:e.target.value})}>{['plan','subscriber','zone','global'].map(t=><option key={t}>{t}</option>)}</select></Field>
      <Field label="Download (kbps)"><input className="input" type="number" value={form.download_kbps??0} onChange={e=>setForm({...form,download_kbps:+e.target.value})} /></Field>
      <Field label="Upload (kbps)"><input className="input" type="number" value={form.upload_kbps??0} onChange={e=>setForm({...form,upload_kbps:+e.target.value})} /></Field>
      <Field label="Burst (kbps)"><input className="input" type="number" value={form.burst_kbps??0} onChange={e=>setForm({...form,burst_kbps:+e.target.value})} /></Field>
      <Field label="Priority"><input className="input" type="number" value={form.priority??5} onChange={e=>setForm({...form,priority:+e.target.value})} /></Field>
    </div><div style={{marginTop:12}}><button className="btn btn-primary" onClick={()=>save('/ops/shaping',form)}>Save</button></div></Modal>}
    {show==='tr069' && <Modal title="Add TR-069 Device" onClose={()=>setShow(null)}><div className="grid grid-2">
      <Field label="Serial Number"><input className="input" value={form.serial_number||''} onChange={e=>setForm({...form,serial_number:e.target.value})} /></Field>
      <Field label="Manufacturer"><input className="input" value={form.manufacturer||''} onChange={e=>setForm({...form,manufacturer:e.target.value})} /></Field>
      <Field label="OUI"><input className="input" value={form.oui||''} onChange={e=>setForm({...form,oui:e.target.value})} /></Field>
      <Field label="Product Class"><input className="input" value={form.product_class||''} onChange={e=>setForm({...form,product_class:e.target.value})} /></Field>
    </div><div style={{marginTop:12}}><button className="btn btn-primary" onClick={()=>save('/ops/tr069',form)}>Save</button></div></Modal>}
    {show==='email' && <Modal title="Email-to-Ticket Rule" onClose={()=>setShow(null)}><div className="grid grid-2">
      <Field label="Mailbox"><input className="input" value={form.mailbox||''} onChange={e=>setForm({...form,mailbox:e.target.value})} /></Field>
      <Field label="Subject contains"><input className="input" value={form.match_subject||''} onChange={e=>setForm({...form,match_subject:e.target.value})} /></Field>
      <Field label="Category"><select className="input" value={form.default_category||'support'} onChange={e=>setForm({...form,default_category:e.target.value})}>{['support','billing','network','sales','other'].map(c=><option key={c}>{c}</option>)}</select></Field>
      <Field label="Priority"><select className="input" value={form.default_priority||'medium'} onChange={e=>setForm({...form,default_priority:e.target.value})}>{['low','medium','high','urgent'].map(p=><option key={p}>{p}</option>)}</select></Field>
    </div><div style={{marginTop:12}}><button className="btn btn-primary" onClick={()=>save('/ops/email-ticket-rules',form)}>Save</button></div></Modal>}
    {keyUsage && <Modal title={`API Key Usage — ${keyUsage.key?.name || ''}`} onClose={()=>setKeyUsage(null)}>
      <div className="cell-sub" style={{ marginBottom: 10 }}>Last {keyUsage.period_days} days · {keyUsage.summary?.period_requests ?? 0} requests · {keyUsage.summary?.period_errors ?? 0} errors · avg {keyUsage.summary?.avg_latency_ms ?? 0} ms · quota {keyUsage.summary?.monthly_quota ?? 'unlimited'}/mo · month {keyUsage.summary?.month_requests ?? 0}</div>
      <div className="table-wrap"><table><thead><tr><th>When</th><th>Method</th><th>Path</th><th>Status</th><th className="text-right">ms</th></tr></thead>
        <tbody>{(keyUsage.recent || []).map((r: any, i: number) => <tr key={i}><td className="cell-sub">{r.created_at}</td><td className="mono">{r.method}</td><td className="mono">{r.path}</td><td>{r.status_code}</td><td className="text-right tabular">{r.latency_ms}</td></tr>)}
        {!(keyUsage.recent || []).length && <tr><td colSpan={5}><Empty text="No usage recorded yet" /></td></tr>}</tbody></table></div>
    </Modal>}
    {show==='intent' && <Modal title="Chatbot Intent" onClose={()=>setShow(null)}><div className="grid grid-1">
      <Field label="Intent name"><input className="input" value={form.intent||''} onChange={e=>setForm({...form,intent:e.target.value})} /></Field>
      <Field label="Pattern (pipe separated keywords)"><input className="input" value={form.pattern||''} onChange={e=>setForm({...form,pattern:e.target.value})} /></Field>
      <Field label="Response"><textarea className="input" rows={3} value={form.response||''} onChange={e=>setForm({...form,response:e.target.value})} /></Field>
    </div><div style={{marginTop:12}}><button className="btn btn-primary" onClick={()=>save('/ops/chatbot/intents',form)}>Save</button></div></Modal>}
  </>;
}
