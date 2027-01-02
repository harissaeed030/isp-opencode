import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, Inbox, X } from 'lucide-react';

type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'primary';

const STATUS_TONE: Record<string, Tone> = {
  active: 'success', paid: 'success', resolved: 'success', closed: 'success', accepted: 'success',
  pending: 'warning', partial: 'warning', waiting: 'warning', maintenance: 'warning',
  suspended: 'danger', overdue: 'danger', failed: 'danger', urgent: 'danger', offline: 'danger',
  expired: 'neutral', void: 'neutral', stopped: 'neutral', low: 'neutral',
  in_progress: 'info', open: 'info', draft: 'neutral', high: 'warning', medium: 'info',
  // Phase 14.5 inventory & procurement statuses
  approved: 'info', received: 'success', in_transit: 'info', partially_received: 'warning',
  partially_dispatched: 'warning', assigned: 'success', returned: 'neutral', cancelled: 'danger',
  acknowledged: 'warning', completed: 'success', issued: 'info', in_transfer: 'info',
  available: 'success', damaged: 'danger', defective: 'danger', lost: 'danger', in_transit_serial: 'info',
  in_stock: 'success', out_of_stock: 'danger', low_stock: 'warning', ok: 'success',
  critical: 'danger', info: 'info', warning: 'warning', replaced: 'neutral',
};

export function Badge({ value, label }: { value: string; label?: string }) {
  const tone = STATUS_TONE[value] || 'neutral';
  const text = label || value.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return <span className={`badge badge-${tone}`}><span className="dot" />{text}</span>;
}

export function Modal({ title, onClose, children, footer, large = false }: {
  title: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; large?: boolean;
}) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${large ? 'modal-lg' : ''}`}>
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ title, onClose, children }: {
  title: string; onClose: () => void; children: React.ReactNode;
}) {
  return (
    <div className="drawer-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="drawer">
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <div className="spacer" />
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="modal-body" style={{ flex: 1 }}>{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <div className="form-field"><label>{label}</label>{children}{hint && <div className="hint">{hint}</div>}</div>;
}

export function Empty({ text = 'No records found' }: { text?: string }) {
  return <div className="empty"><Inbox size={32} /><div>{text}</div></div>;
}

export function Pagination({ page, pages, total, limit, onChange }: {
  page: number; pages: number; total: number; limit: number; onChange: (p: number) => void;
}) {
  if (!total) return null;
  const from = (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);
  return <div className="pagination">
    <span>Showing {from}–{to} of {total}</span>
    <div className="row">
      <button className="btn btn-sm" disabled={page <= 1} onClick={() => onChange(page - 1)}><ChevronLeft size={14} /></button>
      <span>Page {page} of {Math.max(1, pages)}</span>
      <button className="btn btn-sm" disabled={page >= pages} onClick={() => onChange(page + 1)}><ChevronRight size={14} /></button>
    </div>
  </div>;
}

export function Confirm({ title, message, onConfirm, onClose }: {
  title: string; message: string; onConfirm: () => void; onClose: () => void;
}) {
  return <Modal title={title} onClose={onClose} footer={
    <>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn btn-danger" onClick={onConfirm}>Confirm</button>
    </>
  }><p style={{ margin: 0 }}>{message}</p></Modal>;
}

type ToastItem = { id: number; message: string; kind: 'success' | 'error' | 'info' };
const ToastCtx = createContext<(message: string, kind?: 'success' | 'error' | 'info') => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((message: string, kind: 'success' | 'error' | 'info' = 'success') => {
    const id = Date.now() + Math.random();
    setItems((prev) => [...prev, { id, message, kind }]);
    setTimeout(() => setItems((prev) => prev.filter((i) => i.id !== id)), 4200);
  }, []);
  return <ToastCtx.Provider value={push}>
    {children}
    <div className="toast-stack">
      {items.map((t) => <div key={t.id} className={`toast ${t.kind}`}>
        {t.kind === 'error' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
        <span>{t.message}</span>
      </div>)}
    </div>
  </ToastCtx.Provider>;
}
