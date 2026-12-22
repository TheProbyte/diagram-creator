// "Make rows": rows of chairs, tables or ready-made sets, placed as one block.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ResourceDef } from '../../shared/types';
import { isChair } from '../../shared/geometry';
import { middlesFor, pieceCount, rowLayout, rowSize, splitRow, type Aisles, type RowLayout, type RowSplit } from '../../shared/rows';
import { gapFor, hasTable } from '../../shared/spacing';
import { SliderField } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/dialogs';
import { reducedMotion, Reveal, Segmented } from '../ui/motion';
import { resourcePreview } from './render';
import { fmtFeet } from './snapping';
import { MAX_AT_ONCE, type EditorStore } from './store';

type Sides = 'straight' | 'angled' | 'aligned';

/** What can be placed: adult chairs first, then other chairs, then the rest in the room's own order. */
export function furnitureList(store: EditorStore) {
  const rs = store.furniture;
  const chairs = rs.filter(isChair).sort((a, b) => Number(/kid/i.test(a.name)) - Number(/kid/i.test(b.name)));
  return [...chairs, ...rs.filter((r) => !isChair(r))];
}

/** Clear space between pieces, in feet: chairs sit close together, tables get room to walk between them. */
const defaultsFor = (r: ResourceDef | undefined, store: EditorStore) => (r && isChair(r)
  ? { rows: 6, perRow: 10, aisles: 1 as Aisles, gap: { x: 0.25, y: 1.5 } }
  : { rows: 3, perRow: 3, aisles: 0 as Aisles, gap: r && hasTable(r, store.lookup) ? gapFor(r, store.tableSpace, store.lookup) : { x: 3, y: 3 } });

