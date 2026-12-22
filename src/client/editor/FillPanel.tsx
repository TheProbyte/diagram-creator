// "Fill area": choose what goes in and how it faces, then drag a box on the floor. The room shows the result live.
// In the side panel on computers, along the bottom on phones.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { ResourceDef } from '../../shared/types';
import { countSeats, isChair } from '../../shared/geometry';
import { aisleChoices, buildFill, fillCount, fitFill, hasOffset, withTotal, type FillShape, type FillSize, type Sections, type SectionSize } from '../../shared/fill';
import { ARM_SPAN, gapFor, hasTable, WHEELCHAIR } from '../../shared/spacing';
import { SliderField } from '../ui/fields';
import { clearToasts } from '../ui/dialogs';
import { Icon } from '../ui/Icon';
import { Reveal, Segmented } from '../ui/motion';
import type { CanvasEngine } from './engine';
import { fmtFeet } from './snapping';
import { MAX_AT_ONCE, type EditorStore, type FillChoices, type FillPlan } from './store';

const TURNS = ['up', 'right', 'down', 'left'];
const SECTIONS: [Sections, string][] = [['middle', 'Straight'], ['left', 'Left side'], ['right', 'Right side'], ['both', 'Both sides'], ['all', 'All three']];

/** What can be placed: adult chairs first, then other chairs, then the rest in the room's own order. */
export function furnitureList(store: EditorStore) {
  const rs = store.furniture;
  const chairs = rs.filter(isChair).sort((a, b) => Number(/kid/i.test(a.name)) - Number(/kid/i.test(b.name)));
  return [...chairs, ...rs.filter((r) => !isChair(r))];
}

