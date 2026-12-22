// In-website dialogs (confirm / prompt / alert) and toasts, opened with
// simple async functions: `if (await confirmDialog({...})) ...`
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Icon } from './Icon';

export function Modal({ title, children, onClose, footer, width = 460, className = '' }: { title?: ReactNode; children: ReactNode; onClose: () => void; footer?: ReactNode; width?: number; className?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${className}`} style={{ maxWidth: width }} role="dialog" aria-modal="true">
        {title && (
          <div className="modal-head">
            <h2>{title}</h2>
            <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" /></button>
          </div>
        )}
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

function mount<T>(render: (done: (v: T) => void) => ReactNode, cancelValue: T): Promise<T> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (v: T) => {
      root.unmount();
      host.remove();
      resolve(v);
    };
    root.render(<>{render(done)}</>);
    void cancelValue;
  });
}

export function confirmDialog(o: { title: string; message: ReactNode; confirm?: string; cancel?: string; danger?: boolean }): Promise<boolean> {
  return mount<boolean>((done) => (
    <Modal title={o.title} onClose={() => done(false)}
      footer={<>
        <button className="btn" onClick={() => done(false)}>{o.cancel ?? 'Cancel'}</button>
        <button className={`btn ${o.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus onClick={() => done(true)}>{o.confirm ?? 'OK'}</button>
      </>}>
      <div className="dialog-message">{o.message}</div>
    </Modal>
  ), false);
}

export function alertDialog(o: { title: string; message: ReactNode; ok?: string }): Promise<void> {
  return mount<void>((done) => (
    <Modal title={o.title} onClose={() => done()} footer={<button className="btn btn-primary" autoFocus onClick={() => done()}>{o.ok ?? 'OK'}</button>}>
      <div className="dialog-message">{o.message}</div>
    </Modal>
  ), undefined);
}

function PromptBody({ o, done }: { o: { title: string; label: string; value?: string; confirm?: string; placeholder?: string }; done: (v: string | null) => void }) {
  const [v, setV] = useState(o.value ?? '');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <Modal title={o.title} onClose={() => done(null)}
      footer={<>
        <button className="btn" onClick={() => done(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={!v.trim()} onClick={() => done(v.trim())}>{o.confirm ?? 'Save'}</button>
      </>}>
      <label className="field">
        <span>{o.label}</span>
        <input ref={ref} className="input" value={v} placeholder={o.placeholder} autoFocus onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) done(v.trim()); }} />
      </label>
    </Modal>
  );
}

export function promptDialog(o: { title: string; label: string; value?: string; confirm?: string; placeholder?: string }): Promise<string | null> {
  return mount<string | null>((done) => <PromptBody o={o} done={done} />, null);
}

// ---------------------------------------------------------------------------
// Toasts

let toastHost: HTMLDivElement | null = null;
export function toast(message: string, kind: 'info' | 'error' | 'success' = 'info', ms = 3200, action?: { label: string; onClick: () => void }) {
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toast-host';
    toastHost.setAttribute('role', 'status');
    document.body.appendChild(toastHost);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.textContent = message;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { el.remove(); action.onClick(); };
    el.appendChild(b);
  }
  toastHost.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, ms);
}

// ---------------------------------------------------------------------------
// Dropdown / context menu

export interface MenuItem {
  label: string;
  icon?: import('./Icon').IconName;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}
export type MenuEntry = MenuItem | 'divider';

export function Menu({ x, y, items, onClose, align = 'left' }: { x: number; y: number; items: MenuEntry[]; onClose: () => void; align?: 'left' | 'right' }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let nx = align === 'right' ? x - r.width : x;
    let ny = y;
    if (nx + r.width > window.innerWidth - 8) nx = window.innerWidth - r.width - 8;
    if (ny + r.height > window.innerHeight - 8) ny = Math.max(8, y - r.height);
    setPos({ x: Math.max(8, nx), y: Math.max(8, ny) });
  }, [x, y, align]);
  useEffect(() => {
    const down = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    const t = setTimeout(() => window.addEventListener('pointerdown', down, true));
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', onClose);
    return () => {
      clearTimeout(t);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="menu" style={{ left: pos.x, top: pos.y }} role="menu" onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === 'divider' ? <div key={i} className="menu-divider" /> : (
          <button key={i} role="menuitem" className={`menu-item ${it.danger ? 'danger' : ''}`} disabled={it.disabled}
            onClick={() => { onClose(); it.onSelect(); }}>
            {it.icon && <Icon name={it.icon} size={17} />}
            <span className="menu-label">{it.label}</span>
            {it.shortcut && <span className="menu-shortcut">{it.shortcut}</span>}
          </button>
        ))}
    </div>
  );
}
