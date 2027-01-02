import React, { useState, useRef } from 'react';
import {
  Activity, ArrowRightLeft, BarChart3, Bell, BellRing, BookOpen, Bot, Boxes, Building2, CreditCard, FileText,
  Gauge, LayoutDashboard, LogOut, Megaphone, Menu, Moon, Network, PackageCheck, Radio, RotateCcw, Search,
  Settings, ShieldCheck, ShieldAlert, ShoppingCart, Sun, Ticket, Truck, Users, Wifi, Wrench, X, Zap,
} from 'lucide-react';
import type { User } from '../types';
import { api } from '../api';

const NAV = [
  { section: 'Overview', items: [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'reports', label: 'Reports', icon: BarChart3 },
  ]},
  { section: 'Customers', items: [
    { id: 'subscribers', label: 'Subscribers', icon: Users },
    { id: 'plans', label: 'Service Plans', icon: Zap },
    { id: 'inventory', label: 'Inventory & CPE', icon: Boxes },
    { id: 'tickets', label: 'Support Tickets', icon: Ticket },
    { id: 'portal', label: 'Customer Portal', icon: Users },
    { id: 'announcements', label: 'Broadcasts', icon: Megaphone },
  ]},
  { section: 'Finance', items: [
    { id: 'invoices', label: 'Invoices', icon: FileText },
    { id: 'payments', label: 'Payments', icon: CreditCard },
    { id: 'billing', label: 'Billing & Aging', icon: Activity },
    { id: 'notifications', label: 'Collections & Alerts', icon: Bell },
  ]},
  { section: 'Network', items: [
    { id: 'nas', label: 'NAS Devices', icon: Radio },
    { id: 'sessions', label: 'Live Sessions', icon: Wifi },
    { id: 'radius', label: 'RADIUS Config', icon: Settings },
    { id: 'events', label: 'Status & Maintenance', icon: Activity },
    { id: 'vouchers', label: 'Hotspot Vouchers', icon: Ticket },
    { id: 'quotas', label: 'Usage Quotas (FUP)', icon: Gauge },
    { id: 'ipam', label: 'IP Address Management', icon: Network },
  ]},
  { section: 'Administration', items: [
    { id: 'settings', label: 'Settings & Staff', icon: Settings },
  ]},
  { section: 'Warehouse', items: [
    { id: 'warehouse-dashboard', label: 'Inventory Dashboard', icon: LayoutDashboard },
    { id: 'warehouses', label: 'Warehouses', icon: Building2 },
    { id: 'warehouse-stock', label: 'Warehouse Stock', icon: Boxes },
    { id: 'inventory-catalog', label: 'Inventory Catalog', icon: Boxes },
    { id: 'stock-transfers', label: 'Stock Transfers', icon: ArrowRightLeft },
    { id: 'suppliers', label: 'Suppliers', icon: Truck },
    { id: 'purchase-orders', label: 'Purchase Orders', icon: ShoppingCart },
    { id: 'goods-received', label: 'Goods Received', icon: PackageCheck },
    { id: 'supplier-payments', label: 'Supplier Payments', icon: CreditCard },
    { id: 'purchase-returns', label: 'Purchase Returns', icon: RotateCcw },
    { id: 'equipment-assignments', label: 'Equipment Assignments', icon: Wrench },
    { id: 'inventory-alerts', label: 'Alerts & Reports', icon: BellRing },
  ]},
  { section: 'Enterprise', items: [
    { id: 'mikrotik', label: 'MikroTik Automation', icon: Network },
    { id: 'olt', label: 'OLT & ONU Management', icon: Wifi },
    { id: 'network-monitor', label: 'Network Monitoring', icon: Activity },
    { id: 'enterprise-billing', label: 'Enterprise Billing', icon: CreditCard },
    { id: 'security', label: 'Security & 2FA', icon: ShieldCheck },
    { id: 'anomaly', label: 'AI Anomaly Detection', icon: ShieldAlert },
    { id: 'ai', label: 'AI Agents & Forecasts', icon: Bot },
    { id: 'kb', label: 'Knowledge Base', icon: BookOpen },
    { id: 'sla', label: 'SLA Management', icon: ShieldCheck },
    { id: 'ops', label: 'Ops & Integrations', icon: Settings },
  ]},
];