export function RowsDialog({ store, startWith, onPlace, onClose }: { store: EditorStore; startWith?: string; onPlace: (resourceId: string, layout: RowLayout) => void; onClose: () => void }) {
  const list = useMemo(() => furnitureList(store), [store.room.resources, store.builtIns]);
  const [id, setId] = useState(() => (list.some((r) => r.id === startWith) ? startWith! : list[0]?.id ?? ''));
  const def = list.find((r) => r.id === id);
  const start = defaultsFor(def, store);
  const [rows, setRowsRaw] = useState(start.rows);
  const [sideOnly, setSideOnly] = useState<number | null>(null); // rows on the sides; null = same as the middle
  const [aisles, setAislesRaw] = useState<Aisles>(start.aisles);
  const [split, setSplitRaw] = useState<RowSplit>(splitRow(start.perRow, start.aisles));
  const [short, setShort] = useState(0); // pieces missing at the back
  const [sides, setSides] = useState<Sides>('straight');
  const [angle, setAngle] = useState(45);
  const [aisleWidth, setAisleWidth] = useState(4);
  const [gap, setGap] = useState(start.gap);
  const [spacing, setSpacing] = useState(false);

  if (!def) return <Modal title="Make rows" onClose={onClose}><p className="dialog-message">This room has no furniture yet.</p></Modal>;

  const chair = isChair(def);
  const two = aisles >= 2, middles = middlesFor(aisles); // straight sections between the two sides
  const each = Math.max(1, Math.ceil(split.middle / middles));
  const totalLabel = chair ? 'Total chairs' : 'Total';
  const perRow = rowSize(split);
  const sideRows = sideOnly ?? rows;
  const total = pieceCount(split, rows, sideRows) - short;

  // Rows, row size and total always agree: changing the shape gives full rows again,
  // changing the total adds rows and leaves the back one part full if needed.
  const setRows = (n: number) => { setRowsRaw(n); setShort(0); };
  const setSplit = (s: RowSplit) => { setSplitRaw(s); setShort(0); };
  const setSideRows = (n: number) => { setSideOnly(n === rows ? null : n); setShort(0); };
  const setTotal = (t: number) => {
    const extra = sideRows - rows; // keep the sides that many rows shorter (or longer) than the middle
    let r = 1;
    while (pieceCount(split, r, Math.max(1, r + extra)) < t) r++;
    const side = Math.max(1, r + extra);
    setRowsRaw(r);
    setSideOnly(side === r ? null : side);
    setShort(pieceCount(split, r, side) - t);
  };
  const setAisles = (a: Aisles) => { setAislesRaw(a); setSideOnly(null); 
    // more sections need more chairs to be worth walking between
    const s = splitRow(Math.max((a >= 3 && chair ? 5 : 1) * (a + 1), perRow), a), m = middlesFor(a);
    setSplit(a >= 2 ? { ...s, middle: Math.max(1, Math.round(s.middle / m)) * m } : s); // the middle sections are all the same size
  };
  const pick = (next: string) => {
    const r = list.find((x) => x.id === next);
    const d = defaultsFor(r, store), usual = defaultsFor(def, store).gap;
    if (gap.x === usual.x && gap.y === usual.y) setGap(d.gap); // each kind of table has its own; keep a gap that was typed in
    if (r && isChair(r) !== chair) {
      setRows(d.rows); setSideOnly(null); setAislesRaw(d.aisles); setSplit(splitRow(d.perRow, d.aisles)); setGap(d.gap);
    }
    setId(next);
  };

  const layout = rowLayout({
    rows, sideRows, split, middles, short, aisleWidth, angle: aisles && sides !== 'straight' ? angle : 0, straightAisle: sides === 'aligned',
    itemW: def.width, itemH: def.height, gapX: gap.x, gapY: gap.y,
  });
  const b = store.bounds;
  const tooBig = !!store.map.imgW && (layout.w * store.ppf > b.maxX - b.minX || layout.h * store.ppf > b.maxY - b.minY);
  const tooMany = total > MAX_AT_ONCE;
  return (
    <Modal title="Make rows" onClose={onClose} width={900} className="rows-modal"
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={tooMany} onClick={() => onPlace(def.id, layout)}><Icon name="plus" size={18} /> Add {total} to the room</button>
      </>}>
      <div className="rows-cols">
        <div className="rows-side">
          <div className="rows-preview">
            <span className="rows-front">Front</span>
            {!tooMany && <RowsPicture def={def} store={store} layout={layout} />}
          </div>
          <p className={`rows-total ${tooBig || tooMany ? 'error-text' : 'muted'}`}>
            {tooMany ? `That's ${total}. Please keep it to ${MAX_AT_ONCE} or fewer at a time.`
              : <>Takes up {fmtFeet(layout.w)} × {fmtFeet(layout.h)}{tooBig && '. That is bigger than this room.'}</>}
          </p>
        </div>

        <div className="rows-controls">
          <label className="field">
            <span className="field-label">What to place</span>
            <select className="input" value={id} onChange={(e) => pick(e.target.value)}>
              {list.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
          </label>
          <div className="field">
            <span className="field-label">Walking aisles{aisles > 2 && <small> · {aisles + 1} sections, {middles} of them straight in the middle</small>}</span>
            <Segmented label="Walking aisles" value={aisles} onChange={setAisles} options={[[0, 'None'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']]} />
          </div>

          <div className={`rows-size ${two ? 'split' : ''}`}>
            <div className="rows-line heads" aria-hidden="true"><i /><span className="field-label">Rows</span><span className="field-label">In each row</span></div>
            <div className="rows-line">
              <b aria-hidden={!two}>{middles > 1 ? 'Each middle' : 'Middle'}</b>
              <Stepper bare label={two ? 'Middle rows' : 'Rows'} value={rows} min={1} max={60} onChange={setRows} />
              <Stepper bare label={two ? 'Middle, in each row' : 'In each row'} value={two ? each : perRow} min={two ? 1 : aisles + 1} max={two ? 40 : 60}
                onChange={(n) => setSplit(two ? { ...split, middle: n * middles } : splitRow(n, aisles))} />
            </div>
            <Reveal open={two}>
              <div className="rows-line">
                <b>Each side</b>
                <Stepper bare label="Side rows" value={sideRows} min={1} max={60} onChange={setSideRows} />
                <Stepper bare label="Each side, in each row" value={split.left} min={1} max={40} onChange={(n) => setSplit({ ...split, left: n, right: n })} />
              </div>
            </Reveal>
            <div className="rows-line sum">
              <b>{totalLabel}</b>
              <Stepper bare label={totalLabel} value={total} min={1} max={MAX_AT_ONCE} onChange={setTotal} />
            </div>
          </div>

          <Reveal open={aisles > 0}>
            <div className="field">
              <span className="field-label">Side sections</span>
              <div className="rows-shapes" role="radiogroup" aria-label="Side sections">
                {([['straight', 'Straight'], ['angled', 'Angled'], ['aligned', 'Angled, straight aisle']] as [Sides, string][]).map(([v, label]) => (
                  <button key={v} role="radio" aria-checked={sides === v} className={sides === v ? 'on' : ''} onClick={() => setSides(v)}>
                    <ShapeIcon sides={v} aisles={aisles || 1} /><span>{label}</span>
                  </button>
                ))}
              </div>
            </div>
          </Reveal>
          <Reveal open={aisles > 0 && sides !== 'straight'}>
            <SliderField label="Angle" value={angle} min={5} max={60} step={5} suffix="°" onChange={setAngle} />
          </Reveal>
          <button className="more-toggle" aria-expanded={spacing} onClick={() => setSpacing(!spacing)}><Icon name="chevronRight" size={16} /> Spacing</button>
          <Reveal open={spacing}>
            <div className={`rows-spacing ${aisles ? 'three' : ''}`}>
              <Stepper label="Rows (ft)" value={gap.y} min={0} max={30} step={0.5} onChange={(y) => setGap({ ...gap, y })} />
              <Stepper label={chair ? 'Chairs (ft)' : 'Each (ft)'} value={gap.x} min={0} max={30} step={0.25} onChange={(x) => setGap({ ...gap, x })} />
              <div className="rows-aisle" {...(aisles ? {} : { inert: '' })}><Stepper label="Aisle (ft)" value={aisleWidth} min={1} max={30} step={0.5} onChange={setAisleWidth} /></div>
            </div>
          </Reveal>
        </div>
      </div>
    </Modal>
  );
}

/** Live preview, drawn on one canvas so a thousand chairs are as quick as ten. Seats glide to their new places. */
function RowsPicture({ def, store, layout }: { def: ResourceDef; store: EditorStore; layout: RowLayout }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 380, h: 400 });
  const at = useRef<{ now: Map<string, number[]>; raf: number }>({ now: new Map(), raf: 0 }); // x, y, turn, see-through for each seat
  useLayoutEffect(() => {
    // measured before the first paint, so opening draws the picture once instead of twice
    const c = ref.current!, seen = (w: number, h: number) => { if (w) setBox((b) => (Math.abs(b.w - w) < 1 && Math.abs(b.h - h) < 1 ? b : { w, h })); };
    seen(c.clientWidth, c.clientHeight);
    const ro = new ResizeObserver(([e]) => seen(e.contentRect.width, e.contentRect.height));
    ro.observe(c);
    return () => { ro.disconnect(); cancelAnimationFrame(at.current.raf); };
  }, []);
  // ready-made sets use their real picture (which fills 86% of its square)
  const src = def.parts?.length || def.shape === 'half' ? resourcePreview(def, store.lookup, 96) : null;
  const img = useMemo(() => { if (!src) return null; const i = new Image(); i.src = src; return i; }, [src]);

  useLayoutEffect(() => {
    const c = ref.current!, ctx = c.getContext('2d')!, dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = box.w * dpr; c.height = box.h * dpr;
    const scale = Math.min(box.w / (layout.w || 1), box.h / (layout.h || 1), 26) * 0.96;
    const w = def.width * scale, h = def.height * scale, sq = Math.max(w, h) / 0.86;
    const edge = document.documentElement.dataset.theme === 'dark' ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.28)';
    const st = at.current, from = st.now, first = !from.size, t0 = performance.now(), ms = first || reducedMotion() ? 0 : 320;
    const to = layout.spots.map((s) => [s.x * scale, s.y * scale, s.rotation]);
    const draw = () => {
      const t = ms ? Math.min(1, (performance.now() - t0) / ms) : 1, e = 1 - (1 - t) ** 3, now = new Map<string, number[]>();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, box.w, box.h);
      ctx.fillStyle = def.color; ctx.strokeStyle = edge; ctx.lineWidth = 0.6;
      layout.spots.forEach((s, i) => {
        const b = to[i], a = from.get(s.key) ?? [b[0], b[1], b[2], 0];
        const p = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e, a[3] + (1 - a[3]) * e];
        if (first) p[3] = 1;
        now.set(s.key, p);
        const r = (p[2] * Math.PI) / 180, cos = Math.cos(r) * dpr, sin = Math.sin(r) * dpr;
        ctx.setTransform(cos, sin, -sin, cos, (box.w / 2 + p[0]) * dpr, (box.h / 2 + p[1]) * dpr);
        ctx.globalAlpha = p[3];
        if (img) { ctx.drawImage(img, -sq / 2, -sq / 2, sq, sq); return; }
        ctx.beginPath();
        if (def.shape === 'circle') ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2); else ctx.rect(-w / 2, -h / 2, w, h);
        ctx.fill();
        if (w > 3) ctx.stroke();
      });
      ctx.globalAlpha = 1;
      st.now = now;
      if (t < 1) st.raf = requestAnimationFrame(draw);
    };
    cancelAnimationFrame(st.raf);
    if (img && !img.complete) img.onload = draw; else draw();
  }, [layoutKey(layout), box, def, img]);
  return <canvas ref={ref} aria-hidden="true" />;
}
/** The layout is worked out again on every render; only redraw when it is really different. */
const layoutKey = (l: RowLayout) => l.spots.map((s) => `${Math.round(s.x * 50)},${Math.round(s.y * 50)},${Math.round(s.rotation)}`).join(' ');

