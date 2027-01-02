export function createMigrator(database, nowFn) {
  const db = database;
  const now = nowFn;

  function tableExists(name) {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  }

  function columnExists(table, column) {
    try {
      return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
    } catch {
      return false;
    }
  }

  function addColumn(table, column, definition) {
    if (tableExists(table) && !columnExists(table, column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

const MIGRATIONS = [
  {
    version: 1,
    name: 'enterprise_core_and_default_tenant',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tenants (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          slug TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'active',
          subscription_plan TEXT NOT NULL DEFAULT 'starter',
          subscription_expires_at TEXT,
          max_subscribers INTEGER NOT NULL DEFAULT 500,
          currency TEXT NOT NULL DEFAULT 'USD',
          currency_symbol TEXT NOT NULL DEFAULT '$',
          brand_name TEXT NOT NULL DEFAULT '',
          brand_color TEXT NOT NULL DEFAULT '#2563eb',
          brand_logo_url TEXT NOT NULL DEFAULT '',
          ip_allowlist TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tenant_plans (
          code TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          max_subscribers INTEGER NOT NULL,
          max_branches INTEGER NOT NULL,
          max_staff INTEGER NOT NULL,
          price_cents INTEGER NOT NULL DEFAULT 0,
          features TEXT NOT NULL DEFAULT '[]'
        );
        CREATE TABLE IF NOT EXISTS branches (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          code TEXT NOT NULL,
          city TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          manager TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_branches_tenant_code ON branches(tenant_id, code);
      `);
      for (const t of ['users', 'plans', 'nas_devices', 'subscribers', 'invoices', 'payments',
        'tickets', 'inventory_items', 'network_events', 'notifications', 'vouchers', 'ip_pools',
        'announcements', 'radius_sessions']) {
        addColumn(t, 'tenant_id', 'INTEGER NOT NULL DEFAULT 1');
      }
      addColumn('users', 'two_factor_enabled', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('users', 'two_factor_secret', 'TEXT');
      addColumn('users', 'two_factor_backup_codes', 'TEXT NOT NULL DEFAULT "[]"');
      addColumn('users', 'ip_allowlist', 'TEXT NOT NULL DEFAULT ""');
      addColumn('users', 'failed_login_count', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('users', 'locked_until', 'TEXT');
      addColumn('invoices', 'tax_rate_snapshot', 'REAL');
      addColumn('invoices', 'discount_cents', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('invoices', 'currency', 'TEXT NOT NULL DEFAULT "USD"');
      addColumn('subscribers', 'billing_currency', 'TEXT');
      addColumn('plans', 'currency', 'TEXT NOT NULL DEFAULT "USD"');
      db.exec(`
        CREATE TABLE IF NOT EXISTS permissions (
          role TEXT NOT NULL,
          permission TEXT NOT NULL,
          PRIMARY KEY (role, permission)
        );
        CREATE TABLE IF NOT EXISTS user_sessions (
          id TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          token_jti TEXT NOT NULL UNIQUE,
          ip_address TEXT NOT NULL DEFAULT '',
          user_agent TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          last_seen_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          revoked_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions(user_id);
        CREATE TABLE IF NOT EXISTS login_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          username TEXT NOT NULL DEFAULT '',
          tenant_id INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL,
          ip_address TEXT NOT NULL DEFAULT '',
          user_agent TEXT NOT NULL DEFAULT '',
          reason TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          token_hash TEXT PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          created_at TEXT NOT NULL
        );
      `);
      db.prepare(`INSERT OR IGNORE INTO tenants
        (id, name, slug, status, subscription_plan, subscription_expires_at, max_subscribers,
         currency, currency_symbol, brand_name, created_at, updated_at)
        VALUES (1, 'Northstar Fiber', 'northstar-fiber', 'active', 'enterprise', NULL, 100000,
                'USD', '$', 'Northstar Fiber', ?, ?)`).run(now(), now());
      db.prepare(`INSERT OR IGNORE INTO tenant_plans (code, name, max_subscribers, max_branches, max_staff, price_cents, features)
        VALUES ('starter', 'Starter', 250, 2, 5, 9900, '["crm","billing","radius"]'),
               ('growth', 'Growth', 2500, 10, 25, 29900, '["crm","billing","radius","mikrotik","olt","portal"]'),
               ('enterprise', 'Enterprise', 100000, 100, 500, 99900, '["crm","billing","radius","mikrotik","olt","portal","saas","api"]')`).run();
      const perms = {
        admin: ['*'],
        billing: ['subscribers.read', 'subscribers.write', 'plans.read', 'billing.read', 'billing.write', 'reports.read', 'portal.read', 'communications.write'],
        support: ['subscribers.read', 'plans.read', 'billing.read', 'tickets.read', 'tickets.write', 'reports.read', 'portal.read', 'communications.write'],
        technician: ['subscribers.read', 'plans.read', 'network.read', 'network.write', 'mikrotik.read', 'mikrotik.write', 'olt.read', 'olt.write', 'monitor.read', 'monitor.write', 'tickets.read', 'tickets.write'],
        super_admin: ['*'],
      };
      const insertPerm = db.prepare('INSERT OR IGNORE INTO permissions (role, permission) VALUES (?, ?)');
      for (const [role, list] of Object.entries(perms)) for (const p of list) insertPerm.run(role, p);
    },
  },
  {
    version: 2,
    name: 'mikrotik_automation',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS mikrotik_routers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          host TEXT NOT NULL,
          api_port INTEGER NOT NULL DEFAULT 8728,
          username TEXT NOT NULL,
          secret_enc TEXT NOT NULL,
          use_tls INTEGER NOT NULL DEFAULT 0,
          nas_id INTEGER REFERENCES nas_devices(id) ON DELETE SET NULL,
          branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'unknown',
          version TEXT NOT NULL DEFAULT '',
          cpu_load REAL,
          memory_used INTEGER,
          uptime_sec INTEGER,
          last_seen_at TEXT,
          last_error TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS router_sync_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          router_id INTEGER NOT NULL REFERENCES mikrotik_routers(id) ON DELETE CASCADE,
          subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
          action TEXT NOT NULL,
          status TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_router_sync_router ON router_sync_logs(router_id);
        CREATE TABLE IF NOT EXISTS router_backups (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          router_id INTEGER NOT NULL REFERENCES mikrotik_routers(id) ON DELETE CASCADE,
          filename TEXT NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          config_text TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 3,
    name: 'olt_onu_management',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS olt_devices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          vendor TEXT NOT NULL,
          model TEXT NOT NULL DEFAULT '',
          host TEXT NOT NULL,
          port INTEGER NOT NULL DEFAULT 23,
          protocol TEXT NOT NULL DEFAULT 'telnet',
          username TEXT NOT NULL,
          secret_enc TEXT NOT NULL,
          snmp_community TEXT NOT NULL DEFAULT '',
          snmp_port INTEGER NOT NULL DEFAULT 161,
          optical_oid_template TEXT NOT NULL DEFAULT '',
          optical_scale REAL NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'unknown',
          last_seen_at TEXT,
          last_error TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS onu_devices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          olt_id INTEGER NOT NULL REFERENCES olt_devices(id) ON DELETE CASCADE,
          serial_no TEXT NOT NULL,
          pon_slot INTEGER NOT NULL DEFAULT 0,
          pon_port INTEGER NOT NULL DEFAULT 0,
          ont_id INTEGER NOT NULL DEFAULT 0,
          subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'discovered',
          rx_power_dbm REAL,
          tx_power_dbm REAL,
          last_seen_at TEXT,
          note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_onu_olt_serial ON onu_devices(olt_id, serial_no);
        CREATE TABLE IF NOT EXISTS optical_alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          onu_id INTEGER NOT NULL REFERENCES onu_devices(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'warning',
          value REAL,
          message TEXT NOT NULL DEFAULT '',
          acknowledged_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS fiber_faults (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          onu_id INTEGER REFERENCES onu_devices(id) ON DELETE SET NULL,
          subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'major',
          status TEXT NOT NULL DEFAULT 'open',
          details TEXT NOT NULL DEFAULT '',
          reported_at TEXT NOT NULL,
          resolved_at TEXT
        );
      `);
      addColumn('olt_devices', 'optical_oid_template', "TEXT NOT NULL DEFAULT ''");
      addColumn('olt_devices', 'optical_scale', 'REAL NOT NULL DEFAULT 1');
    },
  },
  {
    version: 4,
    name: 'network_monitoring',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS monitor_targets (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          host TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'router',
          check_type TEXT NOT NULL DEFAULT 'tcp',
          check_port INTEGER NOT NULL DEFAULT 80,
          interval_sec INTEGER NOT NULL DEFAULT 60,
          timeout_ms INTEGER NOT NULL DEFAULT 1500,
          latency_warn_ms INTEGER NOT NULL DEFAULT 150,
          loss_warn_pct REAL NOT NULL DEFAULT 10,
          parent_id INTEGER REFERENCES monitor_targets(id) ON DELETE SET NULL,
          nas_id INTEGER REFERENCES nas_devices(id) ON DELETE SET NULL,
          router_id INTEGER REFERENCES mikrotik_routers(id) ON DELETE SET NULL,
          active INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'unknown',
          last_latency_ms REAL,
          last_loss_pct REAL,
          last_checked_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS monitor_samples (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          target_id INTEGER NOT NULL REFERENCES monitor_targets(id) ON DELETE CASCADE,
          ok INTEGER NOT NULL,
          latency_ms REAL,
          checked_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_samples_target_time ON monitor_samples(target_id, checked_at);
        CREATE TABLE IF NOT EXISTS network_incidents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          target_id INTEGER REFERENCES monitor_targets(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'major',
          status TEXT NOT NULL DEFAULT 'open',
          cause TEXT NOT NULL DEFAULT '',
          started_at TEXT NOT NULL,
          resolved_at TEXT
        );
        CREATE TABLE IF NOT EXISTS topology_links (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          from_type TEXT NOT NULL,
          from_id INTEGER NOT NULL,
          to_type TEXT NOT NULL,
          to_id INTEGER NOT NULL,
          link_type TEXT NOT NULL DEFAULT 'ethernet',
          capacity_mbps INTEGER,
          status TEXT NOT NULL DEFAULT 'up'
        );
      `);
    },
  },
  {
    version: 5,
    name: 'enterprise_billing_and_gateways',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS currencies (
          code TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          symbol TEXT NOT NULL,
          rate_to_usd REAL NOT NULL DEFAULT 1,
          active INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS exchange_rates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          base_code TEXT NOT NULL,
          quote_code TEXT NOT NULL,
          rate REAL NOT NULL,
          effective_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS expenses (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          category TEXT NOT NULL DEFAULT 'operations',
          description TEXT NOT NULL,
          amount_cents INTEGER NOT NULL,
          currency TEXT NOT NULL DEFAULT 'USD',
          incurred_at TEXT NOT NULL,
          reference TEXT NOT NULL DEFAULT '',
          recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS gateway_transactions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          provider TEXT NOT NULL,
          external_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
          invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
          amount_cents INTEGER NOT NULL,
          currency TEXT NOT NULL DEFAULT 'PKR',
          status TEXT NOT NULL DEFAULT 'pending',
          signature_valid INTEGER NOT NULL DEFAULT 0,
          raw_payload TEXT NOT NULL DEFAULT '{}',
          verified_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_gateway_provider_external ON gateway_transactions(provider, external_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_gateway_idempotency ON gateway_transactions(provider, idempotency_key);
        CREATE TABLE IF NOT EXISTS reconciliation_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          gateway_transaction_id INTEGER NOT NULL REFERENCES gateway_transactions(id) ON DELETE CASCADE,
          payment_id INTEGER REFERENCES payments(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'matched',
          note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS recurring_mandates (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          subscriber_id INTEGER NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
          provider TEXT NOT NULL,
          mandate_ref TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL
        );
      `);
      db.prepare(`INSERT OR IGNORE INTO currencies (code, name, symbol, rate_to_usd) VALUES
        ('USD', 'US Dollar', '$', 1), ('PKR', 'Pakistani Rupee', 'Rs', 278),
        ('EUR', 'Euro', '€', 0.92), ('GBP', 'British Pound', '£', 0.79),
        ('AED', 'UAE Dirham', 'AED', 3.67)`).run();
    },
  },
  {
    version: 6,
    name: 'communications_automation',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS communication_templates (
          key TEXT PRIMARY KEY,
          channel TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS message_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
          channel TEXT NOT NULL,
          template TEXT NOT NULL DEFAULT '',
          destination TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'queued',
          provider_message_id TEXT NOT NULL DEFAULT '',
          error TEXT NOT NULL DEFAULT '',
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          sent_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_message_logs_subscriber ON message_logs(subscriber_id);
      `);
      const tpl = db.prepare(`INSERT OR IGNORE INTO communication_templates (key, channel, subject, body, enabled, updated_at)
        VALUES (?, ?, ?, ?, 1, ?)`);
      const ts = now();
      tpl.run('payment_reminder', 'sms', 'Payment Reminder',
        'Dear {{name}}, invoice {{invoice}} for {{amount}} is due on {{due_date}}. Pay online or at our office. {{org}}', ts);
      tpl.run('service_expiry', 'whatsapp', 'Service Expiry Notice',
        'Hello {{name}}! Your {{plan}} service expires on {{expiry_date}}. Renew to avoid interruption. {{org}}', ts);
      tpl.run('disconnection', 'sms', 'Service Suspended',
        'Dear {{name}}, your internet service has been suspended due to {{reason}}. Contact support to restore. {{org}}', ts);
      tpl.run('reconnection', 'sms', 'Service Restored',
        'Dear {{name}}, your internet service is active again. Thank you for choosing {{org}}.', ts);
      tpl.run('complaint', 'email', 'Ticket Update: {{ticket}}',
        'Hello {{name}}, ticket {{ticket}} status is now {{status}}. {{org}}', ts);
      tpl.run('payment_received', 'sms', 'Payment Received',
        'Thank you {{name}}! We received {{amount}} against {{invoice}}. Ref: {{reference}}. {{org}}', ts);
    },
  },
  {
    version: 7,
    name: 'security_events',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS security_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          kind TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'info',
          ip_address TEXT NOT NULL DEFAULT '',
          detail TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at);
      `);
    },
  },
  {
    version: 8,
    name: 'enterprise_permissions_and_templates',
    up() {
      const perm = db.prepare('INSERT OR IGNORE INTO permissions (role, permission) VALUES (?, ?)');
      for (const role of ['billing', 'support', 'technician']) perm.run(role, 'communications.read');
      perm.run('billing', 'reports.write');
      perm.run('admin', 'saas.write');
      const tpl = db.prepare(`INSERT OR IGNORE INTO communication_templates (key, channel, subject, body, enabled, updated_at)
        VALUES (?, ?, ?, ?, 1, ?)`);
      const ts = now();
      tpl.run('quota_warning', 'sms', 'Data Usage Warning',
        'Hello {{name}}, you have used {{reason}} of your monthly data allowance. {{org}}', ts);
      tpl.run('quota_exceeded', 'sms', 'Fair Usage Limit Reached',
        'Hello {{name}}, your monthly data allowance ({{reason}}) has been reached. Speed is now reduced until next cycle. {{org}}', ts);
      tpl.run('password_reset', 'email', 'Password Reset Request',
        'Hello {{name}}, use this one-time token to reset your ISP Suite password: {{reset_token}}. It expires in 30 minutes. {{org}}', ts);
    },
  },
  {
    version: 9,
    name: 'phase14_advanced_features',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS anomaly_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
          severity TEXT NOT NULL DEFAULT 'warning',
          reason TEXT NOT NULL DEFAULT '',
          z_score REAL NOT NULL DEFAULT 0,
          used_gb REAL NOT NULL DEFAULT 0,
          acknowledged INTEGER NOT NULL DEFAULT 0,
          acknowledged_at TEXT,
          acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_anomaly_tenant_created ON anomaly_events(tenant_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_anomaly_subscriber ON anomaly_events(subscriber_id);

        CREATE TABLE IF NOT EXISTS sla_policies (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
          uptime_guarantee REAL NOT NULL DEFAULT 99.9,
          penalty_pct REAL NOT NULL DEFAULT 10,
          credit_cents INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sla_tenant_plan ON sla_policies(tenant_id, plan_id);
      `);
    },
  },
  {
    version: 10,
    name: 'phase14b_ops_features',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_rate_plans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          rate_limit_per_min INTEGER NOT NULL DEFAULT 120,
          burst_limit INTEGER NOT NULL DEFAULT 60,
          monthly_quota INTEGER NOT NULL DEFAULT 100000,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS api_keys (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          rate_plan_id INTEGER REFERENCES api_rate_plans(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE,
          key_prefix TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1,
          last_used_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dns_records (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          zone TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'A',
          value TEXT NOT NULL,
          ttl INTEGER NOT NULL DEFAULT 3600,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS dhcp_leases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          pool_id INTEGER REFERENCES ip_pools(id) ON DELETE SET NULL,
          mac_address TEXT NOT NULL DEFAULT '',
          ip_address TEXT NOT NULL,
          hostname TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          lease_start TEXT,
          lease_end TEXT,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS shaping_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          target_type TEXT NOT NULL DEFAULT 'plan',
          target_id INTEGER,
          download_kbps INTEGER NOT NULL DEFAULT 0,
          upload_kbps INTEGER NOT NULL DEFAULT 0,
          burst_kbps INTEGER NOT NULL DEFAULT 0,
          priority INTEGER NOT NULL DEFAULT 5,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tr069_devices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          subscriber_id INTEGER REFERENCES subscribers(id) ON DELETE SET NULL,
          serial_number TEXT NOT NULL,
          oui TEXT NOT NULL DEFAULT '',
          product_class TEXT NOT NULL DEFAULT '',
          manufacturer TEXT NOT NULL DEFAULT '',
          connection_request_url TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          last_inform_at TEXT,
          config_profile TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tr069_serial ON tr069_devices(serial_number);
        CREATE TABLE IF NOT EXISTS email_ticket_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          mailbox TEXT NOT NULL,
          match_subject TEXT NOT NULL DEFAULT '',
          default_category TEXT NOT NULL DEFAULT 'support',
          default_priority TEXT NOT NULL DEFAULT 'medium',
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chatbot_intents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          intent TEXT NOT NULL,
          pattern TEXT NOT NULL,
          response TEXT NOT NULL,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
      `);
      const ts = now();
      const ins = db.prepare("INSERT OR IGNORE INTO chatbot_intents (id,tenant_id,intent,pattern,response,active,created_at) VALUES (?,?,?,?,?,?,?)");
      ins.run(1,1,'greeting','hello|hi|salam','Assalam-o-Alaikum! ISP support mein khush amdeed. Aap balance, outage, ya ticket ke liye likh sakte hain.',1,ts);
      ins.run(2,1,'balance','balance|bill|invoice','Apna balance check karne ke liye customer portal login karein ya apna account number bhejein.',1,ts);
      ins.run(3,1,'outage','down|outage|not working|band','Humein afsos hai. Apna area/account number bhejein, hum issue check karte hain.',1,ts);
      ins.run(4,1,'ticket','ticket|complaint|issue','Aapki complaint register karne ke liye apna account number aur masla likhein.',1,ts);
    },
  },
  {
    version: 11,
    name: 'multi_warehouse_inventory',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS warehouses (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          code TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'main',
          address TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_warehouses_tenant_code ON warehouses(tenant_id, code);
        CREATE INDEX IF NOT EXISTS idx_warehouses_tenant ON warehouses(tenant_id, active);

        CREATE TABLE IF NOT EXISTS warehouse_users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL DEFAULT 'staff',
          created_at TEXT NOT NULL,
          UNIQUE(warehouse_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_warehouse_users_user ON warehouse_users(tenant_id, user_id);

        CREATE TABLE IF NOT EXISTS inventory_categories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          code TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          UNIQUE(tenant_id, name)
        );

        CREATE TABLE IF NOT EXISTS inventory_stock (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
          quantity INTEGER NOT NULL DEFAULT 0,
          reserved_qty INTEGER NOT NULL DEFAULT 0,
          damaged_qty INTEGER NOT NULL DEFAULT 0,
          defective_qty INTEGER NOT NULL DEFAULT 0,
          in_transit_qty INTEGER NOT NULL DEFAULT 0,
          avg_cost_cents INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          UNIQUE(warehouse_id, item_id)
        );
        CREATE INDEX IF NOT EXISTS idx_inventory_stock_tenant_item ON inventory_stock(tenant_id, item_id);
        CREATE INDEX IF NOT EXISTS idx_inventory_stock_item ON inventory_stock(item_id);

        CREATE TABLE IF NOT EXISTS inventory_serials (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
          warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
          serial_number TEXT NOT NULL,
          mac_address TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'available',
          batch_no TEXT NOT NULL DEFAULT '',
          purchase_cost_cents INTEGER NOT NULL DEFAULT 0,
          warranty_expires_at TEXT,
          assignment_id INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(tenant_id, serial_number)
        );
        CREATE INDEX IF NOT EXISTS idx_inventory_serials_item ON inventory_serials(item_id, warehouse_id, status);
        CREATE INDEX IF NOT EXISTS idx_inventory_serials_mac ON inventory_serials(tenant_id, mac_address);

        CREATE TABLE IF NOT EXISTS inventory_movements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
          item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
          serial_id INTEGER REFERENCES inventory_serials(id) ON DELETE SET NULL,
          movement_type TEXT NOT NULL,
          quantity_change INTEGER NOT NULL DEFAULT 0,
          quantity_after INTEGER NOT NULL DEFAULT 0,
          unit_cost_cents INTEGER NOT NULL DEFAULT 0,
          reference_type TEXT NOT NULL DEFAULT '',
          reference_id TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_movements_tenant_time ON inventory_movements(tenant_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_movements_item ON inventory_movements(item_id, warehouse_id);

        CREATE TABLE IF NOT EXISTS stock_transfers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          transfer_number TEXT NOT NULL,
          from_warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          to_warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          status TEXT NOT NULL DEFAULT 'pending',
          notes TEXT NOT NULL DEFAULT '',
          requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          dispatched_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          received_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          requested_at TEXT NOT NULL,
          approved_at TEXT,
          dispatched_at TEXT,
          received_at TEXT,
          cancelled_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(tenant_id, transfer_number)
        );
        CREATE INDEX IF NOT EXISTS idx_transfers_tenant_status ON stock_transfers(tenant_id, status);

        CREATE TABLE IF NOT EXISTS stock_transfer_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          transfer_id INTEGER NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
          quantity INTEGER NOT NULL,
          dispatched_qty INTEGER NOT NULL DEFAULT 0,
          received_qty INTEGER NOT NULL DEFAULT 0,
          damaged_qty INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          UNIQUE(transfer_id, item_id)
        );

        CREATE TABLE IF NOT EXISTS suppliers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          code TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          contact_person TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          tax_id TEXT NOT NULL DEFAULT '',
          payment_terms_days INTEGER NOT NULL DEFAULT 30,
          active INTEGER NOT NULL DEFAULT 1,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_suppliers_tenant ON suppliers(tenant_id, active);

        CREATE TABLE IF NOT EXISTS purchase_orders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          po_number TEXT NOT NULL,
          supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
          warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          status TEXT NOT NULL DEFAULT 'draft',
          subtotal_cents INTEGER NOT NULL DEFAULT 0,
          tax_cents INTEGER NOT NULL DEFAULT 0,
          total_cents INTEGER NOT NULL DEFAULT 0,
          paid_cents INTEGER NOT NULL DEFAULT 0,
          currency TEXT NOT NULL DEFAULT 'USD',
          expected_at TEXT,
          notes TEXT NOT NULL DEFAULT '',
          requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          approved_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(tenant_id, po_number)
        );
        CREATE INDEX IF NOT EXISTS idx_po_tenant_status ON purchase_orders(tenant_id, status);

        CREATE TABLE IF NOT EXISTS purchase_order_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
          quantity INTEGER NOT NULL,
          unit_cost_cents INTEGER NOT NULL DEFAULT 0,
          received_qty INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS goods_received_notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          grn_number TEXT NOT NULL,
          purchase_order_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
          supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
          warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          invoice_number TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          received_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          received_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(tenant_id, grn_number)
        );

        CREATE TABLE IF NOT EXISTS grn_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          grn_id INTEGER NOT NULL REFERENCES goods_received_notes(id) ON DELETE CASCADE,
          po_item_id INTEGER REFERENCES purchase_order_items(id) ON DELETE SET NULL,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
          quantity INTEGER NOT NULL,
          unit_cost_cents INTEGER NOT NULL DEFAULT 0,
          batch_no TEXT NOT NULL DEFAULT '',
          warranty_expires_at TEXT,
          serial_numbers_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS supplier_payments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
          purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
          amount_cents INTEGER NOT NULL,
          method TEXT NOT NULL DEFAULT 'bank_transfer',
          reference_no TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          paid_at TEXT NOT NULL,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_supplier_payments_supplier ON supplier_payments(tenant_id, supplier_id);

        CREATE TABLE IF NOT EXISTS purchase_returns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          return_number TEXT NOT NULL,
          supplier_id INTEGER NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
          purchase_order_id INTEGER REFERENCES purchase_orders(id) ON DELETE SET NULL,
          warehouse_id INTEGER NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
          reason TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'pending',
          total_cents INTEGER NOT NULL DEFAULT 0,
          created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          completed_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(tenant_id, return_number)
        );

        CREATE TABLE IF NOT EXISTS purchase_return_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          purchase_return_id INTEGER NOT NULL REFERENCES purchase_returns(id) ON DELETE CASCADE,
          item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
          quantity INTEGER NOT NULL,
          unit_cost_cents INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS inventory_alerts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
          item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
          serial_id INTEGER REFERENCES inventory_serials(id) ON DELETE SET NULL,
          alert_type TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'warning',
          message TEXT NOT NULL DEFAULT '',
          data_json TEXT NOT NULL DEFAULT '{}',
          status TEXT NOT NULL DEFAULT 'open',
          acknowledged_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
          acknowledged_at TEXT,
          resolved_at TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_inventory_alerts_tenant ON inventory_alerts(tenant_id, status, alert_type);
      `);

      // Extend legacy catalog / assignment tables in a backward-compatible way
      addColumn('inventory_items', 'tenant_id', 'INTEGER NOT NULL DEFAULT 1');
      addColumn('inventory_items', 'category_id', 'INTEGER');
      addColumn('inventory_items', 'barcode', "TEXT NOT NULL DEFAULT ''");
      addColumn('inventory_items', 'unit', "TEXT NOT NULL DEFAULT 'pcs'");
      addColumn('inventory_items', 'is_serialized', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('inventory_items', 'warranty_months', 'INTEGER NOT NULL DEFAULT 12');
      addColumn('inventory_items', 'default_warehouse_id', 'INTEGER');
      addColumn('inventory_items', 'cost_cents', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('inventory_items', 'reorder_qty', 'INTEGER NOT NULL DEFAULT 0');
      addColumn('inventory_items', 'active', 'INTEGER NOT NULL DEFAULT 1');

      addColumn('asset_assignments', 'tenant_id', 'INTEGER NOT NULL DEFAULT 1');
      addColumn('asset_assignments', 'warehouse_id', 'INTEGER');
      addColumn('asset_assignments', 'serial_id', 'INTEGER');
      addColumn('asset_assignments', 'mac_address', "TEXT NOT NULL DEFAULT ''");
      addColumn('asset_assignments', 'ownership', "TEXT NOT NULL DEFAULT 'isp'");
      addColumn('asset_assignments', 'installed_by', 'INTEGER');
      addColumn('asset_assignments', 'replaced_by', 'INTEGER');
      addColumn('asset_assignments', 'return_condition', "TEXT NOT NULL DEFAULT 'good'");
      addColumn('inventory_serials', 'transfer_id', 'INTEGER');

      const ts = now();
      const tenants = db.prepare('SELECT id FROM tenants ORDER BY id').all();
      const defaultCats = ['ONT', 'Router', 'Switch', 'SFP', 'Cable', 'Adapter', 'SIM', 'Other'];
      for (const t of tenants) {
        let wh = db.prepare('SELECT * FROM warehouses WHERE tenant_id = ? AND is_default = 1').get(t.id);
        if (!wh) {
          const hasMain = db.prepare("SELECT * FROM warehouses WHERE tenant_id = ? AND code = 'MAIN'").get(t.id);
          if (hasMain) {
            wh = hasMain;
            db.prepare('UPDATE warehouses SET is_default = 1 WHERE id = ?').run(wh.id);
          } else {
            const r = db.prepare(`INSERT INTO warehouses
              (tenant_id, code, name, type, is_default, active, created_at, updated_at)
              VALUES (?, 'MAIN', 'Main Warehouse', 'main', 1, 1, ?, ?)`).run(t.id, ts, ts);
            wh = db.prepare('SELECT * FROM warehouses WHERE id = ?').get(Number(r.lastInsertRowid));
          }
        }
        const catStmt = db.prepare(`INSERT OR IGNORE INTO inventory_categories (tenant_id, name, code, description, active, created_at)
          VALUES (?, ?, ?, '', 1, ?)`);
        for (const c of defaultCats) catStmt.run(t.id, c, c.toUpperCase(), ts);

        // Backfill existing catalog items into the default warehouse stock ledger
        const items = db.prepare('SELECT * FROM inventory_items WHERE tenant_id = ?').all(t.id);
        for (const it of items) {
          db.prepare('UPDATE inventory_items SET default_warehouse_id = ? WHERE id = ?').run(wh.id, it.id);
          db.prepare(`INSERT OR IGNORE INTO inventory_stock
            (tenant_id, warehouse_id, item_id, quantity, reserved_qty, damaged_qty, defective_qty, in_transit_qty, avg_cost_cents, updated_at)
            VALUES (?, ?, ?, ?, 0, 0, 0, 0, ?, ?)`).run(t.id, wh.id, it.id, it.stock_qty, it.cost_cents || it.unit_price_cents || 0, ts);
        }
      }

      // Backfill legacy asset assignments into tenant-scoped equipment history + serial registry
      const legacyAssets = db.prepare('SELECT a.*, i.tenant_id AS item_tenant, i.default_warehouse_id AS item_wh FROM asset_assignments a JOIN inventory_items i ON i.id = a.item_id').all();
      for (const a of legacyAssets) {
        const tenantId = a.item_tenant || 1;
        const whId = a.item_wh || (db.prepare('SELECT id FROM warehouses WHERE tenant_id = ? AND is_default = 1').get(tenantId)?.id || null);
        db.prepare('UPDATE asset_assignments SET tenant_id = ?, warehouse_id = COALESCE(warehouse_id, ?) WHERE id = ?').run(tenantId, whId, a.id);
        if (a.serial_number) {
          const status = a.status === 'assigned' ? 'assigned' : 'returned';
          db.prepare(`INSERT OR IGNORE INTO inventory_serials
            (tenant_id, item_id, warehouse_id, serial_number, mac_address, status, assignment_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, '', ?, ?, ?, ?)`).run(tenantId, a.item_id, whId, a.serial_number, status, a.id, a.assigned_at || ts, ts);
        }
      }

      // Alert delivery template (reuses existing communications / email infrastructure)
      const hasTplTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='communication_templates'").get();
      if (hasTplTable) {
        db.prepare(`INSERT OR IGNORE INTO communication_templates (key, channel, subject, body, enabled, updated_at)
          VALUES ('inventory_alert', 'email', 'Inventory alert: {{alert_type}}',
            'Hello {{name}}, {{message}}. Warehouse: {{warehouse}}. Severity: {{severity}}. Please review the inventory dashboard.', 1, ?)`).run(ts);
      }

      // Seed warehouse-scoped permissions for documentation/forward compatibility
      const hasPermTable = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='permissions'").get();
      if (hasPermTable) {
        const insPerm = db.prepare('INSERT OR IGNORE INTO permissions (role, permission) VALUES (?, ?)');
        for (const [role, list] of Object.entries({
          admin: ['inventory.read', 'inventory.write', 'inventory.manage'],
          super_admin: ['inventory.read', 'inventory.write', 'inventory.manage'],
          technician: ['inventory.read', 'inventory.write'],
          support: ['inventory.read', 'inventory.write'],
          billing: ['inventory.read'],
        })) for (const p of list) insPerm.run(role, p);
      }
    },
  },
  {
    version: 12,
    name: 'tenant_isolation_hardening',
    up() {
      // Child tables that previously inherited tenancy only through joins.
      for (const t of ['invoice_items', 'ticket_comments', 'quota_alerts', 'quota_overrides', 'ip_allocations', 'audit_logs']) {
        addColumn(t, 'tenant_id', 'INTEGER NOT NULL DEFAULT 1');
      }
      db.exec(`
        UPDATE invoice_items SET tenant_id = COALESCE((SELECT i.tenant_id FROM invoices i WHERE i.id = invoice_items.invoice_id), 1)
          WHERE tenant_id != COALESCE((SELECT i.tenant_id FROM invoices i WHERE i.id = invoice_items.invoice_id), 1);
        UPDATE ticket_comments SET tenant_id = COALESCE((SELECT t.tenant_id FROM tickets t WHERE t.id = ticket_comments.ticket_id), 1)
          WHERE tenant_id != COALESCE((SELECT t.tenant_id FROM tickets t WHERE t.id = ticket_comments.ticket_id), 1);
        UPDATE quota_alerts SET tenant_id = COALESCE((SELECT s.tenant_id FROM subscribers s WHERE s.id = quota_alerts.subscriber_id), 1)
          WHERE tenant_id != COALESCE((SELECT s.tenant_id FROM subscribers s WHERE s.id = quota_alerts.subscriber_id), 1);
        UPDATE quota_overrides SET tenant_id = COALESCE((SELECT s.tenant_id FROM subscribers s WHERE s.id = quota_overrides.subscriber_id), 1)
          WHERE tenant_id != COALESCE((SELECT s.tenant_id FROM subscribers s WHERE s.id = quota_overrides.subscriber_id), 1);
        UPDATE ip_allocations SET tenant_id = COALESCE((SELECT p.tenant_id FROM ip_pools p WHERE p.id = ip_allocations.pool_id), 1)
          WHERE tenant_id != COALESCE((SELECT p.tenant_id FROM ip_pools p WHERE p.id = ip_allocations.pool_id), 1);
        UPDATE audit_logs SET tenant_id = COALESCE((SELECT u.tenant_id FROM users u WHERE u.id = audit_logs.user_id), 1)
          WHERE tenant_id != COALESCE((SELECT u.tenant_id FROM users u WHERE u.id = audit_logs.user_id), 1);

        CREATE INDEX IF NOT EXISTS idx_plans_tenant ON plans(tenant_id);
        CREATE INDEX IF NOT EXISTS idx_invoices_tenant_status ON invoices(tenant_id, status);
        CREATE INDEX IF NOT EXISTS idx_invoice_items_tenant ON invoice_items(tenant_id, invoice_id);
        CREATE INDEX IF NOT EXISTS idx_payments_tenant_date ON payments(tenant_id, received_at);
        CREATE INDEX IF NOT EXISTS idx_tickets_tenant_status ON tickets(tenant_id, status);
        CREATE INDEX IF NOT EXISTS idx_ticket_comments_tenant ON ticket_comments(tenant_id, ticket_id);
        CREATE INDEX IF NOT EXISTS idx_notifications_tenant_sub ON notifications(tenant_id, subscriber_id);
        CREATE INDEX IF NOT EXISTS idx_radius_sessions_tenant ON radius_sessions(tenant_id, start_time);
        CREATE INDEX IF NOT EXISTS idx_vouchers_tenant ON vouchers(tenant_id);
        CREATE INDEX IF NOT EXISTS idx_network_events_tenant ON network_events(tenant_id, status);
        CREATE INDEX IF NOT EXISTS idx_announcements_tenant ON announcements(tenant_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_ip_pools_tenant ON ip_pools(tenant_id);
        CREATE INDEX IF NOT EXISTS idx_ip_allocations_tenant ON ip_allocations(tenant_id, pool_id);
        CREATE INDEX IF NOT EXISTS idx_quota_alerts_tenant ON quota_alerts(tenant_id, period);
        CREATE INDEX IF NOT EXISTS idx_quota_overrides_tenant ON quota_overrides(tenant_id);
        CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON audit_logs(tenant_id, created_at);
      `);
    },
  },
  {
    version: 13,
    name: 'ai_intelligence_and_knowledge_base',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          agent TEXT NOT NULL,
          user_id INTEGER,
          prompt TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'completed',
          provider TEXT NOT NULL DEFAULT 'local',
          model TEXT NOT NULL DEFAULT '',
          reply TEXT NOT NULL DEFAULT '',
          steps_json TEXT NOT NULL DEFAULT '[]',
          tools_used TEXT NOT NULL DEFAULT '[]',
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          cost_cents REAL NOT NULL DEFAULT 0,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          degraded INTEGER NOT NULL DEFAULT 0,
          error TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ai_runs_tenant_created ON ai_runs(tenant_id, created_at);

        CREATE TABLE IF NOT EXISTS ai_tool_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          run_id INTEGER,
          tool TEXT NOT NULL,
          args_json TEXT NOT NULL DEFAULT '{}',
          ok INTEGER NOT NULL DEFAULT 1,
          summary TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_tool_log_tenant ON ai_tool_log(tenant_id, created_at);

        CREATE TABLE IF NOT EXISTS ai_usage_daily (
          tenant_id INTEGER NOT NULL,
          day TEXT NOT NULL,
          requests INTEGER NOT NULL DEFAULT 0,
          tokens_in INTEGER NOT NULL DEFAULT 0,
          tokens_out INTEGER NOT NULL DEFAULT 0,
          cost_cents REAL NOT NULL DEFAULT 0,
          PRIMARY KEY (tenant_id, day)
        );

        CREATE TABLE IF NOT EXISTS ai_insights (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          kind TEXT NOT NULL,
          severity TEXT NOT NULL DEFAULT 'info',
          subject_type TEXT NOT NULL DEFAULT '',
          subject_id TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL,
          body TEXT NOT NULL DEFAULT '',
          data_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_ai_insights_tenant_kind ON ai_insights(tenant_id, kind, created_at);

        CREATE TABLE IF NOT EXISTS kb_categories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          UNIQUE(tenant_id, name)
        );

        CREATE TABLE IF NOT EXISTS kb_articles (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id) ON DELETE CASCADE,
          category_id INTEGER REFERENCES kb_categories(id) ON DELETE SET NULL,
          title TEXT NOT NULL,
          slug TEXT NOT NULL,
          summary TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'published',
          views INTEGER NOT NULL DEFAULT 0,
          helpful_count INTEGER NOT NULL DEFAULT 0,
          not_helpful_count INTEGER NOT NULL DEFAULT 0,
          author_id INTEGER,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(tenant_id, slug)
        );
        CREATE INDEX IF NOT EXISTS idx_kb_articles_tenant_status ON kb_articles(tenant_id, status);
        CREATE INDEX IF NOT EXISTS idx_kb_articles_category ON kb_articles(category_id);
      `);
      const perm = db.prepare('INSERT OR IGNORE INTO permissions (role, permission) VALUES (?, ?)');
      for (const role of ['billing', 'support', 'technician']) {
        perm.run(role, 'ai.use');
        perm.run(role, 'kb.read');
      }
      for (const role of ['billing', 'support']) perm.run(role, 'kb.write');
      perm.run('technician', 'kb.read');
    },
  },
  {
    version: 14,
    name: 'asset_assignments_tenant_id',
    up() {
      addColumn('asset_assignments', 'tenant_id', 'INTEGER NOT NULL DEFAULT 1');
      db.exec(`
        UPDATE asset_assignments
          SET tenant_id = COALESCE((SELECT i.tenant_id FROM inventory_items i WHERE i.id = asset_assignments.item_id), 1)
          WHERE tenant_id != COALESCE((SELECT i.tenant_id FROM inventory_items i WHERE i.id = asset_assignments.item_id), 1);
        CREATE INDEX IF NOT EXISTS idx_asset_assignments_tenant ON asset_assignments(tenant_id, status);
      `);
    },
  },
  {
    version: 15,
    name: 'kb_demo_content',
    up() {
      const ts = now();
      const cat = db.prepare('INSERT OR IGNORE INTO kb_categories (tenant_id, name, description, sort_order, created_at) VALUES (?, ?, ?, ?, ?)');
      cat.run(1, 'Getting Started', 'Account setup, portal access and connection basics', 1, ts);
      cat.run(1, 'Troubleshooting', 'Diagnose common connectivity and equipment problems', 2, ts);
      cat.run(1, 'Billing & Payments', 'Invoices, payment methods and billing cycle questions', 3, ts);
      const catId = (name) => db.prepare('SELECT id FROM kb_categories WHERE tenant_id = 1 AND name = ?').get(name)?.id || null;
      const art = db.prepare(`INSERT OR IGNORE INTO kb_articles
        (tenant_id, category_id, title, slug, summary, body, tags, status, author_id, created_at, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, 'published', 1, ?, ?)`);
      art.run(catId('Getting Started'), 'How to sign in to the customer portal',
        'portal-sign-in',
        'Use your account number or PPPoE username and password to access invoices and tickets.',
        'Open the Customer Portal from the login screen. Enter your account number (or PPPoE username) and your portal password. If you have forgotten your password, contact support with your account number for a secure reset. From the portal you can view invoices, pay online (when enabled), check data usage, and open support tickets.',
        'portal,login,account,password', ts, ts);
      art.run(catId('Troubleshooting'), 'Internet connection is down: first checks',
        'internet-down-first-checks',
        'Power-cycle your router, check the fiber/ONT lights, and look for area outages before calling support.',
        '1. Check the power and PON/LOS lights on your ONT/router. A red LOS light usually means the fiber signal is missing. 2. Power-cycle the ONT and router for 30 seconds. 3. Check the public status page or portal for active outages in your area. 4. Verify your PPPoE username is configured on the router. 5. If the problem persists, open a support ticket with the LED status and your account number.',
        'internet,outage,ont,router,pppoe,los', ts, ts);
      art.run(catId('Billing & Payments'), 'Understanding your invoice and due date',
        'understanding-invoice-due-date',
        'Invoices include your monthly plan, discounts, tax, and payments received. Pay before the due date to avoid suspension.',
        'Each billing cycle generates an invoice on your billing day showing the plan charge, any extra items, discount, tax and total. Payments recorded against the invoice reduce the balance due. Invoices past their due date may be followed by automated dunning reminders and eventual service suspension. Open the invoice in the customer portal or request a PDF copy from support.',
        'invoice,billing,due date,payment,tax', ts, ts);
    },
  },
  {
    version: 16,
    name: 'password_history_and_security_settings',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS password_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          password_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_password_history_user ON password_history(user_id, id DESC);
        CREATE INDEX IF NOT EXISTS idx_password_history_tenant ON password_history(tenant_id);
      `);
      db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('security_password_history', '5')").run();
    },
  },
  {
    version: 17,
    name: 'external_api_usage_tracking',
    up() {
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_request_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tenant_id INTEGER NOT NULL DEFAULT 1,
          api_key_id INTEGER REFERENCES api_keys(id) ON DELETE SET NULL,
          method TEXT NOT NULL,
          path TEXT NOT NULL,
          status_code INTEGER NOT NULL,
          latency_ms INTEGER NOT NULL DEFAULT 0,
          ip_address TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_api_request_log_key_created ON api_request_log(api_key_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_api_request_log_tenant_created ON api_request_log(tenant_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id);
      `);
    },
  },
];

  function runMigrations() {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )`);
    const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
    const results = [];
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      db.exec('BEGIN IMMEDIATE');
      try {
        m.up();
        db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(m.version, m.name, now());
        db.exec('COMMIT');
        results.push({ version: m.version, name: m.name, status: 'applied' });
      } catch (err) {
        db.exec('ROLLBACK');
        throw new Error(`Migration v${m.version} (${m.name}) failed: ${err.message}`);
      }
    }
    return results;
  }

  function migrationStatus() {
    const applied = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    return {
      current_version: applied.length ? applied[applied.length - 1].version : 0,
      latest_version: MIGRATIONS[MIGRATIONS.length - 1].version,
      applied,
    };
  }

  return { runMigrations, migrationStatus, tableExists, columnExists, addColumn, MIGRATIONS };
}
