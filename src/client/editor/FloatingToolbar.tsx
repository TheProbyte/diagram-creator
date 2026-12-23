// The small toolbar that sits right above the selected item. Its position is
// written straight to the DOM by the canvas engine, so panning stays smooth.
import { useEffect, useRef } from 'react';
import { hasChairs, isBuiltIn, isFixed } from '../../shared/builtins';
import type { AABB } from '../../shared/geometry';
import { Icon, type IconName } from '../ui/Icon';
import type { MenuEntry } from '../ui/dialogs';
import type { CanvasEngine } from './engine';
import type { EditorStore } from './store';

const GAP = 12;

export function FloatingToolbar({ store, engine, hidden, mod, onEdit, onSeveral, onMore, onArrange }: {
  store: EditorStore; engine: CanvasEngine | null; hidden: boolean; mod: string;
  /** Phones only: open the settings sheet for text and shapes. */
  onEdit?: () => void;
  /** Phones only: a computer has Shift-click and dragging a box. */
  onSeveral?: () => void;
  onMore: (x: number, y: number) => void; onArrange: (x: number, y: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const sel = store.selection.length;
  const show = sel > 0 && store.mode === 'normal' && !hidden;

  useEffect(() => {
    if (!engine) return;
    const place = (box: AABB | null) => {
      const el = ref.current;
      if (!el) return;
      const W = engine.canvas.clientWidth, H = engine.canvas.clientHeight;
      const visible = box && box.maxX > 0 && box.minX < W && box.maxY > 0 && box.minY < H;
      el.style.visibility = visible ? 'visible' : 'hidden';
      if (!visible) return;
      const w = el.offsetWidth, h = el.offsetHeight;
      const x = Math.min(W - w - 8, Math.max(8, (box.minX + box.maxX) / 2 - w / 2));
      let y = box.minY - h - GAP;
      if (y < 8) y = box.maxY + GAP; // no room above: go below
      if (y + h > H - 8) y = 8; // selection fills the screen: stay at the top
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    };
    engine.overlayListener = place;
    engine.schedule();
    return () => { if (engine.overlayListener === place) engine.overlayListener = null; };
  }, [engine, show]);

  if (!show) return null;
  const one = sel === 1 ? store.selectedItems[0] : null;
  const filled = onEdit && store.selectedFill; // phones: rows and seats. A computer has them in the side panel.
  const edit = filled ? () => { store.startFillEdit(); } : one && one.type !== 'resource' ? onEdit : undefined;
  const tables = store.chairTables, sit = tables.length > 0 && tables.length === sel, on = sit && tables.every(hasChairs);
  const chairs = sit && <Btn icon="chair" label={on ? 'Remove chairs' : 'Add chairs'} title={on ? 'Take the chairs away' : 'Put chairs around it'} onClick={() => store.setChairs(tables, !on)} />;
  const roomOnly = store.selectedItems.every(isBuiltIn); // can't be copied or deleted
  const at = (fn: (x: number, y: number) => void) => (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    fn(r.left, r.bottom + 6);
  };
  return (
    <div ref={ref} className="float-bar" role="toolbar" aria-label="Selected item"
      onMouseDown={(e) => e.preventDefault() /* keep keyboard shortcuts on the diagram */}
      onWheel={(e) => engine?.canvas.dispatchEvent(new WheelEvent('wheel', e.nativeEvent))}>
      {store.selectedItems.some(isFixed) ? chairs : store.selectionLocked ? (
        <Btn icon="unlock" label="Unlock" title="Unlock so it can be moved again" onClick={() => store.toggleLock()} />
      ) : <>
        {edit && <Btn icon="sliders" label="Edit" title={filled ? 'Rows, seats and more' : 'Color, size and words'} onClick={edit} />}
        {chairs}
        {!roomOnly && <Btn icon="copy" label="Duplicate" title={`Duplicate (${mod}D), or hold Alt and drag`} onClick={() => store.duplicate()} />}
        <Btn icon="rotate" label="Turn" title="Turn a quarter turn (Q)" onClick={() => store.turnSelection()} />
        {sel > 1 && !filled && <Btn icon={store.selectionIsGroup ? 'ungroup' : 'group'} label={store.selectionIsGroup ? 'Ungroup' : 'Group'}
          title={store.selectionIsGroup ? `Ungroup, to move pieces one by one (${mod}G)` : `Group, so they move together (${mod}G)`} onClick={() => store.toggleGroup()} />}
        {store.selectionUnits.length > 1
          ? <Btn icon="alignCenterX" label="Line up" title="Line up or space evenly" onClick={at(onArrange)} />
          : onSeveral && !store.several ? <Btn icon="check" label="Select more" title="Select several things" onClick={onSeveral} />
          : !edit && !roomOnly && !onSeveral && <Btn icon="lock" label="Lock" title="Lock in place so it can't be bumped (K)" onClick={() => store.toggleLock()} />}
        {!roomOnly && <Btn icon="trash" label="Delete" title="Delete (Del)" danger onClick={() => store.deleteSelection()} />}
        <Btn icon="more" label="More" title="More options" onClick={at(onMore)} />
      </>}
    </div>
  );
}

function Btn({ icon, label, title, danger, onClick }: { icon: IconName; label: string; title: string; danger?: boolean; onClick: (e: React.MouseEvent<HTMLElement>) => void }) {
  return (
    <button data-tour={icon} className={danger ? 'danger' : ''} title={title} onClick={onClick}>
      <Icon name={icon} size={18} /><span>{label}</span>
    </button>
  );
}

export function arrangeMenu(s: EditorStore): MenuEntry[] {
  const few = s.selectionUnits.length < 3;
  return [
    { label: 'Line up left sides', icon: 'alignLeft', onSelect: () => s.align('x', 'start') },
    { label: 'Line up in one column', icon: 'alignCenterX', onSelect: () => s.align('x', 'center') },
    { label: 'Line up right sides', icon: 'alignRight', onSelect: () => s.align('x', 'end') },
    'divider',
    { label: 'Line up tops', icon: 'alignTop', onSelect: () => s.align('y', 'start') },
    { label: 'Line up in one row', icon: 'alignMiddle', onSelect: () => s.align('y', 'center') },
    { label: 'Line up bottoms', icon: 'alignBottom', onSelect: () => s.align('y', 'end') },
    'divider',
    { label: 'Space evenly across', icon: 'spaceX', disabled: few, note: few ? 'needs 3 or more' : undefined, onSelect: () => s.distribute('x') },
    { label: 'Space evenly down', icon: 'spaceY', disabled: few, note: few ? 'needs 3 or more' : undefined, onSelect: () => s.distribute('y') },
  ];
}
