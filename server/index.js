import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROOT_DIR, isEmpty, db, now } from './db.js';
import { HttpError } from './lib/http.js';
import { authRequired } from './auth.js';
import { securityHeaders, apiRateLimit } from './services/security.js';
import { tenantMiddleware } from './services/tenancy.js';
import { RadiusServer } from './services/radius.js';
import { seedDatabase } from './seed.js';

import { authRouter } from './routes/auth.js';
import { dashboardRouter } from './routes/dashboard.js';
import { subscribersRouter } from './routes/subscribers.js';
import { plansRouter } from './routes/plans.js';
import { billingRouter } from './routes/billing.js';
import { networkRouter } from './routes/network.js';
import { ticketsRouter } from './routes/tickets.js';
import { reportsRouter } from './routes/reports.js';
import { settingsRouter } from './routes/settings.js';
import { portalRouter } from './routes/portal.js';
import { inventoryRouter } from './routes/inventory.js';
import { eventsRouter, publicStatusRouter } from './routes/events.js';
import { dunningRouter } from './routes/dunning.js';
import { vouchersRouter } from './routes/vouchers.js';
import { quotasRouter } from './routes/quotas.js';
import { ipamRouter } from './routes/ipam.js';
import { announcementsRouter } from './routes/announcements.js';
import { anomalyRouter } from './routes/anomaly.js';
import { mobileRouter } from './routes/mobile.js';
import { slaRouter } from './routes/sla.js';
import { securityRouter, passwordResetRouter } from './routes/security.js';
import { mikrotikRouter } from './routes/mikrotik.js';
import { oltRouter } from './routes/olt.js';
import { monitoringRouter } from './routes/monitoring.js';
import { gatewayRouter, gatewayWebhookRouter } from './routes/payments-gateway.js';
import { financeRouter } from './routes/finance.js';
import { saasRouter } from './routes/saas.js';
import { communicationsRouter } from './routes/communications.js';
import { opsRouter } from './routes/ops.js';
import { warehouseRouter } from './routes/warehouse.js';
import { warehouseStockRouter } from './routes/warehouse-stock.js';
import { warehouseTransfersRouter } from './routes/warehouse-transfers.js';
import { warehouseProcurementRouter } from './routes/warehouse-procurement.js';
import { startMonitorLoop, stopMonitorLoop } from './services/monitoring.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(ROOT_DIR, 'dist');

export function createApp(radiusEvents = []) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(apiRateLimit);
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.get('/api/health', (_req, res) => res.json({
    ok: true, name: 'ISP Suite', version: '1.0.0', time: now(),
    radius_events: radiusEvents.length,
  }));
  app.use('/api/auth', authRouter);
  app.use('/api/public', publicStatusRouter);
  app.use('/api/gateways', gatewayWebhookRouter);
  app.use('/api/portal', portalRouter);
  app.use('/api/mobile', mobileRouter);
  // Public password reset (no session required)
  app.use('/api', passwordResetRouter);

  // Everything below requires a valid staff session and tenant context
  app.use('/api', authRequired);
  app.use('/api', tenantMiddleware);
  app.use('/api', securityRouter);
  app.get('/api/network/radius/events', (_req, res) => res.json({ data: radiusEvents.slice(-60).reverse() }));
  app.use('/api/dashboard', dashboardRouter);
  app.use('/api/subscribers', subscribersRouter);
  app.use('/api/plans', plansRouter);
  app.use('/api', billingRouter);
  app.use('/api/network/events', eventsRouter);
  app.use('/api/network', networkRouter);
  app.use('/api/tickets', ticketsRouter);
  app.use('/api/reports', reportsRouter);
  app.use('/api', settingsRouter);
  app.use('/api/inventory', inventoryRouter);
  app.use('/api/warehouse', warehouseRouter);
  app.use('/api/warehouse', warehouseStockRouter);
  app.use('/api/warehouse', warehouseTransfersRouter);
  app.use('/api/warehouse', warehouseProcurementRouter);
  app.use('/api', dunningRouter);
  app.use('/api/vouchers', vouchersRouter);
  app.use('/api/quotas', quotasRouter);
  app.use('/api/ipam', ipamRouter);
  app.use('/api/announcements', announcementsRouter);
  app.use('/api/anomaly', anomalyRouter);
  app.use('/api/sla', slaRouter);
  app.use('/api/mikrotik', mikrotikRouter);
  app.use('/api/olt', oltRouter);
  app.use('/api/monitor', monitoringRouter);
  app.use('/api', gatewayRouter);
  app.use('/api', financeRouter);
  app.use('/api/saas', saasRouter);
  app.use('/api/communications', communicationsRouter);
  app.use('/api/ops', opsRouter);

  app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found' }));

  if (fs.existsSync(DIST_DIR)) {
    app.use(express.static(DIST_DIR));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !req.path.startsWith('/api')) {
        return res.sendFile(path.join(DIST_DIR, 'index.html'));
      }
      next();
    });
  }

  app.use((err, _req, res, _next) => {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, details: err.details });
    }
    if (err?.message === 'UNAUTHORIZED') return res.status(401).json({ error: 'Authentication required' });
    if (err?.message === 'PORTAL_UNAUTHORIZED') return res.status(401).json({ error: 'Portal session expired — please sign in again' });
    if (err?.message === 'FORBIDDEN') return res.status(403).json({ error: 'Insufficient permissions' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large' });
    if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'Malformed JSON body' });
    console.error('[api]', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  if (isEmpty()) {
    const result = seedDatabase();
    console.log('[seed] Demo data created:', result);
  }
  const radiusEvents = [];
  const radius = new RadiusServer({
    onEvent: (e) => {
      radiusEvents.push({ ...e, at: now() });
      if (radiusEvents.length > 200) radiusEvents.shift();
    },
  });
  radius.start();
  startMonitorLoop();

  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const server = createApp(radiusEvents).listen(port, host, () => {
    console.log(`[isp-suite] http://localhost:${port}`);
    console.log('[isp-suite] Default login: admin / admin123');
  });

  const shutdown = () => {
    stopMonitorLoop();
    radius.stop();
    server.close(() => { try { db.close(); } catch {} process.exit(0); });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