export const PAGE_TITLES: Record<string, { title: string; sub: string }> = {
  dashboard: { title: 'Dashboard', sub: 'Real-time overview of your ISP operations' },
  subscribers: { title: 'Subscribers', sub: 'Customer accounts, connections and balances' },
  plans: { title: 'Service Plans', sub: 'Bandwidth profiles, pricing and VLAN assignments' },
  invoices: { title: 'Invoices', sub: 'Billing statements, tax and payment status' },
  payments: { title: 'Payments', sub: 'Recorded collections and payment methods' },
  billing: { title: 'Billing & Collections', sub: 'Run billing cycles and track receivables aging' },
  nas: { title: 'NAS Devices', sub: 'BRAS, OLT and edge access equipment' },
  sessions: { title: 'Live Sessions', sub: 'RADIUS authentication and accounting sessions' },
  radius: { title: 'RADIUS Configuration', sub: 'Export FreeRADIUS clients and subscriber credentials' },
  tickets: { title: 'Support Tickets', sub: 'Incident tracking and customer support queue' },
  reports: { title: 'Reports', sub: 'Revenue, subscriber growth and bandwidth analytics' },
  inventory: { title: 'Inventory & CPE', sub: 'Stock catalog and customer equipment assignments' },
  events: { title: 'Status & Maintenance', sub: 'Outages, incidents and scheduled network work' },
  notifications: { title: 'Collections & Alerts', sub: 'Automated dunning rules and customer notifications' },
  vouchers: { title: 'Hotspot Vouchers', sub: 'Time-limited RADIUS access codes' },
  quotas: { title: 'Usage Quotas (FUP)', sub: 'Monthly data caps, warnings and RADIUS throttling' },
  ipam: { title: 'IP Address Management', sub: 'Subnet pools, allocations and Framed-IP assignments' },
  announcements: { title: 'Bulk Announcements', sub: 'Targeted customer broadcasts' },
  portal: { title: 'Customer Portal', sub: 'Subscriber self-service center' },
  settings: { title: 'Settings & Staff', sub: 'Organization, RADIUS server, users and backups' },
  mikrotik: { title: 'MikroTik Automation', sub: 'RouterOS PPPoE provisioning, queues, backups' },
  olt: { title: 'OLT & ONU Management', sub: 'Huawei, ZTE and VSOL fiber OLT devices' },
  'network-monitor': { title: 'Network Monitoring', sub: 'Probes, latency, loss, outages and topology' },
  'enterprise-billing': { title: 'Enterprise Billing', sub: 'Multi-currency revenue, expenses, P&L' },
  security: { title: 'Security & 2FA', sub: 'TOTP, sessions, login history, IP allowlist' },
  anomaly: { title: 'AI Anomaly Detection', sub: 'Statistical bandwidth anomaly detection and fraud alerts' },
  sla: { title: 'SLA Management', sub: 'Uptime guarantees, breach detection and service credits' },
  ops: { title: 'Ops & Integrations', sub: 'DNS/DHCP, shaping, TR-069, API plans, email-to-ticket, chatbot' },
  ai: { title: 'AI Intelligence', sub: 'Eight operational agents, forecasting, budgets and audit history' },
  kb: { title: 'Knowledge Base', sub: 'SOPs, troubleshooting guides and customer-facing help articles' },
  'warehouse-dashboard': { title: 'Inventory Dashboard', sub: 'Multi-warehouse valuation, stock health and activity' },
  warehouses: { title: 'Warehouses', sub: 'Branches, stock locations, managers and staff access' },
  'warehouse-stock': { title: 'Warehouse Stock', sub: 'Live per-warehouse quantities, receiving, issuing and adjustments' },
  'inventory-catalog': { title: 'Inventory Catalog', sub: 'Items, categories, serialization and reorder thresholds' },
  'stock-transfers': { title: 'Stock Transfers', sub: 'Inter-warehouse transfers with approvals and partial receiving' },
  suppliers: { title: 'Suppliers', sub: 'Vendor directory, terms and payables' },
  'purchase-orders': { title: 'Purchase Orders', sub: 'Procurement workflow and goods receiving' },
  'goods-received': { title: 'Goods Received', sub: 'GRNs, serials, batches and warranty records' },
  'supplier-payments': { title: 'Supplier Payments', sub: 'Outgoing payments and PO allocations' },
  'purchase-returns': { title: 'Purchase Returns', sub: 'Returns to suppliers and stock deductions' },
  'equipment-assignments': { title: 'Equipment Assignments', sub: 'CPE assigned to subscribers, returns and replacements' },
  'inventory-alerts': { title: 'Inventory Alerts & Reports', sub: 'Stock alerts, valuation reports and serial registry' },
};

