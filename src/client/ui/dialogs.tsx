// In-website dialogs (confirm / prompt / alert) and toasts, opened with
// simple async functions: `if (await confirmDialog({...})) ...`
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Icon } from './Icon';
import { useFadeOut } from './motion';
import { slideInOncePainted, SMALL, useSwipeDown } from './touch';

export function Modal({ title, children, onClose, footer, width = 460, className = '' }: { title?: ReactNode; children: ReactNode; onClose: () => void; footer?: ReactNode; width?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useFadeOut(ref);
  useSwipeDown(sheet, onClose, SMALL);
  useLayoutEffect(() => slideInOncePainted(sheet.current!), []);
  useEffect(clearToasts, []); // on phones they'd sit on top of the buttons
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return (
    <div ref={ref} className="modal-backdrop" onPointerDown={(e) => { if (!sheet.current?.contains(e.target as Node)) onClose(); }}>
      <div className="modal-shade" />
      <div ref={sheet} className={`modal ${className}`} style={{ maxWidth: width }} role="dialog" aria-modal="true">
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

/** Show a dialog from plain code. `render` gets a function that closes it with a result. */
export function mountDialog<T>(render: (done: (v: T) => void) => ReactNode): Promise<T> {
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
  });
}

export function confirmDialog(o: { title: string; message: ReactNode; confirm?: string; cancel?: string; danger?: boolean }): Promise<boolean> {
  return mountDialog<boolean>((done) => (
    <Modal title={o.title} onClose={() => done(false)}
      footer={<>
        <button className="btn" onClick={() => done(false)}>{o.cancel ?? 'Cancel'}</button>
        <button className={`btn ${o.danger ? 'btn-danger' : 'btn-primary'}`} autoFocus onClick={() => done(true)}>{o.confirm ?? 'OK'}</button>
      </>}>
      <div className="dialog-message">{o.message}</div>
    </Modal>
  ));
}

export function alertDialog(o: { title: string; message: ReactNode; ok?: string }): Promise<void> {
  return mountDialog<void>((done) => (
    <Modal title={o.title} onClose={() => done()} footer={<button className="btn btn-primary" autoFocus onClick={() => done()}>{o.ok ?? 'OK'}</button>}>
      <div className="dialog-message">{o.message}</div>
    </Modal>
  ));
}

function PromptBody({ o, done }: { o: PromptOptions; done: (v: string | null) => void }) {
  const [v, setV] = useState(o.value ?? '');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.select(); }, []);
  return (
    <Modal title={o.title} onClose={() => done(null)}
      footer={<>
        <button className="btn" onClick={() => done(null)}>Cancel</button>
        <button className="btn btn-primary" disabled={!v.trim()} onClick={() => done(v.trim())}>{o.confirm ?? 'Save'}</button>
      </>}>
      {o.message && <p className="muted small" style={{ marginTop: 0 }}>{o.message}</p>}
      <label className="field">
        <span>{o.label}</span>
        <input ref={ref} className="input" value={v} placeholder={o.placeholder} autoFocus onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) done(v.trim()); }} />
      </label>
    </Modal>
  );
}

interface PromptOptions { title: string; label: string; value?: string; confirm?: string; placeholder?: string; message?: string }
export function promptDialog(o: PromptOptions): Promise<string | null> {
  return mountDialog<string | null>((done) => <PromptBody o={o} done={done} />);
}

// ---------------------------------------------------------------------------
// Toasts

let toastHost: HTMLDivElement | null = null;
/** Take away leftover messages (not errors) when something new opens. */
export function clearToasts() { toastHost?.querySelectorAll('.toast:not(.toast-error)').forEach((t) => t.classList.remove('show')); }
export function toast(message: string, kind: 'info' | 'error' | 'success' = 'info', ms = 3200, action?: { label: string; onClick: () => void }, group = '') {
  // a newer message about the same thing replaces the older one
  if (group) toastHost?.querySelectorAll(`[data-group="${group}"]`).forEach((t) => t.remove());
  if (!toastHost) {
    toastHost = document.createElement('div');
    toastHost.className = 'toast-host';
    toastHost.setAttribute('role', 'status');
    document.body.appendChild(toastHost);
  }
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.dataset.group = group;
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
  /** Small gray words on the right, shown on phones too (shortcuts aren't). */
  note?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}
export type MenuEntry = MenuItem | 'divider';

export function Menu({ x, y, items, onClose, align = 'left' }: { x: number; y: number; items: MenuEntry[]; onClose: () => void; align?: 'left' | 'right' }) {
  const ref = useRef<HTMLDivElement>(null);
  useFadeOut(ref);
  const [pos, setPos] = useState({ x, y });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = { width: el.offsetWidth, height: el.offsetHeight }; // unaffected by the opening animation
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
            {it.note && <span className="menu-note">{it.note}</span>}
            {it.shortcut && <span className="menu-shortcut">{it.shortcut}</span>}
          </button>
        ))}
    </div>
  );
}

// One menu can be open at a time, from anywhere: `showMenu(x, y, items)`.
type OpenMenu = { key: number; x: number; y: number; items: MenuEntry[]; align?: 'left' | 'right' };
let openMenu: (m: OpenMenu | null) => void = () => {};
let menuKey = 0;
export function showMenu(x: number, y: number, items: MenuEntry[], align?: 'left' | 'right') {
  openMenu({ key: ++menuKey, x, y, items, align });
}
/** Open a menu under a button, lined up with its left or right edge. */
export function menuUnder(el: Element, items: MenuEntry[], align: 'left' | 'right' = 'left') {
  const r = el.getBoundingClientRect();
  showMenu(align === 'right' ? r.right : r.left, r.bottom + 6, items, align);
}
export function MenuHost() {
  const [m, setM] = useState<OpenMenu | null>(null);
  useEffect(() => { openMenu = setM; return () => { openMenu = () => {}; }; }, []);
  return m && <Menu key={m.key} x={m.x} y={m.y} align={m.align} items={m.items} onClose={() => setM((now) => (now?.key === m.key ? null : now))} />;
}
