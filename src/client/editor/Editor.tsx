import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Diagram, RoomData, TextItem, User } from '../../shared/types';
import { roomLabel } from '../../shared/locations';
import { api, ApiError } from '../api';
import { navigate, setNavigationGuard } from '../router';
import { Icon, type IconName } from '../ui/Icon';
import { Menu, Modal, toast, type MenuEntry } from '../ui/dialogs';
import { CanvasEngine } from './engine';
import { EditorController } from './controller';
import { EventDialog, ExportFlow } from './ExportFlow';
import { loadImage, renderThumb, resourceSummary } from './sheet';
import { Sidebar } from './Sidebar';
import { FloatingToolbar, arrangeMenu } from './FloatingToolbar';
import { RowsDialog } from './RowsDialog';
import { EditorStore } from './store';
import { FONT, measureText } from './render';

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? '⌘' : 'Ctrl+';

export function EditorPage({ id, user }: { id: string; user: User }) {
  const [state, setState] = useState<{ diagram: Diagram; room: RoomData; image: HTMLImageElement | null } | { error: string } | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { diagram } = await api.diagram(id);
        const room = await api.room(diagram.locationId);
        const image = room.map.imageUrl ? await loadImage(room.map.imageUrl).catch(() => null) : null;
        await document.fonts?.load(`700 16px ${FONT}`).catch(() => {});
        if (alive) setState({ diagram, room, image });
      } catch (e) {
        if (alive) setState({ error: e instanceof Error ? e.message : 'Could not open this diagram.' });
      }
    })();
    return () => { alive = false; };
  }, [id]);

  if (!state) return <div className="page-center"><div className="spinner" /><p className="muted">Opening diagram…</p></div>;
  if ('error' in state) return (
    <div className="page-center">
      <p>{state.error}</p>
      <button className="btn btn-primary" onClick={() => navigate('/')}>Back to My Diagrams</button>
    </div>
  );
  return <EditorView key={state.diagram.id} diagram={state.diagram} room={state.room} image={state.image} user={user} />;
}

function useStore(store: EditorStore) {
  return useSyncExternalStore(store.subscribe, store.getRev);
}

function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