export function Layout({ user, route, navigate, onLogout, children }: {
  user: User; route: string; navigate: (r: string) => void; onLogout: () => void; children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('isp_theme') === 'dark');
  const [q, setQ] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [groups, setGroups] = useState<Array<{ type: string; label: string; route: string; items: Array<{ id: number; title: string; subtitle: string; route: string }> }>>([]);
  const [searchError, setSearchError] = useState('');
  const searchRef = useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setSearchOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, []);

  React.useEffect(() => {
    const term = q.trim();
    if (!searchOpen || term.length < 2) { setGroups([]); setSearchError(''); return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true); setSearchError('');
      try {
        const r = await api<any>(`/search?q=${encodeURIComponent(term)}`);
        if (!cancelled) setGroups(r.groups || []);
      } catch (e: any) {
        if (!cancelled) { setGroups([]); setSearchError(e.message || 'Search failed'); }
      } finally { if (!cancelled) setSearching(false); }
    }, 220);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [q, searchOpen]);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    localStorage.setItem('isp_theme', next ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', next ? 'dark' : 'light');
  };
  React.useEffect(() => {
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const go = (r: string) => { navigate(r); setMobileOpen(false); };
  const meta = PAGE_TITLES[route] || PAGE_TITLES.dashboard;

  return <div className="app-shell">
    {mobileOpen && <div className="overlay" style={{ zIndex: 35 }} onClick={() => setMobileOpen(false)} />}
    <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
      <div className="sidebar-brand">
        <div className="brand-mark"><Wifi size={20} /></div>
        <div>
          <div className="brand-name">ISP Suite</div>
          <div className="brand-sub">Operations Platform v1.0</div>
        </div>
        <button className="icon-btn" style={{ display: mobileOpen ? 'grid' : 'none', marginLeft: 'auto', background: 'transparent', borderColor: 'transparent', color: '#fff' }} onClick={() => setMobileOpen(false)}><X size={16} /></button>
      </div>
      <nav className="sidebar-nav">
        {NAV.map((group) => <div key={group.section}>
          <div className="nav-label">{group.section}</div>
          {group.items.map(({ id, label, icon: Icon }) => <button
            key={id} className={`nav-item ${route === id ? 'active' : ''}`} onClick={() => go(id)}>
            <Icon size={17} /><span>{label}</span>
          </button>)}
        </div>)}
      </nav>
      <div className="sidebar-footer">
        <div className="sidebar-user">
          <div className="avatar">{user.full_name.split(' ').map((s) => s[0]).slice(0, 2).join('').toUpperCase()}</div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 650, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{user.full_name}</div>
            <div style={{ fontSize: 11, color: 'var(--sidebar-text)', textTransform: 'capitalize' }}>{user.role} · @{user.username}</div>
          </div>
          <button className="icon-btn" style={{ background: 'transparent', borderColor: 'transparent', color: '#94a3b8' }} title="Sign out" onClick={onLogout}><LogOut size={16} /></button>
        </div>
      </div>
    </aside>
    <div className="main-area">
      <header className="topbar">
        <button className="icon-btn" style={{ display: window.innerWidth <= 800 ? 'grid' : 'none' }} onClick={() => setMobileOpen(true)}><Menu size={18} /></button>
        <div>
          <div className="topbar-title">{meta.title}</div>
          <div className="topbar-sub">{meta.sub}</div>
        </div>
        <div className="topbar-actions">
          <div ref={searchRef} style={{ position: 'relative', width: 260 }}>
            <Search size={15} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)' }} />
            <input
              aria-label="Global search"
              style={{ paddingLeft: 32, height: 36 }}
              placeholder="Search subscribers, invoices, tickets…"
              value={q}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => { setQ(e.target.value); setSearchOpen(true); }}
              onKeyDown={(e) => { if (e.key === 'Escape') { setSearchOpen(false); setQ(''); } }}
            />
            {searchOpen && q.trim().length >= 2 && <div className="card" style={{
              position: 'absolute', top: 42, right: 0, width: 380, maxHeight: 440, overflowY: 'auto', zIndex: 60,
              boxShadow: '0 12px 32px rgba(15,23,42,0.18)', padding: 8,
            }}>
              {searching && <div className="cell-sub" style={{ padding: 10 }}>Searching…</div>}
              {!searching && searchError && <div className="cell-sub" style={{ padding: 10, color: 'var(--danger)' }}>{searchError}</div>}
              {!searching && !searchError && groups.length === 0 && <div className="cell-sub" style={{ padding: 10 }}>No matches found</div>}
              {!searching && groups.map((g) => <div key={g.type} style={{ marginBottom: 6 }}>
                <div className="nav-label" style={{ padding: '6px 8px' }}>{g.label}</div>
                {g.items.map((it) => <button key={`${g.type}-${it.id}`} onClick={() => { go(it.route); setSearchOpen(false); setQ(''); }}
                  style={{ display: 'block', width: '100%', textAlign: 'left', border: 0, background: 'transparent', padding: '7px 8px', cursor: 'pointer', borderRadius: 7 }}>
                  <div className="cell-strong" style={{ fontSize: 13 }}>{it.title}</div>
                  <div className="cell-sub" style={{ fontSize: 11.5 }}>{it.subtitle}</div>
                </button>)}
              </div>)}
            </div>}
          </div>
          <button className="btn btn-sm" onClick={() => go('portal')}>Customer Portal →</button>
          <button className="icon-btn" onClick={toggleTheme} title={dark ? 'Light mode' : 'Dark mode'}>
            {dark ? <Sun size={17} /> : <Moon size={17} />}
          </button>
        </div>
      </header>
      <main className="content">{children}</main>
    </div>
  </div>;
}
