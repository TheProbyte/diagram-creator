import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ResourceDef, ShapeItem, TextItem } from '../../shared/types';
import { chairsPerTable, hasChairs, isBuiltIn, isFixed, tableId } from '../../shared/builtins';
import { countSeats, isChair, resourceCost } from '../../shared/geometry';
import { fillCount } from '../../shared/fill';
import { hasTable } from '../../shared/spacing';
import { Icon } from '../ui/Icon';
import { menuUnder, showMenu } from '../ui/dialogs';
import { EaseHeight, Reveal, Segmented } from '../ui/motion';
import { openReport } from '../ui/ReportDialog';
import { ColorField, SliderField } from '../ui/fields';
import { describe, FillNumbers } from './FillPanel';
import { resourcePreview } from './render';
import type { EditorStore } from './store';
import { fmtFeet } from './snapping';
import type { EditorController } from './controller';
import { eventWhen, formatTime, setupWhen } from './sheet';

/** On phones the panel is a sheet that shows one thing at a time (`only`). */
export function Sidebar({ store, ctl, isManager, only, fill }: { store: EditorStore; ctl: EditorController; isManager: boolean; only?: 'add' | 'item'; fill?: ReactNode }) {
  if (fill) return <>{fill}</>;
  if (store.mode === 'mapEdit') return <MapEditPanel store={store} ctl={ctl} />;
  if (store.mode === 'resourceEdit') return <ResourceEditPanel store={store} ctl={ctl} />;
  const sel = store.selectedItems;
  if (only === 'item') return <div className="sidebar-inner">{sel.length > 0 && <SelectionSettings store={store} ctl={ctl} isManager={isManager} />}</div>;
  if (only === 'add') return <div className="sidebar-inner"><AddSection store={store} ctl={ctl} /><AlwaysHere store={store} /><ResourceGrid store={store} ctl={ctl} isManager={isManager} /></div>;
  return (
    <div className="sidebar-inner">
      <AddSection store={store} ctl={ctl} />
      <EaseHeight>{sel.length > 0 ? <SelectionSettings key="sel" store={store} ctl={ctl} isManager={isManager} /> : <EventCard key="event" store={store} ctl={ctl} />}</EaseHeight>
      <AlwaysHere store={store} />
      <ResourceGrid store={store} ctl={ctl} isManager={isManager} />
    </div>
  );
}

/** Tables that belong to the room. Their chairs are the one thing to decide. */
function AlwaysHere({ store }: { store: EditorStore }) {
  const tables = store.roomTables;
  if (!tables.length || store.selectedItems.some(isBuiltIn)) return null; // a selected table has its own switch
  const lobby = isFixed(tables[0]), on = tables.every(hasChairs), some = tables.some(hasChairs);
  return (
    <section className="side-section always">
      <button className="switch-row" role="switch" aria-checked={on} onClick={() => store.setChairs(tables, !on)}>
        <span><b>{lobby ? 'South Lobby chairs' : 'Kids chairs at both tables'}</b>
          <small>{lobby ? (some ? 'Turn off if your event needs them gone' : 'The crew will take the 16 chairs away') : 'Or click one table to do just that side'}</small></span>
        <i />
      </button>
    </section>
  );
}

