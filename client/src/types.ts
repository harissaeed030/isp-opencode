export type User = {
  id: number; username: string; full_name: string; email: string;
  role: 'admin' | 'billing' | 'support' | 'technician'; active: boolean;
  last_login_at?: string | null; created_at?: string;
};

export type Plan = {
  id: number; name: string; code: string; description: string;
  download_mbps: number; upload_mbps: number; data_cap_gb: number;
  price_cents: number; billing_cycle: string; vlan_id: number | null;
  burst_ratio: number; active: number; subscriber_count?: number; active_count?: number;
  created_at?: string; updated_at?: string;
};

export type NasDevice = {
  id: number; name: string; short_name: string; ip_address: string;
  vendor: string; model: string; type: string; radius_secret_configured?: boolean;
  coa_port: number; location: string; status: string; last_seen_at: string | null;
  subscriber_count?: number; active_sessions?: number;
};

export type Subscriber = {
  id: number; account_no: string; full_name: string; company: string;
  email: string; phone: string; address: string; city: string;
  plan_id: number | null; plan_name?: string | null; plan_code?: string | null;
  price_cents?: number | null; download_mbps?: number | null; upload_mbps?: number | null; vlan_id?: number | null;
  status: 'active' | 'suspended' | 'pending' | 'expired';
  pppoe_username: string; pppoe_password?: string; pppoe_password_set?: boolean; static_ip: string | null;
  mac_address: string | null; nas_id: number | null; nas_name?: string | null;
  nas_short_name?: string | null; connection_type: string; billing_day: number;
  balance_cents: number; joined_at: string; expires_at: string | null;
  notes: string; created_at: string; updated_at: string;
};

export type Invoice = {
  id: number; number: string; subscriber_id: number; account_no?: string; full_name?: string;
  email?: string; phone?: string; address?: string; city?: string; company?: string;
  period_start: string; period_end: string; issue_date: string; due_date: string;
  subtotal_cents: number; tax_cents: number; total_cents: number; paid_cents: number;
  status: string; is_overdue?: boolean; days_overdue?: number; notes: string;
  items?: InvoiceItem[]; payments?: Payment[]; org?: Record<string, string>;
};

export type InvoiceItem = {
  id: number; invoice_id: number; description: string;
  quantity: number; unit_price_cents: number; amount_cents: number;
};

export type Payment = {
  id: number; reference: string; invoice_id: number | null; invoice_number?: string | null;
  subscriber_id: number; account_no?: string; full_name?: string;
  amount_cents: number; method: string; reference_no: string; received_at: string;
  recorded_by?: number | null; recorded_by_name?: string | null; notes: string;
};

export type Session = {
  id: number; session_id: string; subscriber_id: number | null;
  nas_id: number | null; nas_short_name?: string | null; username: string;
  calling_station_id: string; framed_ip_address: string; nas_port: number;
  start_time: string; update_time: string; stop_time: string | null;
  input_octets: number; output_octets: number; duration_sec: number;
  status: string; terminate_cause: string | null;
  account_no?: string; full_name?: string;
};

export type Ticket = {
  id: number; number: string; subscriber_id: number | null;
  account_no?: string; subscriber_name?: string; title: string; description: string;
  category: string; priority: string; status: string;
  assigned_to: number | null; assignee_name?: string | null;
  creator_name?: string | null; due_at: string | null; resolved_at: string | null;
  created_at: string; updated_at: string;
  comments?: TicketComment[];
};

export type TicketComment = {
  id: number; ticket_id: number; user_id: number | null;
  author_name?: string; author_role?: string; body: string; created_at: string;
};

export type Paged<T> = { data: T[]; total: number; page: number; limit: number; pages: number };
export type ApiError = { error: string; details?: unknown };
