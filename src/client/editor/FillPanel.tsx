// "Fill an area": pick what goes in the box that was drawn on the floor. The room shows the result live.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ResourceDef } from '../../shared/types';
import { countSeats, isChair } from '../../shared/geometry';
import type { Aisles } from '../../shared/rows';
import { ARM_SPAN, gapFor, hasTable, WHEELCHAIR } from '../../shared/spacing';
import { Icon } from '../ui/Icon';
import { Segmented } from '../ui/motion';
import type { CanvasEngine } from './engine';
import { furnitureList, Stepper } from './RowsDialog';
import { fmtFeet } from './snapping';
import { MAX_AT_ONCE, type EditorStore } from './store';

const TURNS = ['up', 'right', 'down', 'left'];

export function TableSpace({ store }: { store: EditorStore }) {
  return <Segmented label="Space between tables" value={store.tableSpace} onChange={(v) => store.setTableSpace(v)}
    options={[[ARM_SPAN, <>Normal <small>{fmtFeet(ARM_SPAN)}</small></>], [WHEELCHAIR, <>Wheelchair <small>{fmtFeet(WHEELCHAIR)}</small></>]]} />;
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
function describe(def: ResourceDef, n: number, seats: number, table: boolean) {
  if (isChair(def)) return many(n, 'chair');
  return `${many(n, table ? 'table' : 'piece')}${seats ? ` · ${many(seats, 'seat')}` : ''}`;
}

export function FillPanel({ store, engine, startWith, onPlaced }: { store: EditorStore; engine: CanvasEngine | null; startWith?: string; onPlaced: (n: number) => void }) {
  const list = useMemo(() => furnitureList(store), [store.room.resources]);
  const [id, setId] = useState(() => (list.some((r) => r.id === startWith) ? startWith! : list[0]?.id ?? ''));
  const [aisles, setAisles] = useState<Aisles>(0);
  const [turn, setTurn] = useState(0);
  const [rowGap, setRowGap] = useState(1.5);
  const [gap, setGap] = useState(2);
  const [, redraw] = useState(0);
  const def = list.find((r) => r.id === id);
  const chair = !!def && isChair(def), table = !!def && hasTable(def, store.lookup);

  // Recomputed as the box is dragged, without re-rendering the rest of the editor.
  const plan = useMemo(() => {
    let last: { key: unknown[]; skipped: number } | null = null;
    return () => {
      const b = store.fillBox;
      const key = [b?.minX, b?.minY, b?.maxX, b?.maxY, store.items, store.room, store.tableSpace];
      if (last && key.every((k, i) => k === last!.key[i])) return false;
      const r = def ? store.planFill(def.id, { aisles: chair ? aisles : 0, aisleWidth: 4, turn: turn * 90, gap: table ? gapFor(def, store.tableSpace, store.lookup) : chair ? { x: 0.25, y: rowGap } : { x: gap, y: gap } }) : { items: [], skipped: 0 };
      last = { key, skipped: r.skipped };
      const over = r.items.length > MAX_AT_ONCE;
      store.fillPreview = over ? [] : r.items;
      store.fillText = !b || !def ? '' : over ? `${r.items.length} is too many` : describe(def, r.items.length, countSeats(r.items, store.lookup), table);
      result.skipped = r.skipped;
      result.tooMany = over ? r.items.length : 0;
      return true;
    };
  }, [store, def, aisles, turn, rowGap, gap, chair, table]);
  const result = useMemo(() => ({ skipped: 0, tooMany: 0 }), [store]);

  plan(); // right now, so the numbers below match
  useEffect(() => { store.requestDraw(); }, [plan, store.tableSpace]);
  useEffect(() => {
    const off = store.onDraw(() => { plan(); redraw((n) => n + 1); });
    return () => { off(); };
  }, [store, plan]);

  // sits at the bottom, or at the top when that covers less of the box
  const box = store.fillBox, panel = useRef<HTMLElement>(null);
  const [atTop, setAtTop] = useState(false);
  useLayoutEffect(() => {
    if (!engine || !box || !panel.current || store.fillDragging) return;
    const tall = panel.current.offsetHeight + 24, view = engine.canvas.clientHeight;
    const below = engine.toScreen(0, box.maxY).y - (view - tall), above = tall - engine.toScreen(0, box.minY).y;
    setAtTop(below > 0 && above < below);
  }, [engine, box, def, store.fillDragging]);
  if (!def || !box) return null;
  const n = store.fillPreview.length;
  return (
    <section ref={panel} className={`fill-panel ${store.fillDragging ? 'faded' : ''} ${atTop ? 'at-top' : ''}`} aria-label="Fill this area">
      <div className="fill-fields">
        <label className="field fill-what">
          <span className="field-label">Fill with</span>
          <select className="input" value={id} onChange={(e) => setId(e.target.value)}>
            {list.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        {table && <div className="field fill-space"><span className="field-label">Space between tables</span><TableSpace store={store} /></div>}
        {chair && <div className="field fill-aisles"><span className="field-label">Walking aisles</span><Segmented label="Walking aisles" value={aisles} onChange={setAisles} options={[[0, 'None'], [1, '1'], [2, '2'], [3, '3']]} /></div>}
        {chair && <div className="fill-step"><Stepper label="Row space (ft)" value={rowGap} min={0} max={20} step={0.5} onChange={setRowGap} /></div>}
        {!chair && !table && <div className="fill-step"><Stepper label="Space (ft)" value={gap} min={0} max={30} step={0.5} onChange={setGap} /></div>}
        {(def.shape !== 'circle' || !!def.parts?.length) && (
          <div className="field fill-facing">
            <span className="field-label">Facing</span>
            <button className="btn fill-turn" onClick={() => setTurn((turn + 1) % 4)} aria-label={`Facing ${TURNS[turn]}. Turn a quarter turn`}>
              <i style={{ transform: `rotate(${turn * 90 - 90}deg)` }}><Icon name="chevronRight" size={18} /></i> Turn
            </button>
          </div>
        )}
      </div>
      <div className="fill-foot">
        <p aria-live="polite">
          {result.tooMany ? <><b>That's {result.tooMany}</b><small>Make the box smaller. {MAX_AT_ONCE} at a time is the most.</small></>
            : !n ? <><b>Nothing fits here</b><small>{result.skipped ? 'Something is in the way.' : 'Drag a corner to make the box bigger.'}</small></>
            : <><b>{store.fillText}</b><small>{result.skipped ? `${many(result.skipped, 'spot')} left out, something is in the way` : 'Drag a corner to resize'}</small></>}
        </p>
        <button className="btn" onClick={() => store.setTool('select')}>Cancel</button>
        <button className="btn btn-primary" disabled={!n} onClick={() => { if (store.placeFill()) onPlaced(n); }}><Icon name="plus" size={18} /> Add</button>
      </div>
    </section>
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
