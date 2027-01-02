# Phase 14.5 — Enterprise Multi-Warehouse Inventory Management

This document describes the multi-warehouse inventory, procurement, transfer and equipment-assignment subsystem added in Phase 14.5. It is additive and backward compatible: existing `/api/inventory/*` consumers and the legacy Inventory & CPE page continue to work and are now backed by the same per-warehouse stock ledger.

## Scope

- Multiple warehouses per tenant (main, branch, regional, transit, returns, virtual) with managers and staff assignments.
- Per-warehouse stock buckets: on-hand, reserved, damaged, defective, in-transit, and moving-average cost.
- Immutable stock movement ledger; stock history and cost snapshots cannot be edited or deleted.
- Serialized inventory tracking with global-per-tenant serial uniqueness, warranty expiry and full assignment history.
- Stock transfers between warehouses with approval, partial dispatch, partial receiving, transit damage and cancellation.
- Suppliers, purchase orders, goods received notes (GRN), supplier payments and purchase returns.
- Subscriber equipment assignment, return with condition handling, and replacement with serial history.
- Stock, purchase-order overdue and warranty alerts, delivered through the existing communications/notification pipeline.
- Dashboard, valuation, low-stock and movement reports plus CSV exports.
- Twelve React pages under the **Warehouse** sidebar group.

## Architecture

| Layer | Files |
|---|---|
| Migration | `server/migrations.js` (migration v11, `multi_warehouse_inventory`) |
| Domain service | `server/services/warehouse.js` |
| Warehouses / users / categories / items | `server/routes/warehouse.js` |
| Stock, serials, alerts, dashboard, reports | `server/routes/warehouse-stock.js` |
| Transfers and equipment assignments | `server/routes/warehouse-transfers.js` |
| Suppliers, POs, GRNs, payments, returns | `server/routes/warehouse-procurement.js` |
| Legacy compatibility | `server/routes/inventory.js` |
| Frontend | `client/src/pages/warehouse/*.tsx` |
| Integration tests | `tests/phase14_5.test.js` |

All new endpoints are mounted under `/api/warehouse`. The legacy `/api/inventory` routes keep their response shapes, are tenant scoped, and mirror stock changes into the new ledger/serial registry.

### Data model

Migration v11 creates:

- `warehouses`, `warehouse_users`
- `inventory_categories`
- `inventory_stock` — one row per `(tenant_id, warehouse_id, item_id)`; source of truth for quantity and average cost
- `inventory_serials` — serial registry (`available`, `assigned`, `issued`, `in_transit`, `damaged`, `defective`, `returned`, `lost`)
- `inventory_movements` — append-only ledger
- `stock_transfers`, `stock_transfer_items`
- `suppliers`, `purchase_orders`, `purchase_order_items`, `goods_received_notes`, `grn_items`, `supplier_payments`, `purchase_returns`, `purchase_return_items`
- `inventory_alerts`

It extends `inventory_items` with category/cost/serialization/warranty fields and `asset_assignments` with tenant, warehouse, serial, MAC, ownership and replacement fields.

`inventory_items.stock_qty` is kept in sync as the sum of `inventory_stock.quantity` across warehouses so legacy queries and pages remain correct.

### Migration safety and backfill

The migration is idempotent and additive:

- Uses `CREATE TABLE IF NOT EXISTS` and `PRAGMA table_info` guarded column additions.
- Creates a default `MAIN` warehouse for every existing tenant without one.
- Creates stock rows and serial registry entries for existing `inventory_items` and `asset_assignments`.
- Seeds default categories and `inventory_alert` notification template, plus warehouse permissions.
- Never drops, truncates or overwrites existing tables or production data.
- New tenants created via SaaS get a default warehouse automatically (`ensureDefaultWarehouse`).

## Stock rules and concurrency

- `applyStockDelta()` runs inside `withTx()` (`BEGIN IMMEDIATE`), rejects negative availability, updates `inventory_stock.quantity`/average cost, writes an immutable `inventory_movements` row with `quantity_after`, and syncs `inventory_items.stock_qty`.
- Transfers use a two-step decrement: source on-hand decreases at dispatch while `in_transit_qty` is tracked; destination stock increases on receipt. Damaged units received from transit go to the `damaged_qty` bucket rather than sellable stock.
- `inventory_movements` has no update/delete API. Audit logs record every state-changing operation.
- Duplicate serials are rejected both within a request and against the tenant-wide `inventory_serials` unique index. GRN failures roll back the whole transaction (header, lines, stock and serials).

## Authorization and tenant isolation

| Capability | Roles / rules |
|---|---|
| View warehouses, stock, reports, procurement | `admin`, `super_admin`, `billing`, `support`, `technician`, restricted to assigned warehouses for non-admins |
| Warehouse create/update/delete and staff assignment | `admin`, `super_admin` |
| Stock receive/issue/adjust/damage, transfer dispatch/receive, GRN | `admin`, `super_admin`, `technician`, `support` **with warehouse access** |
| PO approval/cancel, transfer approval/cancel, returns cancel, supplier delete | `admin`, `super_admin` or warehouse manager for transfer approvals |
| Supplier payments | `admin`, `super_admin`, `billing` |
| Catalog item maintenance | stock-write roles; category management is manager-only |

- Every query is scoped by `tenant_id`.
- Non-admin users only see warehouses assigned in `warehouse_users`; direct ID access to an unassigned warehouse returns `403`.
- Cross-tenant IDs return `404` (no existence leakage).
- A warehouse manager assigned via `warehouse_users.role = 'manager'` can approve/cancel transfers from that warehouse.

## API summary

### Warehouses and catalog

