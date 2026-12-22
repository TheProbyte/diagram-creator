import { useEffect, useRef, useState } from 'react';
import type { EventInfo } from '../../shared/types';
import { dayOf, isoDay, WEEKDAYS } from '../ui/dates';
import { Icon } from '../ui/Icon';
import { Modal, alertDialog, confirmDialog } from '../ui/dialogs';
import { formatDate, renderSheet, resourceSummary, sheetFileName } from './sheet';
import type { EditorStore } from './store';

// ---------------------------------------------------------------------------
// Event details form

export function addHour(t: string, delta: number) {
  if (!/^\d\d:\d\d$/.test(t)) return '';
  const [h, m] = t.split(':').map(Number);
  const mins = (((h * 60 + m + delta * 60) % 1440) + 1440) % 1440;
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

/** Same day, the day before, and so on. The actual day comes first when we know it, so it shows on a narrow phone. */
function setupDays(e: EventInfo): [number, string][] {
  return [0, 1, 2, 3, 4, 5, 6].map((n) => {
    const words = n === 0 ? 'Same day' : n === 1 ? 'Day before' : `${n} days before`;
    const day = !n ? '' : e.weekday != null ? WEEKDAYS[(e.weekday - n + 7) % 7] : e.eventDate ? formatDate(shift(e.eventDate, -n), true) : '';
    return [n, day ? `${day} (${words.toLowerCase()})` : words];
  });
}
const shift = (date: string, days: number) => { const d = dayOf(date); d.setDate(d.getDate() + days); return isoDay(d); };

export function EventFields({ value, onChange, showNotes = true, required = false }: { value: EventInfo; onChange: (e: EventInfo) => void; showNotes?: boolean; required?: boolean }) {
  const set = (p: Partial<EventInfo>) => onChange({ ...value, ...p });
  const req = (v: unknown) => (required && !v ? 'missing' : '');
  const weekly = value.weekday != null, before = value.setupDaysBefore ?? 0;
  const wasDate = useRef(value.eventDate); // comes back if "every week" is switched off again
  const [other, setOther] = useState(before > 6);
  const pickDate = other && !weekly && !!value.eventDate;
  return (
    <div className="form-grid">
      <label className={`field span-all ${req(value.eventName)}`}>
        <span className="field-label">Event name{required && ' *'}</span>
        <input className="input" value={value.eventName} onChange={(e) => set({ eventName: e.target.value })} placeholder="e.g. Women's Ministry Brunch" />
      </label>
      <label className={`field span-all ${req(value.ministry)}`}>
        <span className="field-label">Ministry or department{required && ' *'}</span>
        <input className="input" value={value.ministry} onChange={(e) => set({ ministry: e.target.value })} placeholder="e.g. Women's Ministry" />
      </label>
      <label className="check span-all">
        <input type="checkbox" checked={weekly} onChange={(e) => {
          if (e.target.checked) { wasDate.current = value.eventDate; set({ weekday: value.eventDate ? dayOf(value.eventDate).getDay() : 0, eventDate: '', setupDaysBefore: Math.min(before, 6) }); }
          else set({ weekday: null, eventDate: wasDate.current });
        }} />
        <span>This happens every week</span>
      </label>
      {weekly ? (
        <label className="field">
          <span className="field-label">Every</span>
          <select className="input" value={value.weekday!} onChange={(e) => set({ weekday: Number(e.target.value) })}>
            {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
        </label>
      ) : (
        <label className={`field ${req(value.eventDate)}`}>
          <span className="field-label">Event date{required && ' *'}</span>
          <input className="input" type="date" value={value.eventDate} onChange={(e) => set({ eventDate: e.target.value })} />
        </label>
      )}
      <label className={`field ${req(value.startTime)}`}>
        <span className="field-label">Event starts{required && ' *'}</span>
        <input className="input" type="time" value={value.startTime}
          onChange={(e) => {
            const startTime = e.target.value;
            set({ startTime, setupBy: value.setupBy && (value.setupByManual || before > 0) ? value.setupBy : addHour(startTime, -1) });
          }} />
      </label>
      <label className="field">
        <span className="field-label">Set up day</span>
        <select className="input" value={pickDate ? 'other' : before} onChange={(e) => {
          if (e.target.value === 'other') { setOther(true); set({ setupDaysBefore: Math.max(7, before) }); }
          else { setOther(false); set({ setupDaysBefore: Number(e.target.value) }); }
        }}>
          {setupDays(value).map(([n, text]) => <option key={n} value={n}>{text}</option>)}
          {!weekly && value.eventDate && <option value="other">Another day…</option>}
        </select>
      </label>
      <label className={`field ${req(value.setupBy)}`}>
        <span className="field-label">Set up by{required && ' *'}</span>
        <input className="input" type="time" value={value.setupBy} onChange={(e) => set({ setupBy: e.target.value, setupByManual: true })} />
        {!value.setupByManual && !before && <span className="hint">1 hour before the start, unless you change it</span>}
      </label>
      {pickDate && (
        <label className="field span-all">
          <span className="field-label">Set up on</span>
          <input className="input" type="date" max={value.eventDate} value={shift(value.eventDate, -before)}
            onChange={(e) => { if (e.target.value) set({ setupDaysBefore: Math.max(0, Math.round((dayOf(value.eventDate).getTime() - dayOf(e.target.value).getTime()) / 86400_000)) }); }} />
        </label>
      )}
      {showNotes && (
        <label className="field span-all">
          <span className="field-label">Additional setup notes</span>
          <textarea className="input textarea" rows={4} value={value.notes} onChange={(e) => set({ notes: e.target.value })}
            placeholder={'One note per line, for example:\nLeave room near the stage\nKeep the main entrance clear'} />
        </label>
      )}
    </div>
  );
}

export function EventDialog({ store, onClose }: { store: EditorStore; onClose: () => void }) {
  const [v, setV] = useState(store.event);
  return (
    <Modal title="Event details" onClose={onClose} width={560}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" onClick={() => { store.setEvent(v); onClose(); }}>Save details</button>
      </>}>
      <p className="muted small" style={{ marginTop: 0 }}>The event name is also how you find this diagram later. The rest can wait until you download the setup sheet.</p>
      <EventFields value={v} onChange={setV} />
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Export flow: validate → details/notes → render → preview

const missingFrom = (e: EventInfo) => (['eventName', 'ministry', 'startTime', 'setupBy'] as const).filter((k) => !e[k].trim()).length + (e.weekday == null && !e.eventDate ? 1 : 0);

export function ExportFlow({ store, image, onClose }: { store: EditorStore; image: HTMLImageElement | null; onClose: () => void }) {
  const [step, setStep] = useState<'details' | 'rendering' | 'preview'>('details');
  const [ev, setEv] = useState(store.event);
  const [url, setUrl] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [full, setFull] = useState(false);
  const blobRef = useRef<Blob | null>(null);
  const checked = useRef(false);

  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    (async () => {
      if (store.conflicts.size) {
        await alertDialog({ title: "Can't export yet", message: 'One or more resources are overlapping or placed in a restricted area. Please move the highlighted items before exporting your diagram.' });
        onClose();
        return;
      }
      const sum = resourceSummary(store.items, store.lookup);
      if (sum.total === 0) {
        const ok = await confirmDialog({ title: 'No furniture on this diagram', message: 'An empty setup sheet may tell the facilities team that the room should be cleared. Export it anyway?', confirm: 'Export anyway' });
        if (!ok) onClose();
      }
    })();
  }, [store, onClose]);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const missing = missingFrom(ev);
  const fileName = sheetFileName(ev, store.name);

  const generate = async () => {
    if (missing) { setShowErrors(true); return; }
    store.setEvent(ev);
    setStep('rendering');
    await document.fonts?.ready;
    await new Promise((r) => setTimeout(r, 30));
    const failed = () => {
      setStep('details');
      void alertDialog({ title: "Couldn't create the sheet", message: 'Something went wrong while making the picture. Your diagram is safe. Please try again.' });
    };
    let canvas: HTMLCanvasElement;
    try {
      canvas = renderSheet({ items: store.items, lookup: store.lookup, ppf: store.ppf, map: store.map, image, locationId: store.room.locationId, event: ev, diagramName: store.name });
    } catch (e) {
      console.error(e);
      return failed();
    }
    canvas.toBlob((b) => {
      if (!b) return failed();
      blobRef.current = b;
      setUrl(URL.createObjectURL(b));
      setStep('preview');
    }, 'image/png');
  };

  const download = () => {
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  if (step === 'details' || step === 'rendering') {
    return (
      <Modal title="Download setup sheet" onClose={onClose} width={580}
        footer={<>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={step === 'rendering'} onClick={generate}>
            {step === 'rendering' ? 'Creating…' : <><Icon name="check" size={18} /> Create setup sheet</>}
          </button>
        </>}>
        <p className="muted small" style={{ marginTop: 0 }}>Check the event details for the facilities team. Notes are optional — leave them blank to skip.</p>
        {showErrors && missing > 0 && <p className="error-text small">Please fill in the fields marked with *.</p>}
        <EventFields value={ev} onChange={setEv} required={showErrors} />
      </Modal>
    );
  }

  return (
    <>
      <Modal title="Your setup sheet is ready" onClose={onClose} width={760} className="preview-modal"
        footer={<>
          <button className="btn" onClick={() => setFull(true)}><Icon name="expand" size={17} /> Fullscreen</button>
          <button className="btn" onClick={() => url && printImage(url)}><Icon name="print" size={17} /> Print</button>
          <button className="btn btn-primary" onClick={download}><Icon name="download" size={18} /> Download PNG</button>
        </>}>
        <p className="muted small" style={{ marginTop: 0 }}>Download the PNG and attach it to your event request in Rock.</p>
        {url && <img className="sheet-preview" src={url} alt="Setup sheet preview" onClick={() => setFull(true)} />}
      </Modal>
      {full && url && <Lightbox src={url} onClose={() => setFull(false)} />}
    </>
  );
}

export function printImage(url: string) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.open();
  doc.write(`<!doctype html><html><head><title>Setup sheet</title><style>@page{margin:0.4in}html,body{margin:0}img{width:100%;height:auto;display:block}</style></head><body><img src="${url}"></body></html>`);
  doc.close();
  const img = doc.querySelector('img')!;
  const go = () => { iframe.contentWindow!.focus(); iframe.contentWindow!.print(); setTimeout(() => iframe.remove(), 1000); };
  if (img.complete) go(); else img.onload = go;
}

// ---------------------------------------------------------------------------
// Fullscreen preview: fit to screen, wheel/pinch zoom, pan, close on Esc/outside/X.

export function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const v = useRef({ s: 1, fit: 1, x: 0, y: 0, nw: 1, nh: 1 });
  const [, force] = useState(0);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean; pinch?: { d: number; s: number; cx: number; cy: number; vx: number; vy: number } } | null>(null);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);

  const clamp = () => {
    const el = ref.current!;
    const W = el.clientWidth, H = el.clientHeight;
    const s = v.current;
    const iw = s.nw * s.s, ih = s.nh * s.s;
    s.x = iw <= W ? (W - iw) / 2 : Math.min(0, Math.max(W - iw, s.x));
    s.y = ih <= H ? (H - ih) / 2 : Math.min(0, Math.max(H - ih, s.y));
    force((n) => n + 1);
  };
  const fit = () => {
    const el = ref.current!, img = imgRef.current!;
    const s = v.current;
    s.nw = img.naturalWidth; s.nh = img.naturalHeight;
    s.fit = Math.min((el.clientWidth - 32) / s.nw, (el.clientHeight - 32) / s.nh);
    s.s = s.fit;
    clamp();
  };
  const zoom = (f: number, cx: number, cy: number) => {
    const s = v.current;
    const ns = Math.min(s.fit * 8, Math.max(s.fit, s.s * f));
    s.x = cx - ((cx - s.x) / s.s) * ns;
    s.y = cy - ((cy - s.y) / s.s) * ns;
    s.s = ns;
    clamp();
  };

  return (
    <div className="lightbox" ref={ref}
      onWheel={(e) => { const r = ref.current!.getBoundingClientRect(); zoom(Math.exp(-e.deltaY * 0.0018), e.clientX - r.left, e.clientY - r.top); }}
      onPointerDown={(e) => {
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        const s = v.current;
        if (pointers.current.size === 2) {
          const [a, b] = [...pointers.current.values()];
          drag.current = { x: 0, y: 0, vx: s.x, vy: s.y, moved: true, pinch: { d: Math.hypot(a.x - b.x, a.y - b.y), s: s.s, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, vx: s.x, vy: s.y } };
        } else drag.current = { x: e.clientX, y: e.clientY, vx: s.x, vy: s.y, moved: false };
      }}
      onPointerMove={(e) => {
        if (!pointers.current.has(e.pointerId)) return;
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const d = drag.current;
        if (!d) return;
        const s = v.current;
        if (d.pinch && pointers.current.size >= 2) {
          const [a, b] = [...pointers.current.values()];
          const r = ref.current!.getBoundingClientRect();
          const ns = Math.min(s.fit * 8, Math.max(s.fit, d.pinch.s * (Math.hypot(a.x - b.x, a.y - b.y) / d.pinch.d)));
          const cx = d.pinch.cx - r.left, cy = d.pinch.cy - r.top;
          s.x = cx - ((cx - d.pinch.vx) / d.pinch.s) * ns;
          s.y = cy - ((cy - d.pinch.vy) / d.pinch.s) * ns;
          s.s = ns;
          clamp();
          return;
        }
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) d.moved = true;
        s.x = d.vx + e.clientX - d.x;
        s.y = d.vy + e.clientY - d.y;
        clamp();
      }}
      onPointerUp={(e) => {
        pointers.current.delete(e.pointerId);
        const d = drag.current;
        if (pointers.current.size === 0) {
          // a click (not a drag) outside the image closes the preview
          if (d && !d.moved && e.target === ref.current) onClose();
          drag.current = null;
        }
      }}>
      <img ref={imgRef} src={src} alt="Setup sheet" draggable={false} onLoad={fit}
        style={{ transform: `translate(${v.current.x}px, ${v.current.y}px) scale(${v.current.s})`, transformOrigin: '0 0' }} />
      <button className="lightbox-close" onClick={onClose} aria-label="Close preview"><Icon name="close" size={22} /></button>
    </div>
  );
}
