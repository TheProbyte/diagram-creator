// "Make rows": rows of chairs, tables or ready-made sets, placed as one block.
import { useMemo, useState } from 'react';
import type { ResourceDef } from '../../shared/types';
import { rowLayout, type Aisles } from '../../shared/rows';
import { Icon } from '../ui/Icon';
import { Modal } from '../ui/dialogs';
import { fmtFeet } from './snapping';
import type { EditorStore } from './store';
import type { RowLayout } from '../../shared/rows';

const MAX_PIECES = 600;
const isChair = (r: ResourceDef) => !r.parts?.length && /chair/i.test(r.name);
/** Clear space between pieces, in feet: chairs sit close together, tables need room to walk. */
const defaultGaps = (r?: ResourceDef) => (r && isChair(r) ? { x: 0.25, y: 1.5 } : { x: 3, y: 3 });

export function RowsDialog({ store, onPlace, onClose }: { store: EditorStore; onPlace: (resourceId: string, layout: RowLayout) => void; onClose: () => void }) {
  const list = useMemo(() => {
    const rs = store.room.resources;
    const chairs = rs.filter(isChair).sort((a, b) => Number(/kid/i.test(a.name)) - Number(/kid/i.test(b.name)));
    return [...chairs, ...rs.filter((r) => !isChair(r))];
  }, [store.room.resources]);
  const [id, setId] = useState(list[0]?.id ?? '');
  const def = list.find((r) => r.id === id);
  const [rows, setRows] = useState(def && isChair(def) ? 6 : 3);
  const [perRow, setPerRow] = useState(def && isChair(def) ? 10 : 3);
  const [aisles, setAisles] = useState<Aisles>(def && isChair(def) ? 1 : 0);
  const [aisleWidth, setAisleWidth] = useState(4);
  const [gap, setGap] = useState(defaultGaps(def));

  const pick = (next: string) => {
    const r = list.find((x) => x.id === next);
    if (r && def && isChair(r) !== isChair(def)) {
      setGap(defaultGaps(r));
      setRows(isChair(r) ? 6 : 3);
      setPerRow(isChair(r) ? 10 : 3);
      setAisles(isChair(r) ? 1 : 0);
    }
    setId(next);
  };

  if (!def) return <Modal title="Make rows" onClose={onClose}><p className="dialog-message">This room has no furniture yet.</p></Modal>;

  const total = rows * perRow;
  const layout = rowLayout({ rows, perRow, aisles, aisleWidth, itemW: def.width, itemH: def.height, gapX: gap.x, gapY: gap.y });
  const b = store.bounds;
  const tooBig = !!store.map.imgW && (layout.w * store.ppf > b.maxX - b.minX || layout.h * store.ppf > b.maxY - b.minY);
  const tooMany = total > MAX_PIECES;
  const chair = isChair(def);
  return (
    <Modal title="Make rows" onClose={onClose} width={560}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={tooMany} onClick={() => onPlace(def.id, layout)}><Icon name="plus" size={18} /> Add {total} to the room</button>
      </>}>
      <label className="field">
        <span className="field-label">What to place</span>
        <select className="input" value={id} onChange={(e) => pick(e.target.value)}>
          {list.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      <div className="rows-grid">
        <Stepper label="Rows" value={rows} min={1} max={60} onChange={setRows} />
        <Stepper label={chair ? 'Chairs in each row' : 'In each row'} value={perRow} min={1} max={60} onChange={setPerRow} />
      </div>
      <div className="field">
        <span className="field-label">Walking aisle</span>
        <div className="segmented" role="radiogroup" aria-label="Walking aisle">
          {([[0, 'None'], [1, 'Center'], [2, 'Two aisles']] as [Aisles, string][]).map(([v, label]) => (
            <button key={v} role="radio" aria-checked={aisles === v} className={aisles === v ? 'on' : ''} onClick={() => setAisles(v)}>{label}</button>
          ))}
        </div>
      </div>
      <div className="rows-grid three">
        <Stepper label="Between rows (ft)" value={gap.y} min={0} max={30} step={0.5} onChange={(y) => setGap({ ...gap, y })} />
        <Stepper label={chair ? 'Between chairs (ft)' : 'Between each (ft)'} value={gap.x} min={0} max={30} step={0.25} onChange={(x) => setGap({ ...gap, x })} />
        {aisles > 0 && <Stepper label="Aisle width (ft)" value={aisleWidth} min={1} max={30} step={0.5} onChange={setAisleWidth} />}
      </div>
      <RowsPreview def={def} layout={layout} />
      <p className={`rows-total ${tooBig || tooMany ? 'error-text' : 'muted'}`}>
        {tooMany ? `That's ${total}. Please keep it to ${MAX_PIECES} or fewer at a time.`
          : <>{total} × {def.name} · takes up {fmtFeet(layout.w)} × {fmtFeet(layout.h)}{tooBig && '. That is bigger than this room.'}</>}
      </p>
    </Modal>
  );
}

function RowsPreview({ def, layout }: { def: ResourceDef; layout: RowLayout }) {
  if (layout.spots.length > MAX_PIECES) return <div className="rows-preview" />;
  const pad = Math.max(layout.w, layout.h) * 0.03;
  return (
    <div className="rows-preview">
      <svg viewBox={`${-layout.w / 2 - pad} ${-layout.h / 2 - pad} ${layout.w + pad * 2} ${layout.h + pad * 2}`} aria-hidden="true">
        {layout.spots.map((s, i) => def.shape === 'circle' && !def.parts?.length
          ? <ellipse key={i} cx={s.x} cy={s.y} rx={def.width / 2} ry={def.height / 2} fill={def.color} />
          : <rect key={i} x={s.x - def.width / 2} y={s.y - def.height / 2} width={def.width} height={def.height} rx={def.parts?.length ? def.width * 0.3 : 0} fill={def.color} />)}
      </svg>
    </div>
  );
}

function Stepper({ label, value, min, max, step = 1, onChange }: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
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
        <button aria-label={`Less: ${label}`} disabled={value <= min} onClick={() => { setDraft(null); onChange(fit(value - step)); }}>−</button>
        <input inputMode="decimal" aria-label={label} value={draft ?? String(value)} onFocus={(e) => e.target.select()} onChange={(e) => type(e.target.value)} onBlur={() => setDraft(null)} />
        <button aria-label={`More: ${label}`} disabled={value >= max} onClick={() => { setDraft(null); onChange(fit(value + step)); }}>+</button>
      </div>
    </div>
  );
}