function EditorView({ diagram, room, image: initialImage, user }: { diagram: Diagram; room: RoomData; image: HTMLImageElement | null; user: User }) {
  const isManager = user.role === 'manager';
  const store = useMemo(() => new EditorStore({ id: diagram.id, name: diagram.name, event: diagram.event, doc: diagram.doc, version: diagram.version, room }), [diagram, room]);
  useStore(store);
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<CanvasEngine | null>(null);
  const [image, setImage] = useState(initialImage);
  const [zoom, setZoom] = useState(100);
  const [menu, setMenu] = useState<{ x: number; y: number; onItem: boolean } | null>(null);
  const [overflow, setOverflow] = useState<{ x: number; y: number } | null>(null);
  const [editingText, setEditingText] = useState<string | null>(null);
  const [eventOpen, setEventOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(() => new URLSearchParams(location.search).has('export'));
  const [drawer, setDrawer] = useState(false);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [arrange, setArrange] = useState<{ x: number; y: number } | null>(null);
  const [rowsOpen, setRowsOpen] = useState(false);
  const [engineReady, setEngineReady] = useState<CanvasEngine | null>(null);

  const ctl = useMemo(() => new EditorController(store, {
    editEvent: () => setEventOpen(true),
    editText: (id) => setEditingText(id),
    makeRows: () => { setDrawer(false); setRowsOpen(true); },
    setImage: (img) => { setImage(img); engineRef.current?.setImage(img); },
  }), [store]);

  // ---- canvas engine
  useEffect(() => {
    const host = hostRef.current!;
    const engine = new CanvasEngine(host, store, initialImage, {
      onContextMenu: (x, y, onItem) => setMenu({ x, y, onItem }),
      onEditText: (id) => setEditingText(id),
      onMeasured: (px) => ctl.onMeasured(px),
    });
    engine.zoomListener = setZoom;
    engineRef.current = engine;
    setEngineReady(engine);
    ctl.engine = engine;
    store.onMessage = (m) => toast(m, 'error', 4500);
    if (new URLSearchParams(location.search).has('export')) history.replaceState(null, '', location.pathname);
    // test/debug hook, only when explicitly enabled in this browser
    if (localStorage.getItem('np-debug')) (window as any).__np = { store, engine };
    return () => { engine.destroy(); engineRef.current = null; };
  }, [store, ctl, initialImage]);

  // ---- autosave
  const saver = useRef({ timer: 0, inflight: false, again: false, changes: 0, lastThumb: 0, retry: 3000 });
  const doSave = useCallback(async (force = false): Promise<boolean> => {
    const sv = saver.current;
    clearTimeout(sv.timer);
    if (store.saveState === 'conflict' && !force) return false;
    if (sv.inflight) { sv.again = true; return false; }
    if (store.saveState === 'saved' && !force) return true;
    sv.inflight = true;
    const startChanges = sv.changes;
    store.saveState = 'saving';
    store.emit();
    try {
      const r = await api.saveDiagram(store.diagramId, { name: store.name, event: store.event, doc: store.buildDoc(), version: store.version, force });
      store.version = r.version;
      sv.retry = 3000;
      store.saveState = sv.changes === startChanges ? 'saved' : 'dirty';
      store.emit();
      if (Date.now() - sv.lastThumb > 15000 || store.saveState === 'saved') {
        sv.lastThumb = Date.now();
        void uploadThumb();
      }
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        store.saveState = 'conflict';
        setConflictOpen(true);
      } else {
        store.saveState = e instanceof ApiError && e.status === 0 ? 'offline' : 'error';
        sv.timer = window.setTimeout(() => doSave(), sv.retry);
        sv.retry = Math.min(30000, sv.retry * 2);
      }
      store.emit();
      return false;
    } finally {
      sv.inflight = false;
      if (sv.again) { sv.again = false; schedule(400); }
      else if (store.saveState === 'dirty') schedule(800);
    }
  }, [store]);

  const uploadThumb = useCallback(async () => {
    try {
      const blob = await renderThumb({ items: store.items, lookup: store.lookup, ppf: store.ppf, map: store.map, image: engineImage() });
      if (blob) await api.saveThumb(store.diagramId, blob);
    } catch { /* thumbnails are best effort */ }
  }, [store]);
  const engineImage = () => imageRef.current;
  const imageRef = useRef(image);
  imageRef.current = image;

  const schedule = useCallback((ms = 1200) => {
    const sv = saver.current;
    clearTimeout(sv.timer);
    sv.timer = window.setTimeout(() => doSave(), ms);
  }, [doSave]);

  useEffect(() => {
    store.onDirty = () => { saver.current.changes++; schedule(); };
    const online = () => { if (store.saveState === 'offline' || store.saveState === 'error') doSave(); };
    const unload = (e: BeforeUnloadEvent) => {
      if (store.saveState !== 'saved') { e.preventDefault(); e.returnValue = ''; doSave(); }
    };
    window.addEventListener('online', online);
    window.addEventListener('beforeunload', unload);
    setNavigationGuard(() => (store.saveState === 'saved' ? null : 'Your latest changes are still saving.'));
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('beforeunload', unload);
      setNavigationGuard(null);
      clearTimeout(saver.current.timer);
    };
  }, [store, schedule, doSave]);

  const goBack = useCallback(async () => {
    if (store.mode === 'resourceEdit') ctl.exitResourceEdit();
    if (store.mode === 'mapEdit') ctl.exitMapEdit();
    if (store.saveState !== 'saved') {
      const ok = await doSave();
      if (!ok && (store.saveState as string) !== 'saved') {
        toast('Could not save your latest changes. Please try again.', 'error', 5000);
        return;
      }
    }
    await uploadThumb();
    setNavigationGuard(null);
    navigate('/');
  }, [store, ctl, doSave, uploadThumb]);

  // ---- keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || document.querySelector('.modal-backdrop, .lightbox')) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key;
      const s = store;
      const handled = () => { e.preventDefault(); e.stopPropagation(); };
      if (mod && k.toLowerCase() === 's') { handled(); doSave(true).then((ok) => ok && toast('Saved', 'success', 1500)); return; }
      if (s.mode === 'mapEdit') {
        if (k === 'Escape') { handled(); if (s.mapDraft?.measuring) ctl.toggleMeasure(); }
        if ((k === 'Delete' || k === 'Backspace') && s.mapDraft?.selectedZone) { handled(); ctl.deleteZone(); }
        return;
      }
      if (mod && k.toLowerCase() === 'z') { handled(); if (s.mode !== 'normal') return; if (e.shiftKey) s.redo(); else s.undo(); return; }
      if (mod && k.toLowerCase() === 'y') { handled(); if (s.mode === 'normal') s.redo(); return; }
      if (k === 'Escape') {
        handled();
        setMenu(null);
        if (s.mode === 'resourceEdit') ctl.exitResourceEdit();
        else if (s.tool === 'measure') s.setTool('select');
        else s.select([]);
        return;
      }
      if (s.mode !== 'normal') return;
      if (mod && k.toLowerCase() === 'c') { if (s.copy()) handled(); return; }
      if (mod && k.toLowerCase() === 'x') { if (s.copy()) { handled(); s.deleteSelection(); } return; }
      if (mod && k.toLowerCase() === 'v') { handled(); s.paste(); return; }
      if (mod && k.toLowerCase() === 'd') { handled(); s.duplicate(); return; }
      if (mod && k.toLowerCase() === 'g') { handled(); s.toggleGroup(); return; }
      if (mod && k.toLowerCase() === 'a') { handled(); s.select(s.items.filter((i) => !i.locked).map((i) => i.id)); return; }
      if (!mod && k.toLowerCase() === 'm') { handled(); s.setTool(s.tool === 'measure' ? 'select' : 'measure'); return; }
      if (!s.selection.length) return;
      if (k === 'Delete' || k === 'Backspace') { handled(); s.deleteSelection(); return; }
      if (k.startsWith('Arrow')) {
        handled();
        const step = e.shiftKey ? 10 : 1; // map pixels
        const dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0;
        const dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0;
        s.nudge(dx, dy);
        return;
      }
      if (mod && (k === '-' || k === '_')) { handled(); s.layerExtreme(-1); return; }
      if (mod && (k === '+' || k === '=')) { handled(); s.layerExtreme(1); return; }
      if (!mod && (k === '-' || k === '_')) { handled(); s.layerStep(-1); return; }
      if (!mod && (k === '+' || k === '=')) { handled(); s.layerStep(1); return; }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store, ctl, doSave]);

  // ---- drag from sidebar onto canvas
  const onDrop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData('text/x-np-resource');
    const eng = engineRef.current;
    if (!id || !eng) return;
    e.preventDefault();
    const r = hostRef.current!.getBoundingClientRect();
    store.addResource(id, eng.toWorld(e.clientX - r.left, e.clientY - r.top));
  };

  const s = store;
  const sel = s.selection.length;
  const mapEdit = s.mode === 'mapEdit';
  const normal = s.mode === 'normal';
  const contextItems: MenuEntry[] = menu?.onItem ? [
    ...(s.selectionLocked ? [{ label: 'Unlock', icon: 'unlock' as IconName, onSelect: () => s.toggleLock() }] : [{ label: 'Lock in place', icon: 'lock' as IconName, onSelect: () => s.toggleLock() }]),
    ...(s.selectionUnits.length > 1 && !s.selectionLocked ? [{ label: 'Line up or space evenly…', icon: 'alignCenterX' as IconName, onSelect: () => setArrange({ x: menu.x, y: menu.y }) }] : []),
    'divider',
    { label: 'Duplicate', icon: 'copy', shortcut: `${MOD}D`, onSelect: () => s.duplicate() },
    { label: 'Copy', icon: 'copy', shortcut: `${MOD}C`, onSelect: () => s.copy() },
    { label: 'Delete', icon: 'trash', shortcut: 'Del', danger: true, onSelect: () => s.deleteSelection() },
    'divider',
    ...(s.selectionIsGroup ? [{ label: 'Ungroup Resources', icon: 'ungroup' as IconName, shortcut: `${MOD}G`, onSelect: () => s.toggleGroup() }]
      : sel > 1 ? [{ label: 'Group Resources', icon: 'group' as IconName, shortcut: `${MOD}G`, onSelect: () => s.toggleGroup() }] : []),
    { label: 'Bring Forward', icon: 'layersUp', shortcut: '+', onSelect: () => s.layerStep(1) },
    { label: 'Send Backward', icon: 'layersDown', shortcut: '−', onSelect: () => s.layerStep(-1) },
    { label: 'Bring to Front', icon: 'toFront', shortcut: `${MOD}+`, onSelect: () => s.layerExtreme(1) },
    { label: 'Send to Back', icon: 'toBack', shortcut: `${MOD}−`, onSelect: () => s.layerExtreme(-1) },
  ] : [
    { label: 'Paste', icon: 'copy', shortcut: `${MOD}V`, onSelect: () => s.paste() },
    { label: 'Select all', icon: 'pointer', shortcut: `${MOD}A`, onSelect: () => s.select(s.items.filter((i) => !i.locked).map((i) => i.id)) },
  ];

  const eng = engineRef.current;
  const overflowItems: MenuEntry[] = [
    { label: 'Zoom in', icon: 'zoomIn', onSelect: () => eng?.zoomAt(1.25) },
    { label: 'Zoom out', icon: 'zoomOut', onSelect: () => eng?.zoomAt(0.8) },
    { label: 'Fit to screen', icon: 'fit', onSelect: () => eng?.fit() },
    { label: 'Measure a distance', icon: 'measure', onSelect: () => s.setTool('measure') },
    { label: s.snapEnabled ? 'Turn snapping off' : 'Turn snapping on', icon: 'magnet', onSelect: () => { s.snapEnabled = !s.snapEnabled; s.emit(); } },
    'divider',
    { label: 'Event details', icon: 'calendar', onSelect: () => setEventOpen(true) },
    ...(isManager && normal ? [{ label: 'Edit room map', icon: 'map' as IconName, onSelect: () => ctl.enterMapEdit() }] : []),
  ];

  return (
    <div className={`editor ${drawer ? 'drawer-open' : ''} mode-${s.mode}`}>
      <header className="toolbar">
        <div className="tb-group">
          <button className="tb-btn" onClick={goBack} title="Back to My Diagrams" aria-label="Back to My Diagrams"><Icon name="back" /><span className="tb-label hide-lg">My Diagrams</span></button>
          <input className="name-input" value={s.name} onChange={(e) => s.setName(e.target.value)} aria-label="Diagram name" title={roomLabel(room.locationId)} />
        </div>
        <div className="tb-group tb-center">
          {!mapEdit && <>
            <ToolBtn icon="pointer" text="Select" label="Select and move items" active={s.tool === 'select'} onClick={() => s.setTool('select')} />
            <ToolBtn icon="hand" text="Move map" label="Drag the map around (or hold Space)" active={s.tool === 'pan'} onClick={() => s.setTool('pan')} />
            <ToolBtn className="hide-md" icon="measure" text="Measure" label="Measuring tape: drag between two points (M)" active={s.tool === 'measure'} onClick={() => s.setTool(s.tool === 'measure' ? 'select' : 'measure')} />
            <span className="tb-sep" />
            <ToolBtn icon="undo" text="Undo" label={`Undo (${MOD}Z)`} disabled={!s.canUndo || !normal} onClick={() => s.undo()} />
            <ToolBtn icon="redo" text="Redo" label={`Redo (${MOD}Shift+Z)`} disabled={!s.canRedo || !normal} onClick={() => s.redo()} />
            <span className="tb-sep hide-md" />
          </>}
          <ToolBtn className="hide-md" icon="zoomOut" text="Zoom out" label="Zoom out" onClick={() => eng?.zoomAt(0.8)} />
          <ToolBtn className="hide-md" icon="zoomIn" text="Zoom in" label="Zoom in" onClick={() => eng?.zoomAt(1.25)} />
          <ToolBtn className="hide-md" icon="fit" text="Fit" label="Fit the whole room on screen" onClick={() => eng?.fit()} />
          {!mapEdit && <>
            <ToolBtn className="hide-md" icon="magnet" text="Snap" label={s.snapEnabled ? 'Snapping on: items line up with each other (hold Ctrl to place freely)' : 'Snapping off'} active={s.snapEnabled} onClick={() => { s.snapEnabled = !s.snapEnabled; s.emit(); }} />
          </>}
          <button className="tb-btn show-md" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOverflow({ x: r.right, y: r.bottom + 6 }); }} aria-label="More tools"><Icon name="more" /></button>
        </div>
        <div className="tb-group tb-right">
          {mapEdit ? <span className="mode-pill">Editing room map</span> : <>
            {isManager && normal && <button className="tb-btn hide-md" onClick={() => ctl.enterMapEdit()} title="Edit room map (manager)"><Icon name="map" /><span className="tb-label hide-lg">Edit map</span></button>}
            <button className="tb-btn" onClick={() => doSave(true).then((ok) => ok && toast('Saved', 'success', 1500))} title={`Save (${MOD}S)`}><Icon name="save" /><span className="tb-label hide-sm">Save</span></button>
            <button className="btn btn-primary tb-export" onClick={() => setExportOpen(true)} disabled={!normal}><Icon name="download" size={18} /><span className="hide-sm">Download</span></button>
          </>}
        </div>
      </header>

      <div className="editor-body">
        <aside className="sidebar" aria-label="Editor tools">
          <button className="drawer-handle" onClick={() => setDrawer((d) => !d)} aria-label={drawer ? 'Close panel' : 'Open panel'}><span /></button>
          <Sidebar store={s} ctl={ctl} isManager={isManager} />
        </aside>
        <main className="workspace" onDragOver={(e) => { if (e.dataTransfer.types.includes('text/x-np-resource')) e.preventDefault(); }} onDrop={onDrop}>
          <div className="canvas-host" ref={hostRef} />
          {!s.map.imgW && (
            <div className="canvas-empty">
              <Icon name="map" size={36} />
              <p>This room doesn't have a floor plan yet.</p>
              {isManager && <p className="muted small">Open <b>Edit room map</b> to upload one.</p>}
            </div>
          )}
          {editingText && <TextEditOverlay store={s} engine={eng} id={editingText} onDone={() => setEditingText(null)} />}
          {normal && s.tool === 'measure' && <div className="mode-banner">{s.tapes.length ? <>Furniture snaps to your lines · <button className="link" onClick={() => s.setTapes([])}>Clear all</button></> : 'Drag between two points to measure'} · <button className="link" onClick={() => s.setTool('select')}>Done</button></div>}
          {s.mode === 'resourceEdit' && <div className="mode-banner">Editing resource for this room · <button className="link" onClick={() => ctl.exitResourceEdit()}>Exit</button></div>}
          <FloatingToolbar store={s} engine={engineReady} hidden={!!editingText} mod={MOD}
            onMore={(x, y) => setMenu({ x, y, onItem: true })} onArrange={(x, y) => setArrange({ x, y })} />
          <button className="fab show-mobile" onClick={() => setDrawer(true)}><Icon name={sel ? 'sliders' : 'plus'} /> {sel ? 'Item settings' : 'Add furniture'}</button>
        </main>
      </div>

      <footer className="bottombar">
        <UsageSummary store={s} />
        <span className="bb-zoom">{zoom}%</span>
        <SaveStatus state={s.saveState} onRetry={() => doSave(true)} />
      </footer>

      {menu && <Menu x={menu.x} y={menu.y} items={contextItems} onClose={() => setMenu(null)} />}
      {arrange && <Menu x={arrange.x} y={arrange.y} items={arrangeMenu(s)} onClose={() => setArrange(null)} />}
      {rowsOpen && <RowsDialog store={s} onClose={() => setRowsOpen(false)} onPlace={(id, layout) => { if (ctl.placeRows(id, layout)) setRowsOpen(false); }} />}
      {overflow && <Menu x={overflow.x} y={overflow.y} align="right" items={overflowItems} onClose={() => setOverflow(null)} />}
      {eventOpen && <EventDialog store={s} onClose={() => setEventOpen(false)} />}
      {exportOpen && <ExportFlow store={s} image={image} onClose={() => setExportOpen(false)} />}
      {conflictOpen && (
        <Modal title="This diagram changed somewhere else" onClose={() => setConflictOpen(false)}
          footer={<>
            <button className="btn" onClick={() => location.reload()}>Load the other version</button>
            <button className="btn btn-primary" onClick={() => { setConflictOpen(false); s.saveState = 'dirty'; doSave(true); }}>Keep my version</button>
          </>}>
          <p className="dialog-message">This diagram was saved from another tab or device while you were editing. Keep your version (replacing the other one), or load the other version (losing your recent changes here)?</p>
        </Modal>
      )}
    </div>
  );
}