function AddSection({ store, ctl }: { store: EditorStore; ctl: EditorController }) {
  return (
    <section className="side-section">
      <h3 className="side-title add-title">Add</h3>
      <div className="add-row">
        <button className="btn add-btn" title="Add text (T)" onClick={() => { const id = store.addText(); ctl.editText(id); }}>
          <Icon name="text" size={18} /> Text
        </button>
        <button className="btn add-btn" onClick={(e) => menuUnder(e.currentTarget, [
          { label: 'Rectangle', icon: 'square', shortcut: 'R', onSelect: () => ctl.addShape('rect') },
          { label: 'Circle', icon: 'circle', shortcut: 'C', onSelect: () => ctl.addShape('ellipse') },
          { label: 'Triangle', icon: 'triangle', onSelect: () => ctl.addShape('triangle') },
        ])}>
          <Icon name="shapes" size={18} /> Shape
        </button>
        <button className="btn add-btn" onClick={(e) => menuUnder(e.currentTarget, [
          { label: 'Straight arrow', icon: 'arrow', shortcut: 'E', onSelect: () => ctl.addArrow('arrow') },
          { label: 'Curved arrow', icon: 'arrowCurved', shortcut: 'Shift+E', onSelect: () => ctl.addArrow('curved') },
          { label: 'Arrow on both ends', icon: 'arrowBoth', onSelect: () => ctl.addArrow('both') },
          { label: 'Plain line', icon: 'line', shortcut: 'L', onSelect: () => ctl.addShape('line') },
        ])}>
          <Icon name="arrow" size={18} /> Arrow
        </button>
        <button data-tour="fill" className="btn add-btn wide" title="Drag a box on the floor and fill it with rows of chairs or tables, straight or angled (A)" onClick={() => ctl.fillArea()}>
          <Icon name="fill" size={18} /> Fill area with furniture
        </button>
      </div>
    </section>
  );
}

