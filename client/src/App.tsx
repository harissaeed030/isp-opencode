import React, { Suspense, lazy, useEffect, useState } from 'react';
import { api, getToken, setPortalToken, setToken } from './api';
import type { User } from './types';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/ui';
import Login from './pages/Login';

// Route-level code splitting keeps the initial bundle small; each page is loaded on demand.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Subscribers = lazy(() => import('./pages/Subscribers'));
const SubscriberDetail = lazy(() => import('./pages/SubscriberDetail'));
const Plans = lazy(() => import('./pages/Plans'));
const Billing = lazy(() => import('./pages/Billing'));
const Network = lazy(() => import('./pages/Network'));
const Tickets = lazy(() => import('./pages/Tickets'));
const Reports = lazy(() => import('./pages/Reports'));
const Settings = lazy(() => import('./pages/Settings'));
const Portal = lazy(() => import('./pages/Portal'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Events = lazy(() => import('./pages/Events'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Vouchers = lazy(() => import('./pages/Vouchers'));
const Quotas = lazy(() => import('./pages/Quotas'));
const IPAM = lazy(() => import('./pages/IPAM'));
const Announcements = lazy(() => import('./pages/Announcements'));
const MikroTik = lazy(() => import('./pages/MikroTik'));
const OLT = lazy(() => import('./pages/OLT'));
const NetworkMonitor = lazy(() => import('./pages/NetworkMonitor'));
const EnterpriseBilling = lazy(() => import('./pages/EnterpriseBilling'));
const Security = lazy(() => import('./pages/Security'));
const Anomaly = lazy(() => import('./pages/Anomaly'));
const SLA = lazy(() => import('./pages/SLA'));
const Ops = lazy(() => import('./pages/Ops'));
const AI = lazy(() => import('./pages/AI'));
const KnowledgeBase = lazy(() => import('./pages/KnowledgeBase'));
const WarehouseDashboard = lazy(() => import('./pages/warehouse/WarehouseDashboard'));
const Warehouses = lazy(() => import('./pages/warehouse/Warehouses'));
const WarehouseStock = lazy(() => import('./pages/warehouse/WarehouseStock'));
const WarehouseItems = lazy(() => import('./pages/warehouse/WarehouseItems'));
const StockTransfers = lazy(() => import('./pages/warehouse/StockTransfers'));
const Suppliers = lazy(() => import('./pages/warehouse/Suppliers'));
const PurchaseOrders = lazy(() => import('./pages/warehouse/PurchaseOrders'));
const GoodsReceived = lazy(() => import('./pages/warehouse/GoodsReceived'));
const SupplierPayments = lazy(() => import('./pages/warehouse/SupplierPayments'));
const PurchaseReturns = lazy(() => import('./pages/warehouse/PurchaseReturns'));
const EquipmentAssignments = lazy(() => import('./pages/warehouse/EquipmentAssignments'));
const InventoryAlerts = lazy(() => import('./pages/warehouse/InventoryAlerts'));

function parseHash(): string {
  const raw = window.location.hash.replace(/^#\/?/, '');
  return raw || 'dashboard';
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [route, setRoute] = useState(parseHash());

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    const onUnauthorized = () => setUser(null);
    window.addEventListener('hashchange', onHash);
    window.addEventListener('isp:unauthorized', onUnauthorized);
    if (getToken()) {
      api<{ user: User }>('/auth/me').then((r) => setUser(r.user)).catch(() => setToken(null))
        .finally(() => setBooting(false));
    } else setBooting(false);
    return () => {
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('isp:unauthorized', onUnauthorized);
    };
  }, []);

  const navigate = (r: string) => {
    window.location.hash = `/${r}`;
    setRoute(r);
    window.scrollTo({ top: 0 });
  };

  const logout = async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch {}
    setToken(null);
    setUser(null);
    navigate('dashboard');
  };

  if (booting) return <div className="login-page" style={{ placeItems: 'center' }}><div className="card empty">Loading ISP Suite…</div></div>;
  const exitPortal = () => { setPortalToken(null); navigate('dashboard'); };
  if (route === 'portal') return <ToastProvider><Suspense fallback={<div className="login-page" style={{ placeItems: 'center' }}><div className="card empty">Loading portal…</div></div>}><Portal onExit={exitPortal} /></Suspense></ToastProvider>;
  if (!user) return <ToastProvider><Login onLogin={(u) => { setUser(u); navigate('dashboard'); }} /></ToastProvider>;

  const renderPage = () => {
    if (route.startsWith('subscriber:')) {
      const id = Number(route.split(':')[1]);
      return <SubscriberDetail key={id} id={id} navigate={navigate} user={user} />;
    }
    switch (route) {
      case 'dashboard': return <Dashboard navigate={navigate} />;
      case 'subscribers': return <Subscribers navigate={navigate} />;
      case 'plans': return <Plans />;
      case 'invoices': return <Billing mode="invoices" navigate={navigate} />;
      case 'payments': return <Billing mode="payments" navigate={navigate} />;
      case 'billing': return <Billing mode="billing" navigate={navigate} />;
      case 'nas': return <Network mode="nas" user={user} />;
      case 'sessions': return <Network mode="sessions" />;
      case 'radius': return <Network mode="radius" user={user} />;
      case 'tickets': return <Tickets />;
      case 'reports': return <Reports />;
      case 'inventory': return <Inventory />;
      case 'events': return <Events />;
      case 'notifications': return <Notifications user={user} />;
      case 'vouchers': return <Vouchers />;
      case 'quotas': return <Quotas />;
      case 'ipam': return <IPAM />;
      case 'announcements': return <Announcements />;
      case 'mikrotik': return <MikroTik />;
      case 'olt': return <OLT />;
      case 'network-monitor': return <NetworkMonitor />;
      case 'enterprise-billing': return <EnterpriseBilling />;
      case 'security': return <Security user={user} />;
      case 'anomaly': return <Anomaly />;
      case 'sla': return <SLA />;
    case 'ops': return <Ops />;
      case 'ai': return <AI />;
      case 'kb': return <KnowledgeBase />;
      case 'warehouse-dashboard': return <WarehouseDashboard navigate={navigate} />;
      case 'warehouses': return <Warehouses />;
      case 'warehouse-stock': return <WarehouseStock />;
      case 'inventory-catalog': return <WarehouseItems />;
      case 'stock-transfers': return <StockTransfers />;
      case 'suppliers': return <Suppliers />;
      case 'purchase-orders': return <PurchaseOrders />;
      case 'goods-received': return <GoodsReceived />;
      case 'supplier-payments': return <SupplierPayments />;
      case 'purchase-returns': return <PurchaseReturns />;
      case 'equipment-assignments': return <EquipmentAssignments />;
      case 'inventory-alerts': return <InventoryAlerts />;
      case 'settings': return <Settings user={user} />;
      default: return <Dashboard navigate={navigate} />;
    }
  };

  return <ToastProvider>
    <Layout user={user} route={route.startsWith('subscriber:') ? 'subscribers' : route} navigate={navigate} onLogout={logout}>
      <Suspense fallback={<div className="card empty" style={{ margin: 24 }}>Loading module…</div>}>
        {renderPage()}
      </Suspense>
    </Layout>
  </ToastProvider>;
}