function ToolBtn({ icon, text, label, onClick, active, disabled, className = '' }: { icon: IconName; text: string; label: string; onClick: () => void; active?: boolean; disabled?: boolean; className?: string }) {
  return (
    <button className={`tb-btn tb-tool ${active ? 'active' : ''} ${className}`} onClick={onClick} disabled={disabled} title={label} aria-label={label} aria-pressed={active}>
      <Icon name={icon} /><span className="tb-word">{text}</span>
    </button>
  );
}

function UsageSummary({ store }: { store: EditorStore }) {
  const { lines: parts, seats } = resourceSummary(store.items, store.lookup);
  const conflicts = store.conflicts.size;
  return (<>
    {seats > 0 && <b className="bb-seats" title="All chairs on this diagram, of every kind">Seats: {seats}</b>}
    <span className="bb-usage" title={parts.join(', ')}>
      {conflicts > 0 && <span className="bb-warn"><Icon name="alert" size={14} /> {conflicts} item{conflicts === 1 ? '' : 's'} overlapping</span>}
      {parts.length ? parts.join(' · ') : 'No furniture placed yet'}
    </span>
  </>);
}

function SaveStatus({ state, onRetry }: { state: EditorStore['saveState']; onRetry: () => void }) {
  const map = {
    saved: { icon: 'check' as IconName, text: 'Saved', cls: 'ok' },
    saving: { icon: 'save' as IconName, text: 'Saving…', cls: '' },
    dirty: { icon: 'edit' as IconName, text: 'Unsaved changes', cls: '' },
    offline: { icon: 'cloudOff' as IconName, text: 'Offline — will retry', cls: 'warn' },
    error: { icon: 'alert' as IconName, text: 'Unable to save', cls: 'err' },
    conflict: { icon: 'alert' as IconName, text: 'Changed elsewhere', cls: 'err' },
  }[state];
  return (
    <button className={`bb-save ${map.cls}`} onClick={state === 'error' || state === 'offline' ? onRetry : undefined} aria-live="polite">
      <Icon name={map.icon} size={14} /> {map.text}
    </button>
  );
}