function EventCard({ store, ctl }: { store: EditorStore; ctl: EditorController }) {
  const e = store.event;
  const empty = !e.eventName && !eventWhen(e);
  return (
    <section className="side-section">
      {!empty && <h3 className="side-title">Event details</h3>}
      <div className={empty ? '' : 'event-card'}>
        {!empty && (
          <>
            <div className="event-name">{e.eventName || 'Untitled event'}</div>
            {e.ministry && <div className="muted small">{e.ministry}</div>}
            {eventWhen(e) && <div className="small"><Icon name={e.weekday != null ? 'repeat' : 'calendar'} size={14} /> {eventWhen(e)}</div>}
            {e.startTime && <div className="small muted">Starts {formatTime(e.startTime)}{e.setupBy && <> · Set up by {setupWhen(e)}</>}</div>}
          </>
        )}
        <button className={`btn btn-sm ${empty ? 'btn-block' : ''}`} onClick={() => ctl.editEvent()}><Icon name={empty ? 'calendar' : 'edit'} size={15} /> {empty ? 'Add event details' : 'Edit details'}</button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------

function SelectionSettings({ store, ctl, isManager }: { store: EditorStore; ctl: EditorController; isManager: boolean }) {
  const sel = store.selectedItems;
  const single = sel.length === 1 ? sel[0] : null;
  const allResources = sel.every((i) => i.type === 'resource');
  const f = store.frame, fill = store.selectedFill;
  const [more, setMoreState] = useState(() => localStorage.getItem('np-more') === '1');
  const setMore = (v: boolean) => { localStorage.setItem('np-more', v ? '1' : ''); setMoreState(v); };
  if (sel.some(isFixed)) return (
    <section className="side-section">
      <h3 className="side-title">South Lobby Table</h3>
      <p className="muted small">This table always stays here. Things can go on top of it.</p>
      <ChairSwitch store={store} />
    </section>
  );
  if (store.selectionLocked) return (
    <section className="side-section">
      <h3 className="side-title"><Icon name="lock" size={15} /> Locked in place</h3>
      <p className="muted small">Unlock {sel.length > 1 ? 'these items' : 'this item'} to move or change {sel.length > 1 ? 'them' : 'it'}.</p>
      <button className="btn btn-sm" onClick={() => store.toggleLock()}><Icon name="unlock" size={15} /> Unlock</button>
    </section>
  );
  return (
    <section className="side-section">
      <h3 className="side-title">
        {single ? (single.type === 'text' ? 'Text' : single.type === 'shape' ? (single.shape !== 'line' ? 'Shape' : single.tipStart || single.tipEnd ? 'Arrow' : 'Line') : store.lookup(single.resourceId)?.name ?? 'Item') : fill ? blockName(store, fill.recipe.resourceId) : `${sel.length} items selected`}
        {store.selectionIsGroup && <span className="badge">Group</span>}
      </h3>
      {fill && <FillCard store={store} fill={fill} />}
      {single?.type === 'text' && <TextSettings store={store} item={single} ctl={ctl} />}
      {single?.type === 'shape' && <ShapeSettings store={store} item={single} />}
      {single?.type === 'resource' && (isBuiltIn(single)
        ? <p className="muted small">Always in this room. Drag it anywhere on the floor.</p>
        : <ResourceInfo store={store} def={store.lookup(single.resourceId)} />)}
      <ChairSwitch store={store} />

      <button className="more-toggle" aria-expanded={more} onClick={() => setMore(!more)}>
        <Icon name="chevronRight" size={16} /> More options
      </button>
      <Reveal open={more}>
        <div className="more-body">
          {f && (
            <div className="field-row">
              <label className="field compact">
                <span className="field-label">Rotation</span>
                <div className="input-suffix">
                  <input className="input input-sm" type="number" step={15} value={Math.round(f.angle * 10) / 10}
                    onChange={(e) => { const v = Number(e.target.value); if (Number.isFinite(v)) store.rotateSelectionTo(((v % 360) + 360) % 360); }} />
                  <span>°</span>
                </div>
              </label>
              <PositionFields store={store} />
            </div>
          )}
          {isManager && single?.type === 'resource' && (
            <button className="btn btn-sm btn-block" title="Change its size, color or quantity for everyone using this room" onClick={() => ctl.startResourceEdit(tableId(single.resourceId))}>
              <Icon name="edit" size={15} /> Edit resource <span className="badge">Manager</span>
            </button>
          )}
          {isManager && sel.length > 1 && allResources && !sel.some(isBuiltIn) && (
            <button className="btn btn-sm btn-block" title="Save this arrangement as one furniture item for this room" onClick={() => ctl.saveAsComposite()}>
              <Icon name="package" size={15} /> Save as room resource <span className="badge">Manager</span>
            </button>
          )}
        </div>
      </Reveal>
    </section>
  );
}

/** Kids tables (and the South Lobby ones): put the chairs around them, or take them away. */
function ChairSwitch({ store }: { store: EditorStore }) {
  const tables = store.chairTables;
  if (!tables.length || tables.length !== store.selection.length) return null;
  const on = tables.every(hasChairs), n = chairsPerTable(tables[0] as Parameters<typeof chairsPerTable>[0]);
  return (
    <button className="switch-row boxed" role="switch" aria-checked={on} onClick={() => store.setChairs(tables, !on)}>
      <span><b>{isFixed(tables[0]) ? 'Chairs' : 'Kids chairs'}</b><small>{n} around {tables.length > 1 ? 'each table' : 'this table'}. They move with it.</small></span><i />
    </button>
  );
}

function PositionFields({ store }: { store: EditorStore }) {
  const f = store.frame!;
  const ppf = store.ppf;
  const b = store.bounds;
  const toFt = (px: number) => Math.round((px / ppf) * 10) / 10;
  const set = (axis: 'x' | 'y', ft: number) => {
    const target = (axis === 'x' ? b.minX : b.minY) + ft * ppf;
    const cur = axis === 'x' ? f.cx : f.cy;
    const d = target - cur;
    if (Math.abs(d) < 0.01) return;
    store.updateItems((i) => ({ ...i, [axis]: i[axis] + d }), { coalesce: 'pos' + axis });
  };
  return (
    <>
      <label className="field compact">
        <span className="field-label">X (ft)</span>
        <input className="input input-sm" type="number" step={0.5} value={toFt(f.cx - b.minX)} onChange={(e) => set('x', Number(e.target.value))} />
      </label>
      <label className="field compact">
        <span className="field-label">Y (ft)</span>
        <input className="input input-sm" type="number" step={0.5} value={toFt(f.cy - b.minY)} onChange={(e) => set('y', Number(e.target.value))} />
      </label>
    </>
  );
}

const blockName = (store: EditorStore, resourceId: string) => {
  const def = store.lookup(resourceId)!;
  return describe(def, store.selection.length, countSeats(store.selectedItems, store.lookup), hasTable(def, store.lookup));
};

/** A section made with Fill area: its rows and seats can always be changed. */
function FillCard({ store, fill }: { store: EditorStore; fill: NonNullable<EditorStore['selectedFill']> }) {
  const { recipe } = fill, def = store.lookup(recipe.resourceId)!, out = fillCount(recipe.size) - store.selection.length;
  return (
    <div className="fill-card">
      <FillNumbers size={recipe.size} fewest={recipe.shape.aisles + 1} unit={isChair(def) ? 'chair' : hasTable(def, store.lookup) ? 'table' : 'piece'} onChange={(size) => store.resizeFill(size)} />
      {out > 0 && <p className="muted small">{out} left out, something is in the way</p>}
      <button className="btn btn-block" onClick={() => store.startFillEdit()}><Icon name="sliders" size={17} /> Angle, aisles and spacing</button>
    </div>
  );
}

function ResourceInfo({ store, def }: { store: EditorStore; def?: ResourceDef }) {
  if (!def) return <p className="muted small">This item is no longer in the room's furniture list. It is kept as it was saved.</p>;
  return (
    <p className="muted small">
      {def.parts?.length ? 'Prebuilt arrangement · moves and rotates as one piece' : `${fmtFeet(def.width)} × ${fmtFeet(def.height)} · size is fixed`}
    </p>
  );
}

function TextSettings({ store, item, ctl }: { store: EditorStore; item: TextItem; ctl: EditorController }) {
  const upd = (p: Partial<TextItem>, key?: string) => store.updateItems((i) => (i.type === 'text' ? { ...i, ...p } : i), { coalesce: key });
  const prev = (p: Partial<TextItem>) => store.previewItems((i) => (i.type === 'text' ? { ...i, ...p } : i));
  const ppf = store.ppf;
  return (
    <div className="settings">
      <label className="field">
        <span className="field-label">Text</span>
        <textarea className="input textarea" rows={3} value={item.text} onChange={(e) => upd({ text: e.target.value }, 'text')} />
      </label>
      <div className="field-row">
        <label className="field compact">
          <span className="field-label">Size (in)</span>
          <input className="input input-sm" type="number" min={1} step={1} value={Math.round((item.fontSize / ppf) * 12)}
            onChange={(e) => { const v = Number(e.target.value); if (v > 0) upd({ fontSize: (v / 12) * ppf }, 'fs'); }} />
        </label>
        <label className="field compact color-field">
          <span className="field-label">Color</span>
          <input type="color" value={item.color} onChange={(e) => upd({ color: e.target.value }, 'color')} />
        </label>
        <label className="field compact color-field">
          <span className="field-label">Background</span>
          <input type="color" value={item.background} disabled={!item.showBackground} onChange={(e) => upd({ background: e.target.value }, 'bg')} />
        </label>
      </div>
      <div className="field-row">
        <label className="check">
          <input type="checkbox" checked={item.showBackground} onChange={(e) => upd({ showBackground: e.target.checked })} /> Show background
        </label>
      </div>
      <SliderField label="Opacity" value={Math.round(item.opacity * 100)} min={5} max={100} suffix="%"
        onChange={(v) => prev({ opacity: v / 100 })} onCommit={() => store.commitPreview()} />
      <button className="btn btn-sm btn-ghost" onClick={() => ctl.editText(item.id)}><Icon name="edit" size={15} /> Edit on map</button>
    </div>
  );
}

function ShapeSettings({ store, item }: { store: EditorStore; item: ShapeItem }) {
  const upd = (p: Partial<ShapeItem>, key?: string) => store.updateItems((i) => (i.type === 'shape' ? { ...i, ...p } : i), { coalesce: key });
  const prev = (p: Partial<ShapeItem>) => store.previewItems((i) => (i.type === 'shape' ? { ...i, ...p } : i));
  const ppf = store.ppf;
  const ft = (px: number) => Math.round((px / ppf) * 10) / 10;
  const isLine = item.shape === 'line';
  const tips = item.tipStart && item.tipEnd ? 'both' : item.tipStart || item.tipEnd ? 'one' : 'none';
  const curved = !!item.bendX || !!item.bendY;
  const most = Math.min(item.width, item.height) / 2; // fully round corners
  return (
    <div className="settings">
      <ColorField label="Color" value={item.fill} onPick={(fill) => upd({ fill })} onChange={(fill) => upd({ fill }, 'fill')} />
      {isLine && <>
        <div className="field">
          <span className="field-label">Arrow points</span>
          <div className="with-btn">
            <Segmented label="Arrow points" value={tips} options={[['none', 'None'], ['one', 'One end'], ['both', 'Both']]}
              onChange={(v) => upd({ tipStart: v === 'both' || (v === 'one' && !!item.tipStart && !item.tipEnd), tipEnd: v !== 'none' && !(v === 'one' && item.tipStart && !item.tipEnd) })} />
            <button className="btn btn-sm" disabled={tips !== 'one'} title="Point the other way" aria-label="Point the other way" onClick={() => upd({ tipStart: item.tipEnd, tipEnd: item.tipStart })}><Icon name="swap" size={16} /></button>
          </div>
        </div>
        <div className="field">
          <span className="field-label">Line</span>
          <Segmented label="Line" value={curved ? 'curved' : 'straight'} options={[['straight', 'Straight'], ['curved', 'Curved']]}
            onChange={(v) => { if ((v === 'curved') !== curved) upd(v === 'curved' ? { bendX: 0, bendY: -item.width * 0.28 } : { bendX: undefined, bendY: undefined }); }} />
          <span className="hint">Drag the blue dot in the middle to bend it, and the ends to point it.</span>
        </div>
        <SliderField label="Thickness" value={Math.max(1, Math.round((item.height / ppf) * 12))} min={1} max={36} suffix="″"
          onChange={(v) => prev({ height: (v / 12) * ppf })} onCommit={() => store.commitPreview()} />
      </>}
      {(item.shape === 'rect' || item.shape === 'triangle') && (
        <SliderField label="Round corners" value={Math.round(Math.min(1, item.cornerRadius / most) * 100)} min={0} max={100} suffix="%"
          onChange={(v) => prev({ cornerRadius: (v / 100) * most })} onCommit={() => store.commitPreview()} />
      )}
      <SliderField label="Opacity" value={Math.round(item.opacity * 100)} min={5} max={100} suffix="%"
        onChange={(v) => prev({ opacity: v / 100 })} onCommit={() => store.commitPreview()} />
      {!isLine && <div className="field-row">
        <label className="field compact">
          <span className="field-label">Width (ft)</span>
          <input className="input input-sm" type="number" min={0.1} step={0.5} value={ft(item.width)}
            onChange={(e) => { const v = Number(e.target.value); if (v > 0) upd({ width: v * ppf }, 'w'); }} />
        </label>
        <label className="field compact">
          <span className="field-label">Height (ft)</span>
          <input className="input input-sm" type="number" min={0.1} step={0.5} value={ft(item.height)}
            onChange={(e) => { const v = Number(e.target.value); if (v > 0) upd({ height: v * ppf }, 'h'); }} />
        </label>
      </div>}
    </div>
  );
}

// ---------------------------------------------------------------------------

function ResourceGrid({ store, ctl, isManager }: { store: EditorStore; ctl: EditorController; isManager: boolean }) {
  const usage = store.usage;
  const resources = store.furniture;
  const [q, setQ] = useState('');
  const mine = (id: string) => store.items.filter((i) => i.type === 'resource' && i.resourceId === id && !i.locked).map((i) => i.id);
  const shown = useMemo(() => resources.filter((r) => r.name.toLowerCase().includes(q.trim().toLowerCase())), [resources, q]);
  return (
    <section className="side-section">
      <h3 className="side-title">Furniture for this room</h3>
      {resources.length > 8 && (
        <div className="search-box sm">
          <Icon name="search" size={16} />
          <input className="input input-sm find-furniture" type="search" placeholder="Find furniture" title="Find furniture (/)" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      <div className="res-grid">
        {shown.map((r) => {
          const avail = available(r, store, usage);
          const used = r.parts?.length ? null : usage.get(r.id) ?? 0;
          // only say something when there's something to say
          const count = avail <= 0 ? 'None left' : r.quantity != null && used !== null ? `${used} of ${r.quantity} used` : used ? `${used} used` : used === null && avail !== Infinity ? `${avail} available` : '';
          return (
            <button key={r.id} className="res-card" disabled={avail <= 0} draggable={avail > 0}
              onDragStart={(e) => { e.dataTransfer.setData('text/x-np-resource', r.id); e.dataTransfer.effectAllowed = 'copy'; }}
              onClick={() => ctl.addResource(r.id)} title={`Add ${r.name}`}
              onContextMenu={(e) => {
                e.preventDefault();
                showMenu(e.clientX, e.clientY, [
                  { label: 'Add to the room', icon: 'plus', disabled: avail <= 0, onSelect: () => ctl.addResource(r.id) },
                  { label: 'Fill an area with these…', icon: 'fill', disabled: avail <= 0, onSelect: () => ctl.fillArea(r.id) },
                  { label: 'Select all of these', icon: 'pointer', disabled: !mine(r.id).length, onSelect: () => store.select(mine(r.id)) },
                  'divider',
                  ...(isManager ? [{ label: 'Change this item for the room…', icon: 'sliders' as const, onSelect: () => ctl.startResourceEdit(r.id) }] : []),
                  { label: 'Report wrong size…', icon: 'flag', onSelect: () => openReport({ kind: 'measurement', locationId: store.room.locationId, message: `${r.name}: ` }) },
                ]);
              }}>
              <span className="res-pic"><img src={resourcePreview(r, store.lookup)} alt="" width={34} height={34} draggable={false} /></span>
              <span className="res-text">
                <span className="res-name">{r.name}</span>
                {count && <span className={`res-count ${avail <= 0 ? 'out' : ''}`}>{count}</span>}
              </span>
            </button>
          );
        })}
      </div>
      {!resources.length && <p className="muted small">No furniture has been set up for this room yet.</p>}
      {isManager && (
        <button className="btn btn-block btn-dashed" onClick={() => ctl.addNewResource()}><Icon name="plus" size={18} /> Add New Resource</button>
      )}
    </section>
  );
}

function available(r: ResourceDef, store: EditorStore, usage: Map<string, number>): number {
  let n = Infinity;
  for (const [id, need] of resourceCost(r.id, store.lookup)) {
    const d = store.lookup(id);
    if (!d) return 0;
    if (d.quantity == null) continue; // no limit set
    n = Math.min(n, Math.floor((d.quantity - (usage.get(id) ?? 0)) / need));
  }
  return n;
}

// ---------------------------------------------------------------------------
// Manager: edit a resource definition

function ResourceEditPanel({ store, ctl }: { store: EditorStore; ctl: EditorController }) {
  const d = store.resourceDraft!;
  const o = store.resourceOriginal!;
  const dirty = store.resourceIsNew || JSON.stringify(d) !== JSON.stringify(o);
  const isComposite = !!d.parts?.length;
  const set = (p: Partial<ResourceDef>) => ctl.updateDraft(p);
  return (
    <div className="sidebar-inner">
      <section className="side-section">
        <h3 className="side-title">{store.resourceIsNew ? 'New resource' : 'Edit resource'} <span className="badge">Manager</span></h3>
        <p className="muted small">Changes apply to <b>this room only</b>{isComposite ? '' : '. Drag the handles on the map to resize'}.</p>
        <label className="field">
          <span className="field-label">Name</span>
          <input className="input" value={d.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        {!isComposite && (
          <>
            <div className="field-row">
              <label className="field compact">
                <span className="field-label">Width (ft)</span>
                <input className="input input-sm" type="number" min={0.1} step={0.1} value={d.width} onChange={(e) => { const v = Number(e.target.value); if (v > 0) set({ width: v }); }} />
              </label>
              <label className="field compact">
                <span className="field-label">Depth (ft)</span>
                <input className="input input-sm" type="number" min={0.1} step={0.1} value={d.height} onChange={(e) => { const v = Number(e.target.value); if (v > 0) set({ height: v }); }} />
              </label>
              <label className="field compact">
                <span className="field-label">Shape</span>
                <select className="input input-sm" value={d.shape} onChange={(e) => set({ shape: e.target.value as ResourceDef['shape'] })}>
                  <option value="rect">Rectangle</option>
                  <option value="circle">Circle</option>
                  <option value="triangle">Triangle</option>
                  <option value="half">Half-round</option>
                </select>
              </label>
            </div>
            <div className="field-row">
              <label className="field compact color-field">
                <span className="field-label">Color</span>
                <input type="color" value={d.color} onChange={(e) => set({ color: e.target.value })} />
              </label>
            </div>
            <SliderField label="Opacity" value={Math.round(d.opacity * 100)} min={5} max={100} suffix="%" onChange={(v) => set({ opacity: v / 100 })} />
            {d.shape !== 'circle' && d.shape !== 'half' && <SliderField label="Round corners" value={Math.round(d.cornerRadius * 12)} min={0} max={Math.max(1, Math.round(Math.min(d.width, d.height) * 6))} suffix="″" onChange={(v) => set({ cornerRadius: v / 12 })} />}
            <label className="field compact">
              <span className="field-label">Quantity available in this room</span>
              <input className="input input-sm" type="number" min={0} step={1} placeholder="No limit" value={d.quantity ?? ''} onChange={(e) => set({ quantity: e.target.value === '' ? null : Math.max(0, Math.round(Number(e.target.value) || 0)) })} />
            </label>
            <label className="check"><input type="checkbox" checked={d.showName} onChange={(e) => set({ showName: e.target.checked })} /> Show name on the diagram</label>
            <label className="check"><input type="checkbox" checked={d.marker === 'chair'} onChange={(e) => set({ marker: e.target.checked ? 'chair' : undefined })} /> Show seat back (chairs)</label>
            <label className="check"><input type="checkbox" checked={d.affectedByBoundaries} onChange={(e) => set({ affectedByBoundaries: e.target.checked })} /> Affected by boundaries <span className="muted small">(turn off for chairs that tuck under tables)</span></label>
            <label className="check"><input type="checkbox" checked={d.respectsRestrictedAreas} onChange={(e) => set({ respectsRestrictedAreas: e.target.checked })} /> Must stay out of restricted areas</label>
          </>
        )}
        {isComposite && <p className="muted small">This is a prebuilt arrangement. Its pieces use the sizes and quantities of the individual resources.</p>}
      </section>
      <section className="side-section sticky-actions">
        {dirty && <button className="btn btn-primary btn-block" onClick={() => ctl.saveResource()}><Icon name="check" size={18} /> Save Changes</button>}
        <div className="chip-row">
          {!store.resourceIsNew && dirty && <button className="btn btn-sm" onClick={() => ctl.resetResource()}>Reset</button>}
          <button className="btn btn-sm" onClick={() => ctl.exitResourceEdit()}>{dirty ? 'Cancel' : 'Done'}</button>
          {!store.resourceIsNew && <button className="btn btn-sm btn-danger-ghost" onClick={() => ctl.deleteResource()}><Icon name="trash" size={15} /> Delete permanently</button>}
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Manager: edit the room map

function MapEditPanel({ store, ctl }: { store: EditorStore; ctl: EditorController }) {
  const d = store.mapDraft!;
  const m = store.map;
  const [snaps, setSnaps] = useState<{ id: string; name: string; createdAt: number }[] | null>(null);
  useEffect(() => { ctl.listSnapshots().then(setSnaps).catch(() => setSnaps([])); }, [ctl, store.room.configVersion]);
  const ftW = Math.round((d.crop.w / d.pxPerFoot) * 10) / 10, ftH = Math.round((d.crop.h / d.pxPerFoot) * 10) / 10;
  return (
    <div className="sidebar-inner">
      <section className="side-section">
        <h3 className="side-title">Edit room map <span className="badge">Manager</span></h3>
        <p className="muted small">Changes here apply to everyone making diagrams for this room once you save.</p>
      </section>

      <section className="side-section">
        <h4 className="side-sub"><Icon name="ruler" size={16} /> Scale</h4>
        <p className="small">{Math.round(d.pxPerFoot * 100) / 100} map pixels per foot · working area {ftW}′ × {ftH}′</p>
        {!d.calibrated && <p className="warn small"><Icon name="alert" size={14} /> Not calibrated yet. Furniture may not be to scale.</p>}
        <button className={`btn btn-sm ${d.measuring ? 'btn-primary' : ''}`} onClick={() => ctl.toggleMeasure()}>
          {d.measuring ? 'Click two points on the map…' : 'Measure a known distance'}
        </button>
        <p className="muted xsmall">Tip: measure across an object of known size, like an 8-foot table in the map's reference section.</p>
        <label className="field compact">
          <span className="field-label">Pixels per foot</span>
          <input className="input input-sm" type="number" min={0.1} step={0.1} value={Math.round(d.pxPerFoot * 1000) / 1000}
            onChange={(e) => { const v = Number(e.target.value); if (v > 0) ctl.updateMapDraft({ pxPerFoot: v, calibrated: true }); }} />
        </label>
      </section>

      <section className="side-section">
        <h4 className="side-sub"><Icon name="crop" size={16} /> Working area (crop)</h4>
        <p className="muted small">Drag the white handles to hide the reference sidebar or notes. The original image is never changed.</p>
        <button className="btn btn-sm" onClick={() => ctl.updateMapDraft({ crop: { x: 0, y: 0, w: m.imgW, h: m.imgH } })}>Show whole image</button>
      </section>

      <section className="side-section">
        <h4 className="side-sub"><Icon name="ban" size={16} /> Restricted areas</h4>
        <p className="muted small">Furniture can't be placed in red areas. They're hidden from everyone else.</p>
        <div className="chip-row">
          <button className="btn btn-sm" onClick={() => ctl.addZone()}><Icon name="plus" size={15} /> Add area</button>
          {d.selectedZone && <button className="btn btn-sm btn-danger-ghost" onClick={() => ctl.deleteZone()}><Icon name="trash" size={15} /> Delete area</button>}
        </div>
        <p className="muted xsmall">{d.zones.length} area{d.zones.length === 1 ? '' : 's'}</p>
      </section>

      <section className="side-section">
        <h4 className="side-sub"><Icon name="upload" size={16} /> Floor plan image</h4>
        <p className="muted small">{m.source === 'upload' ? 'Using an image uploaded by a manager.' : 'Using the official image from the website files.'}</p>
        <div className="chip-row">
          <label className="btn btn-sm">
            <Icon name="upload" size={15} /> Replace image
            <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) ctl.replaceImage(f); e.target.value = ''; }} />
          </label>
          {m.source === 'upload' && <button className="btn btn-sm" onClick={() => ctl.revertImage()}>Use original</button>}
        </div>
        <p className="muted xsmall">Existing diagrams keep their furniture on the same spots, even if the new image is a different size.</p>
      </section>

      <section className="side-section">
        <h4 className="side-sub"><Icon name="history" size={16} /> Calibration history</h4>
        <p className="muted small">Snapshots save this room's scale, crop, restricted areas and furniture list.</p>
        <button className="btn btn-sm" onClick={async () => { await ctl.saveSnapshot(); setSnaps(await ctl.listSnapshots()); }}><Icon name="save" size={15} /> Save snapshot</button>
        <ul className="snap-list">
          {snaps?.map((s) => (
            <li key={s.id}>
              <div><div className="small">{s.name}</div><div className="muted xsmall">{new Date(s.createdAt).toLocaleString()}</div></div>
              <button className="btn btn-sm" onClick={() => ctl.restoreSnapshot(s.id, s.name)}>Restore</button>
            </li>
          ))}
          {snaps && !snaps.length && <li className="muted xsmall">No snapshots yet.</li>}
        </ul>
      </section>

      <section className="side-section sticky-actions">
        <button className="btn btn-primary btn-block" onClick={() => ctl.saveMap()}><Icon name="check" size={18} /> Save Changes</button>
        <button className="btn btn-block" onClick={() => ctl.exitMapEdit()}>Cancel</button>
      </section>
    </div>
  );
}