- `GET/POST /warehouse/warehouses`, `GET/PUT/DELETE /warehouse/warehouses/:id`
- `GET/POST/DELETE /warehouse/warehouses/:id/users(/:userId)`
- `GET /warehouse/warehouses/:id/valuation`
- `GET/POST /warehouse/categories`, `PUT/DELETE /warehouse/categories/:id`
- `GET/POST /warehouse/items`, `GET/PUT/DELETE /warehouse/items/:id`

### Stock, serials, alerts and reports

- `GET /warehouse/stock`, `GET /warehouse/stock/low-stock`, `GET /warehouse/stock/export.csv`
- `POST /warehouse/stock/receive`, `POST /warehouse/stock/issue`, `POST /warehouse/stock/adjust`, `POST /warehouse/stock/damage`
- `GET /warehouse/movements`, `GET /warehouse/movements/export.csv`
- `GET /warehouse/serials`, `GET /warehouse/serials/:id`
- `GET /warehouse/alerts`, `POST /warehouse/alerts`, `POST /warehouse/alerts/evaluate`, `POST /warehouse/alerts/:id/acknowledge`, `POST /warehouse/alerts/:id/resolve`
- `GET /warehouse/dashboard`
- `GET /warehouse/reports/valuation`, `/movement-summary`, `/low-stock`

### Transfers and assignments

- `GET/POST /warehouse/transfers`, `GET /warehouse/transfers/:id`
- `POST /warehouse/transfers/:id/approve`, `/dispatch`, `/receive`, `/cancel`
- `GET/POST /warehouse/assignments`, `GET /warehouse/assignments/:id`
- `POST /warehouse/assignments/:id/return`, `POST /warehouse/assignments/:id/replace`

### Procurement

- `GET/POST /warehouse/suppliers`, `GET/PUT/DELETE /warehouse/suppliers/:id`
- `GET/POST /warehouse/purchase-orders`, `GET/PUT /warehouse/purchase-orders/:id`
- `POST /warehouse/purchase-orders/:id/approve`, `/cancel`, `/grn`
- `GET /warehouse/goods-received`, `GET /warehouse/goods-received/:id`
- `GET /warehouse/supplier-payments`, `POST /warehouse/supplier-payments`
- `GET/POST /warehouse/purchase-returns`, `GET /warehouse/purchase-returns/:id`
- `POST /warehouse/purchase-returns/:id/complete`, `/cancel`

### Legacy compatibility

`/api/inventory/summary`, `/api/inventory/items`, `/api/inventory/assignments`, `/api/inventory/assignments/:id/return` and `/api/inventory/export.csv` remain available with their previous shapes. They now resolve the tenant and default warehouse, write stock changes through the ledger, and register serials on assignment/return.

## Frontend pages (`#/warehouse-*`)

1. Inventory Dashboard (`warehouse-dashboard`)
2. Warehouses (`warehouses`)
3. Warehouse Stock (`warehouse-stock`)
4. Inventory Catalog (`inventory-catalog`)
5. Stock Transfers (`stock-transfers`)
6. Suppliers (`suppliers`)
7. Purchase Orders (`purchase-orders`)
8. Goods Received (`goods-received`)
9. Supplier Payments (`supplier-payments`)
10. Purchase Returns (`purchase-returns`)
11. Equipment Assignments (`equipment-assignments`)
12. Alerts & Reports (`inventory-alerts`) — alerts, valuation/movement/low-stock reports and serial registry

## Alert automation

`evaluateStockAlerts` creates `inventory_alerts` rows for out-of-stock and low-stock conditions, de-duplicating against open alerts for the same warehouse/item/type. It queues notifications through the existing notification/communications system using the `inventory_alert` template (email/SMTP config comes from existing environment/settings; no new environment variables are required). `POST /warehouse/alerts/evaluate` also scans overdue purchase orders and warranties expiring within 30 days.

## Tests

`tests/phase14_5.test.js` covers:

- Migration v11 schema, default warehouse backfill and idempotent re-run.
- Warehouse CRUD, validation, RBAC and staff assignment.
- Tenant isolation and IDOR protection across warehouses, stock, transfers, POs and assignments.
- Stock receiving, issuing, serial uniqueness, negative-stock prevention and immutable ledger/no delete routes.
- Concurrent issue requests never overselling (Promise.all race).
- Transfers: approval, partial dispatch, partial receive with damage, cancellation and serial movement.
- Procurement: suppliers, PO lifecycle, partial GRN, duplicate-serial rollback, payments, returns.
- Equipment assignments: assignment, duplicate serial guard, return conditions and replacement.
- Alerts (inventory/PO/warranty), notification integration, dashboard, reports, CSV exports and audit trail.
- Legacy `/api/inventory` compatibility and ledger synchronization.

Run:

```bash
corepack pnpm test
```

## Known limitations

- Concurrency protection relies on SQLite `BEGIN IMMEDIATE` within a single Node process; running multiple application processes against the same SQLite file is not supported (consistent with the rest of the platform).
- Stock average cost is recalculated on receipts; backdated costing / FIFO layers are not implemented.
- Purchase returns do not automatically create supplier credit notes or adjust paid amounts; they only return stock and record the return document.
- Alert notification delivery depends on the configured communications channels (SMTP/WhatsApp/SMS); with no external provider configured, alerts remain available in-app in the alerts page.
- CSV export is streamed in-memory; very large catalogs may need pagination/background export in future.
- The existing FUP quota test (`tests/features3.test.js`) can fail near the start of a calendar month because demo RADIUS sessions are seeded relative to the current time; this is a pre-existing, date-sensitive seed flake unrelated to Phase 14.5.