export function TableSpace({ store }: { store: EditorStore }) {
  return <Segmented label="Space between tables" value={store.tableSpace} onChange={(v) => store.setTableSpace(v)}
    options={[[ARM_SPAN, <>Normal <small>{fmtFeet(ARM_SPAN)}</small></>], [WHEELCHAIR, <>Wheelchair <small>{fmtFeet(WHEELCHAIR)}</small></>]]} />;
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
export function describe(def: ResourceDef, n: number, seats: number, table: boolean) {
  if (isChair(def)) return many(n, 'chair');
  return `${many(n, table ? 'table' : 'piece')}${seats ? ` · ${many(seats, 'seat')}` : ''}`;
}

const NONE: FillPlan = { items: [], skipped: 0, needsDepth: false, needsFront: 0, level: false, line: null, made: null, recipe: null };

export function FillPanel({ store, engine, startWith, phone, onPlaced }: { store: EditorStore; engine: CanvasEngine | null; startWith?: string; phone: boolean; onPlaced: (n: number, resourceId: string) => void }) {
  const editing = store.fillEdit?.recipe;
  const list = useMemo(() => {
    const rs = furnitureList(store), was = editing && store.lookup(editing.resourceId);
    return was && !rs.some((r) => r.id === was.id) ? [was, ...rs] : rs; // no longer in the room's list, but still in this diagram
  }, [store.room.resources, store.builtIns, editing]);
  const [id, setId] = useState(() => [editing?.resourceId, startWith, store.fillLast].find((x) => list.some((r) => r.id === x)) ?? list[0]?.id ?? '');
  const [o, setO] = useState(store.fillChoices); // carried over to the next box, so sections match
  const set = (patch: Partial<FillChoices>) => setO((was) => (store.fillChoices = { ...was, ...patch }));
  const [more, setMore] = useState(!!editing);
  const [spacing, setSpacing] = useState(false);
  const [, redraw] = useState(0);
  const def = list.find((r) => r.id === id);
  const chair = !!def && isChair(def), table = !!def && hasTable(def, store.lookup);
  const isAngled = o.sections !== 'middle';
  const choices = aisleChoices(o.sections);
  const aisles = choices.length ? choices.find((a) => a === (o.sections === 'all' ? o.aislesAll : isAngled ? o.aislesSide : o.aisles)) ?? choices[0] : 0;

  // Recomputed as the box is dragged, without re-rendering the rest of the editor.
  const result = useMemo(() => ({ plan: NONE, tooMany: 0 }), [store]);
  const plan = useMemo(() => {
    let last: unknown[] | null = null;
    return () => {
      const b = store.fillBox;
      const key = [store.fillFixed, b?.minX, b?.minY, b?.maxX, b?.maxY, store.items, store.room, store.tableSpace];
      if (last && key.every((k, i) => k === last![i])) return false;
      last = key;
      const gap = !def ? { x: 0, y: 0 } : table ? gapFor(def, store.tableSpace, store.lookup) : chair ? { x: o.chairGap, y: o.rowGap } : { x: o.gap, y: o.gap };
      const r = !def ? NONE : store.planFill(def.id, {
        sections: o.sections, angle: o.angle, slanted: o.slanted, offset: o.offset, aisles, aisleWidth: o.aisleWidth, gapX: gap.x, gapY: gap.y,
      }, o.middleGap, o.turn);
      const over = r.items.length > MAX_AT_ONCE;
      store.fillPreview = over ? [] : r.items;
      store.fillLine = over || !r.items.length ? null : r.line;
      store.fillText = !r.made || !def ? '' : over ? `${r.items.length} is too many` : describe(def, r.items.length, countSeats(r.items, store.lookup), table);
      result.plan = r;
      result.tooMany = over ? r.items.length : 0;
      return true;
    };
  }, [store, def, o, aisles, chair, table, result]);

  plan(); // right now, so the numbers below match
  useEffect(() => { store.requestDraw(); }, [plan, store.tableSpace]);
  useEffect(() => {
    const off = store.onDraw(() => { plan(); redraw((n) => n + 1); });
    return () => { off(); };
  }, [store, plan]);

  // phones: the room moves into the space above the panel, with the box in view
  const panel = useRef<HTMLElement>(null), dragging = store.fillDragging;
  useEffect(() => {
    if (!phone || !engine || dragging) return;
    const t = setTimeout(() => { if (panel.current) engine.coverBottom(panel.current.offsetHeight, store.fillBox); }, more ? 300 : 60); // once the options have opened
    return () => clearTimeout(t);
  }, [phone, engine, more, dragging, o.sections]);
  useEffect(() => () => engine?.coverBottom(0), [engine]);
  useEffect(() => clearToasts(), []); // they would cover the buttons
  if (!def) return <section className="fill-panel" aria-label="Fill area"><p className="muted">This room has no furniture yet.</p></section>;

  const n = store.fillPreview.length, r = result.plan, sizes = r.made?.size, one = sizes && !sizes.short && [sizes.middle, sizes.left, sizes.right].filter(Boolean).length === 1 ? sizes.middle ?? sizes.left ?? sizes.right : null;
  const resize = (size: FillSize) => { if (r.made) { store.fillFixed = { ...r.made, size }; store.requestDraw(); } };
  const [big, small] = result.tooMany ? [`That's ${result.tooMany}`, `Make it smaller. ${MAX_AT_ONCE} at a time is the most.`]
    : !r.made && !store.fillBox ? [phone ? 'Drag a box' : 'Drag a box on the floor', phone ? 'on the floor' : 'It fills up as you drag']
    : !n ? ['Nothing fits here', r.skipped ? 'Something is in the way.' : 'Drag a corner to make the box bigger.']
    : [store.fillText, r.skipped ? `${many(r.skipped, 'spot')} left out, something is in the way`
      : r.needsFront > 0.3 ? `Drag the front of the box ${fmtFeet(r.needsFront)} farther forward to line up with the front row`
      : r.level ? 'Lined up with the front row'
      : r.needsDepth ? 'Make the box deeper for longer rows'
      : one ? `${many(one.rows, 'row')} of ${one.n}` : editing ? 'Change anything you like' : 'Drag a corner to resize'];

  const what = (
    <label className="field fill-what">
      <span className="field-label">Fill with</span>
      <select className="input" value={id} onChange={(e) => { store.fillLast = e.target.value; setId(e.target.value); }}>
        {list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
      </select>
    </label>
  );
  const shapes = (
    <div className="field">
      <span className="field-label">Seating sections</span>
      <div className="fill-shapes" role="radiogroup" aria-label="Seating sections">
        {SECTIONS.map(([v, label]) => (
          <button key={v} type="button" role="radio" aria-checked={o.sections === v} className={o.sections === v ? 'on' : ''} onClick={() => { store.setFillSections(v); set({ sections: v }); }}>
            <ShapeIcon sections={v} /><span>{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
  const numbers = <Reveal open={!!sizes}>{sizes && <FillNumbers size={sizes} fewest={aisles + 1} unit={chair ? 'chair' : table ? 'table' : 'piece'} onChange={resize} />}</Reveal>;
  const options = <>
    <Reveal open={isAngled}>
      <SliderField label="Angle" value={o.angle} min={5} max={60} step={5} suffix="°" onChange={(angle) => set({ angle })} />
      <div className="field">
        <span className="field-label">Edge along the aisle</span>
        <Segmented label="Edge along the aisle" value={o.slanted ? 1 : 0} onChange={(v) => set({ slanted: !!v })} options={[[0, 'Straight'], [1, 'Slanted']]} />
      </div>
    </Reveal>
    <Reveal open={choices.length > 0}>
      <div className="field">
        <span className="field-label">{o.sections === 'left' || o.sections === 'right' ? 'Walking aisles inside it' : 'Walking aisles'}</span>
        {choices.length > 0 && <Segmented key={choices.length} label="Walking aisles" value={aisles} onChange={(a) => set(o.sections === 'all' ? { aislesAll: a } : isAngled ? { aislesSide: a } : { aisles: a })}
          options={choices.map((a) => [a, a ? String(a) : 'None'])} />}
      </div>
    </Reveal>
    <Reveal open={o.sections === 'both' && !r.level && !r.needsFront}>
      <div className="fill-step"><Stepper label="Space in the middle (ft)" value={o.middleGap} min={1} max={200} step={1} onChange={(middleGap) => { if (store.fillFixed) store.fillFixed = { ...store.fillFixed, gap: middleGap }; set({ middleGap }); }} /></div>
    </Reveal>
    <Reveal open={hasOffset(o.sections)}>
      <button type="button" className="switch-row boxed" role="switch" aria-checked={o.offset} onClick={() => set({ offset: !o.offset })}>
        <span><b>{o.sections === 'all' ? 'Offset the middle rows' : 'Offset every other row'}</b><small>Every other row half a {chair ? 'chair' : 'space'} over, so nobody is right behind someone</small></span>
        <i />
      </button>
    </Reveal>
    {table && <div className="field"><span className="field-label">Space between tables</span><TableSpace store={store} /></div>}
    <button type="button" className="more-toggle" aria-expanded={spacing} onClick={() => setSpacing(!spacing)}><Icon name="chevronRight" size={16} /> Spacing and direction</button>
    <Reveal open={spacing}>
      <div className="fill-steps">
        {chair && <Stepper label="Rows (ft)" value={o.rowGap} min={0} max={20} step={0.5} onChange={(rowGap) => set({ rowGap })} />}
        {chair && <Stepper label="Chairs (ft)" value={o.chairGap} min={0} max={20} step={0.25} onChange={(chairGap) => set({ chairGap })} />}
        {!chair && !table && <Stepper label="Space (ft)" value={o.gap} min={0} max={30} step={0.5} onChange={(gap) => set({ gap })} />}
        <Stepper label="Aisle (ft)" value={o.aisleWidth} min={1} max={30} step={0.5} onChange={(aisleWidth) => set({ aisleWidth })} />
        <div className="field">
          <span className="field-label">Facing</span>
          <button type="button" className="btn fill-turn" onClick={() => { store.turnFill(); set({ turn: (o.turn + 1) % 4 }); }} aria-label={`Facing ${TURNS[o.turn]}. Turn a quarter turn`}>
            <i style={{ transform: `rotate(${o.turn * 90 - 90}deg)` }}><Icon name="chevronRight" size={18} /></i> Turn
          </button>
        </div>
      </div>
    </Reveal>
  </>;
  const foot = (
    <div className="fill-foot">
      <p aria-live="polite"><b>{big}</b><small>{small}</small></p>
      <button className="btn" onClick={() => store.setTool('select')}>Cancel</button>
      <button className="btn btn-primary" disabled={!n} onClick={() => { if (store.placeFill(r.recipe) && !editing) onPlaced(n, def.id); }}>{editing ? <><Icon name="check" size={18} /> Done</> : <><Icon name="plus" size={18} /> Add</>}</button>
    </div>
  );

  if (!phone) return (
    <section ref={panel} className="fill-panel" aria-label="Fill area">
      <h3 className="side-title">{editing ? 'Change this section' : 'Fill area'}</h3>
      {what}{shapes}{numbers}{options}{foot}
    </section>
  );
  return (
    <section ref={panel} className={`fill-panel floating ${store.fillDragging ? 'faded' : ''}`} aria-label="Fill area">
      <div className="fill-top">
        {what}
        <button type="button" className={`btn ${more ? 'active' : ''}`} aria-expanded={more} onClick={() => setMore(!more)}><Icon name="sliders" size={18} /> Options</button>
      </div>
      {shapes}
      <Reveal open={more}><div className="fill-more">{numbers}{options}</div></Reveal>
      {foot}
    </section>
  );
}

/** Small picture of each choice, made with the same layout math as the real thing. The other sections are faint. */
const SHAPE: FillShape = { itemW: 1.5, itemH: 1.5, gapX: 0.3, gapY: 1.1, sections: 'all', aisles: 2, aisleWidth: 1.6, angle: 35, slanted: false, offset: false };
const FIT = fitFill({ ...SHAPE, w: 26, h: 12, middleGap: 0 })!;
const PICTURE = buildFill(SHAPE, FIT.size, 0).map((s) => ({ ...s, x: s.x + FIT.at.x - 13, y: s.y + FIT.at.y - 6 }));
function ShapeIcon({ sections }: { sections: Sections }) {
  const on = (rotation: number) => sections === 'all' || (rotation ? sections === 'both' || sections === (rotation > 0 ? 'left' : 'right') : sections === 'middle');
  return (
    <svg viewBox="-13.5 -6.5 27 13" aria-hidden="true">
      {PICTURE.map((s, i) => <rect key={i} x={-0.75} y={-0.75} width={1.5} height={1.5} rx={0.2} fill="currentColor" opacity={on(s.rotation) ? 1 : 0.18} transform={`translate(${s.x} ${s.y}) rotate(${s.rotation})`} />)}
    </svg>
  );
}

/** How many rows, and how many in each. The two sides change together unless they were made different. */
export function FillNumbers({ size, fewest, unit, onChange }: { size: FillSize; fewest: number; unit: string; onChange: (size: FillSize) => void }) {
  const { middle, left, right } = size, total = fillCount(size), things = unit === 'chair' ? 'Seats' : unit === 'table' ? 'Tables' : 'Pieces';
  const same = !!left && !!right && left.rows === right.rows && left.n === right.n, alone = [middle, left, right].filter(Boolean).length === 1;
  const lines: [string, SectionSize | undefined, (p: SectionSize) => FillSize][] = [
    ['Middle', middle, (p) => ({ ...size, middle: p })],
    ...(same ? [['Side', left, (p: SectionSize) => ({ ...size, left: p, right: p })] as [string, SectionSize, (p: SectionSize) => FillSize]]
      : [['Left', left, (p: SectionSize) => ({ ...size, left: p })], ['Right', right, (p: SectionSize) => ({ ...size, right: p })]] as [string, SectionSize | undefined, (p: SectionSize) => FillSize][]),
  ];
  return (
    <div className="fill-numbers" role="group" aria-label="Rows and seats">
      {lines.map(([name, p, put]) => {
        if (!p) return null;
        const set = (patch: Partial<SectionSize>) => onChange({ ...put({ ...p, ...patch }), short: 0 });
        return <Fragment key={name}>
          <Stepper label={alone ? 'Rows' : `${name} rows`} value={p.rows} min={1} max={200} onChange={(rows) => set({ rows })} />
          <Stepper label={`${things} per row`} aria={alone ? undefined : `${name} ${things.toLowerCase()} per row`} value={p.n} min={alone ? Math.min(fewest, p.n) : 1} max={200} onChange={(n) => set({ n })} />
        </Fragment>;
      })}
      <Stepper label={`Total ${unit}s`} value={total} min={1} max={MAX_AT_ONCE} onChange={(t) => onChange(withTotal(size, t))} />
    </div>
  );
}

export function Stepper({ label, aria = label, value, min, max, step = 1, onChange }: { label: string; aria?: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // what's being typed, even if not valid yet
  const fit = (v: number) => Math.min(max, Math.max(min, step >= 1 ? Math.round(v) : Math.round(v * 100) / 100));
  const type = (t: string) => {
    setDraft(t);
    const v = Number(t);
    if (t.trim() && Number.isFinite(v) && v >= min) onChange(fit(v));
  };
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="stepper">
        <button type="button" aria-label={`Less: ${aria}`} disabled={value <= min} onClick={() => { setDraft(null); onChange(fit(value - step)); }}>−</button>
        <input inputMode="decimal" aria-label={aria} value={draft ?? String(value)} onFocus={(e) => e.target.select()} onChange={(e) => type(e.target.value)} onBlur={() => setDraft(null)} />
        <button type="button" aria-label={`More: ${aria}`} disabled={value >= max} onClick={() => { setDraft(null); onChange(fit(value + step)); }}>+</button>
      </div>
    </div>
  );
}

/** Shown on top of the room while walking space is being checked. */
export function SpaceBar({ store }: { store: EditorStore }) {
  const n = store.tightSpots.length;
  return (
    <div className="space-bar" role="status">
      <span className={n ? 'bad' : 'ok'}><Icon name={n ? 'alert' : 'check'} size={16} /> {n ? `${many(n, 'gap')} too small` : 'Tables have room'}</span>
      <TableSpace store={store} />
      <button className="icon-btn" onClick={() => store.setCheckSpace(false)} aria-label="Stop checking walking space" title="Stop checking"><Icon name="close" size={18} /></button>
    </div>
  );
}