function TextEditOverlay({ store, engine, id, onDone }: { store: EditorStore; engine: CanvasEngine | null; id: string; onDone: () => void }) {
  const item = store.itemById(id) as TextItem | undefined;
  const [text, setText] = useState(item?.text === 'Double-click to edit' ? '' : item?.text ?? '');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  if (!item || !engine) return null;
  const p = engine.toScreen(item.x, item.y);
  const sz = measureText({ ...item, text: text || ' ' });
  const fs = item.fontSize * engine.scale;
  const finish = () => {
    const t = text.trim() ? text : 'Text';
    if (t !== item.text) store.updateItems((i) => (i.id === id && i.type === 'text' ? { ...i, text: t } : i), { ids: [id] });
    onDone();
  };
  return (
    <textarea ref={ref} className="text-overlay" value={text} placeholder="Type here"
      onChange={(e) => setText(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); finish(); } e.stopPropagation(); }}
      style={{
        left: p.x, top: p.y, width: Math.max(80, sz.w * engine.scale + 24), height: Math.max(fs * 1.6, sz.h * engine.scale + 8),
        fontSize: Math.max(12, fs), color: item.color, background: item.showBackground ? item.background : 'rgba(255,255,255,0.9)',
        transform: `translate(-50%, -50%) rotate(${item.rotation}deg)`, fontFamily: FONT,
      }} />
  );
}