/** Tiny drawing of what each choice does, made with the same layout math as the real thing. */
function ShapeIcon({ sides, aisles }: { sides: Sides; aisles: Aisles }) {
  const l = rowLayout({
    rows: 3, split: aisles >= 2 ? { left: 3, middle: 4, right: 3 } : { left: 4, middle: 0, right: 4 }, middles: aisles >= 3 ? 2 : 1, aisleWidth: 2.6,
    angle: sides === 'straight' ? 0 : 40, straightAisle: sides === 'aligned', itemW: 1, itemH: 1, gapX: 0.12, gapY: 0.9,
  });
  return (
    <svg viewBox={`${-l.w / 2} ${-l.h / 2} ${l.w} ${l.h}`} aria-hidden="true">
      {l.spots.map((s, i) => <rect key={i} x={-0.5} y={-0.5} width={1} height={1} fill="currentColor" transform={`translate(${s.x} ${s.y}) rotate(${s.rotation})`} />)}
    </svg>
  );
}

export function Stepper({ label, bare, value, min, max, step = 1, onChange }: { label: string; bare?: boolean; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // what's being typed, even if not valid yet
  const fit = (v: number) => Math.min(max, Math.max(min, step >= 1 ? Math.round(v) : Math.round(v * 100) / 100));
  const type = (t: string) => {
    setDraft(t);
    const v = Number(t);
    if (t.trim() && Number.isFinite(v) && v >= min) onChange(fit(v));
  };
  return (
    <div className="field">
      {!bare && <span className="field-label">{label}</span>}
      <div className="stepper">
        <button aria-label={`Less: ${label}`} disabled={value <= min} onClick={() => { setDraft(null); onChange(fit(value - step)); }}>−</button>
        <input inputMode="decimal" aria-label={label} value={draft ?? String(value)} onFocus={(e) => e.target.select()} onChange={(e) => type(e.target.value)} onBlur={() => setDraft(null)} />
        <button aria-label={`More: ${label}`} disabled={value >= max} onClick={() => { setDraft(null); onChange(fit(value + step)); }}>+</button>
      </div>
    </div>
  );
}
