import React, { useEffect, useState } from 'react';
import { api, getToken, setPortalToken, setToken } from './api';
import type { User } from './types';
import { Layout } from './components/Layout';
import { ToastProvider } from './components/ui';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Subscribers from './pages/Subscribers';
import SubscriberDetail from './pages/SubscriberDetail';
import Plans from './pages/Plans';
import Billing from './pages/Billing';
import Network from './pages/Network';
import Tickets from './pages/Tickets';
import Reports from './pages/Reports';
import Settings from './pages/Settings';
import Portal from './pages/Portal';
import Inventory from './pages/Inventory';
import Events from './pages/Events';
import Notifications from './pages/Notifications';
import Vouchers from './pages/Vouchers';
import Quotas from './pages/Quotas';
import IPAM from './pages/IPAM';
import Announcements from './pages/Announcements';
import MikroTik from './pages/MikroTik';
import OLT from './pages/OLT';
import NetworkMonitor from './pages/NetworkMonitor';
import EnterpriseBilling from './pages/EnterpriseBilling';
import Security from './pages/Security';
import Anomaly from './pages/Anomaly';
import SLA from './pages/SLA';
import Ops from './pages/Ops';
import AI from './pages/AI';
import KnowledgeBase from './pages/KnowledgeBase';
import WarehouseDashboard from './pages/warehouse/WarehouseDashboard';
import Warehouses from './pages/warehouse/Warehouses';
import WarehouseStock from './pages/warehouse/WarehouseStock';
import WarehouseItems from './pages/warehouse/WarehouseItems';
import StockTransfers from './pages/warehouse/StockTransfers';
import Suppliers from './pages/warehouse/Suppliers';
import PurchaseOrders from './pages/warehouse/PurchaseOrders';
import GoodsReceived from './pages/warehouse/GoodsReceived';
import SupplierPayments from './pages/warehouse/SupplierPayments';
import PurchaseReturns from './pages/warehouse/PurchaseReturns';
import EquipmentAssignments from './pages/warehouse/EquipmentAssignments';
import InventoryAlerts from './pages/warehouse/InventoryAlerts';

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
  if (route === 'portal') return <ToastProvider><Portal onExit={exitPortal} /></ToastProvider>;
  if (!user) return <ToastProvider><Login onLogin={(u) => { setUser(u); navigate('dashboard'); }} /></ToastProvider>;

  const renderPage = () => {
    if (route.startsWith('subscriber:')) {
      const id = Number(route.split(':')[1]);
      return <SubscriberDetail key={id} id={id} navigate={navigate} />;
    }
    switch (route) {
      case 'dashboard': return <Dashboard navigate={navigate} />;
      case 'subscribers': return <Subscribers navigate={navigate} />;
      case 'plans': return <Plans />;
      case 'invoices': return <Billing mode="invoices" navigate={navigate} />;
      case 'payments': return <Billing mode="payments" navigate={navigate} />;
      case 'billing': return <Billing mode="billing" navigate={navigate} />;
      case 'nas': return <Network mode="nas" />;
      case 'sessions': return <Network mode="sessions" />;
      case 'radius': return <Network mode="radius" />;
      case 'tickets': return <Tickets />;
      case 'reports': return <Reports />;
      case 'inventory': return <Inventory />;
      case 'events': return <Events />;
      case 'notifications': return <Notifications />;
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
      {renderPage()}
    </Layout>
  </ToastProvider>;
}
