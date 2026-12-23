import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Diagram, RoomData, SetupSummary, TextItem, User } from '../../shared/types';
import { emptyEvent } from '../../shared/types';
import { hasChairs, isBuiltIn, isFixed, tableId } from '../../shared/builtins';
import { isOnOldMap } from '../../shared/mapVersion';
import { blankName, roomLabel } from '../../shared/locations';
import { api, ApiError } from '../api';
import { goBack as leaveTo, navigate, roomList, setNavigationGuard } from '../router';
import { Icon, type IconName } from '../ui/Icon';
import { clearToasts, menuUnder, Modal, promptDialog, showMenu, toast, type MenuEntry } from '../ui/dialogs';
import { isCovered, isTyping, MOD } from '../ui/keys';
import { PHONE, useMedia, useSwipeDown } from '../ui/touch';
import { openReport } from '../ui/ReportDialog';
import { openShare } from '../ui/ShareDialog';
import { saveAsSetup, StartWith } from '../ui/setups';
import { menuTaken, settingsItems } from '../ui/siteMenu';
import { startTour, tourLink } from '../ui/tour';
import { CanvasEngine, type EngineCallbacks } from './engine';
import { EditorController } from './controller';
import { EventDialog, ExportFlow } from './ExportFlow';
import { loadImage, renderThumb, resourceSummary } from './sheet';
import { NewMap } from './NewMap';
import { Sidebar } from './Sidebar';
import { FloatingToolbar, arrangeMenu } from './FloatingToolbar';
import { FillPanel, SpaceBar } from './FillPanel';
import { EditorStore, NEW_TEXT } from './store';
import { FONT, measureText } from './render';

/** Opens a saved diagram (`id`), or a new one for a room (`newRoom`, blank or from a ready-made `setup`) that isn't saved until something changes. */
export function EditorPage({ id, newRoom, setup, user }: { id?: string; newRoom?: string; setup?: string; user: User }) {
  const created = useRef<string | null>(null); // our own new diagram, once it has been saved
  const [state, setState] = useState<{ key: string; diagram: Diagram; room: RoomData; image: HTMLImageElement | null; oldMap?: boolean; check?: string[] } | { error: string } | null>(null);
  const [offer, setOffer] = useState<SetupSummary[]>([]); // ready-made setups for the empty room that was opened
  useEffect(() => {
    if (id && id === created.current) return; // the blank diagram just got its own address; keep going
    let alive = true;
    setState(null);
    setOffer([]);
    (async () => {
      try {
        const diagram: Diagram = id ? (await api.diagram(id)).diagram : {
          id: '', ownerId: user.id, name: blankName(newRoom!), locationId: newRoom!, eventDate: null, weekday: null,
          version: 0, createdAt: 0, updatedAt: 0, thumbVersion: 0, event: emptyEvent(), doc: { items: [], resourceSnapshots: {} },
        };
        if (setup && !id) {
          const from = await api.setup(setup);
          Object.assign(diagram, { name: blankName(from.locationId), locationId: from.locationId, // the event still needs its own name
            event: from.event, doc: from.doc });
        }
        const offers = id || setup ? [] : api.setups().then((r) => r.setups.filter((s) => s.locationId === newRoom), () => []);
        const room = await api.room(diagram.locationId);
        const image = room.map.imageUrl ? await loadImage(room.map.imageUrl).catch(() => null) : null;
        await document.fonts?.load(`700 16px ${FONT}`).catch(() => {});
        const start = await offers;
        if (alive) { setOffer(start); setState({ key: id ?? `${newRoom} ${setup ?? ''}`, diagram, room, image, oldMap: isOnOldMap(diagram.doc, room.map) }); }
      } catch (e) {
        if (alive) setState({ error: e instanceof Error ? e.message : 'Could not open this diagram.' });
      }
    })();
    return () => { alive = false; };
  }, [id, newRoom, setup, user.id]);

  if (!state) return <div className="page-center"><div className="spinner" /><p className="muted">Opening diagram…</p></div>;
  if ('error' in state) return (
    <div className="page-center">
      <p>{state.error}</p>
      <button className="btn btn-primary" onClick={() => navigate('/')}>Back to My Diagrams</button>
    </div>
  );
  if (state.oldMap) return <NewMap diagram={state.diagram} room={state.room} image={state.image} user={user} setup={id ? undefined : setup}
    onDone={(diagram, check) => setState({ ...state, diagram, check, oldMap: false })} />;
  return <>
    <EditorView key={state.key} check={state.check} diagram={state.diagram} room={state.room} image={state.image} user={user}
      onCreated={(newId) => { created.current = newId; navigate(`/d/${newId}`, true); }} />
    {offer.length > 0 && <StartWith setups={offer} roomPicture={state.room.map.thumbUrl} locationId={state.diagram.locationId} onClose={() => setOffer([])} />}
  </>;
}

function useStore(store: EditorStore) {
  return useSyncExternalStore(store.subscribe, store.getRev);
}

function EditorView({ diagram, room, image: initialImage, user, check, onCreated }: { check?: string[]; diagram: Diagram; room: RoomData; image: HTMLImageElement | null; user: User; onCreated: (id: string) => void }) {
  const isManager = user.role === 'manager';
  const store = useMemo(() => new EditorStore({ id: diagram.id, name: diagram.name, event: diagram.event, doc: diagram.doc, version: diagram.version, room }), [diagram, room]);
  useStore(store);
  const hostRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<CanvasEngine | null>(null);
  const [image, setImage] = useState(initialImage);
  const [zoom, setZoom] = useState(100);
  // the engine is made once, but the menus should always be this render's
  const menus = useRef<{ canvas: EngineCallbacks['onContextMenu'] }>({ canvas: () => {} });
  const [editingText, setEditingText] = useState<string | null>(null);
  const [eventOpen, setEventOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(() => new URLSearchParams(location.search).has('export'));
  // phones: the side panel is a sheet, open for adding things, for the selected item, or for a manager's map/item editing
  const phone = useMedia(PHONE);
  const [drawer, setDrawer] = useState<'add' | 'item' | 'panel' | null>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const closeDrawer = useCallback(() => setDrawer(null), []);
  useSwipeDown(sheetRef, closeDrawer, PHONE);
  const [conflictOpen, setConflictOpen] = useState(false);
  const [fillWith, setFillWith] = useState<string | undefined>();
  const [engineReady, setEngineReady] = useState<CanvasEngine | null>(null);

  const ctl = useMemo(() => new EditorController(store, {
    editEvent: () => setEventOpen(true),
    editText: (id) => { setDrawer(null); setEditingText(id); },
    added: (name, again) => {
      if (!matchMedia(PHONE).matches) return;
      setDrawer(null); // show the room, with the new item in it
      engineRef.current?.pulse();
      toast(`${name} added`, 'success', 4500, again && { label: 'Add another', onClick: again }, 'added');
    },
    fillArea: (id) => { setDrawer(null); clearToasts(); setFillWith(id); store.setTool('fill'); },
    setImage: (img) => { setImage(img); engineRef.current?.setImage(img); },
  }), [store]);

  // ---- canvas engine
  useEffect(() => {
    const host = hostRef.current!;
    const engine = new CanvasEngine(host, store, initialImage, {
      onContextMenu: (x, y, on) => menus.current.canvas(x, y, on),
      onEditText: (id) => setEditingText(id),
      onMeasured: (px) => ctl.onMeasured(px),
    });
    engine.zoomListener = setZoom;
    engineRef.current = engine;
    setEngineReady(engine);
    ctl.engine = engine;
    store.onMessage = (m) => toast(m, 'error', 4500);
    if (check?.length) { store.select(check); store.emit(); } // just moved to a new map, and these need a look
    if (new URLSearchParams(location.search).has('export')) history.replaceState(null, '', location.pathname);
    // test/debug hook, only when explicitly enabled in this browser
    if (localStorage.getItem('np-debug')) (window as any).__np = { store, engine };
    return () => { engine.destroy(); engineRef.current = null; };
  }, [store, ctl, initialImage]);

  // ---- autosave
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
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
      const work = { name: store.name, event: store.event, doc: store.buildDoc() };
      if (store.diagramId) store.version = (await api.saveDiagram(store.diagramId, { ...work, version: store.version, force })).version;
      else {
        const d = (await api.createDiagram({ ...work, locationId: store.room.locationId })).diagram;
        store.diagramId = d.id;
        store.version = d.version;
        if (alive.current) onCreated(d.id);
        else window.dispatchEvent(new Event('np:diagrams')); // already back on My Diagrams: show it there
      }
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
    if (!store.diagramId) return; // nothing was changed, so nothing was saved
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
      if (store.saveState === 'dirty') void doSave(); // left with the browser's Back button
    };
  }, [store, schedule, doSave]);

  const leave = useCallback(async (go: () => void) => {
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
    go();
  }, [store, ctl, doSave, uploadThumb]);
  useEffect(() => {
    if (!engineReady) return;
    const me = (tourLink.editor = { store, engine: engineReady, leave });
    return () => { if (tourLink.editor === me) tourLink.editor = null; };
  }, [store, engineReady, leave]);
  /** Back to the list this room was picked from: the G rooms, the outdoor spaces, My Diagrams… */
  const goBack = () => leave(() => leaveTo(roomList(store.room.locationId, !store.diagramId)));
  const goHome = () => leave(() => navigate('/'));

  /** Sharing and ready-made setups use the saved diagram, so save it (and its picture) first. */
  const savedId = useCallback(async (): Promise<string | null> => {
    for (let i = 0; i < 40 && (!store.diagramId || store.saveState !== 'saved') && store.saveState !== 'conflict'; i++) {
      if (!saver.current.inflight && !(await doSave(!store.diagramId))) await new Promise((r) => setTimeout(r, 200));
      else if (saver.current.inflight) await new Promise((r) => setTimeout(r, 200));
    }
    if (!store.diagramId || store.saveState !== 'saved') { toast('Could not save this diagram. Please try again.', 'error', 5000); return null; }
    await uploadThumb();
    return store.diagramId;
  }, [store, doSave, uploadThumb]);
  const share = async () => { const id = await savedId(); if (id) void openShare({ id, name: store.name }); };
  const makeSetup = async () => { const id = await savedId(); if (id) void saveAsSetup(id, store.event.eventName, store.room.locationId); };
  /** Carry on in a copy. The one that was open stays as it is. */
  const makeCopy = async () => {
    const id = await savedId();
    if (!id) return;
    try {
      const { diagram: copy } = await api.duplicateDiagram(id);
      setNavigationGuard(null);
      navigate(`/d/${copy.id}`);
      toast('This is your new copy. The original is safe in My Diagrams.', 'success', 6000);
    } catch (e: any) { toast(e.message, 'error', 5000); }
  };

  // ---- keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || isCovered()) return;
      const eng = engineRef.current;
      if (!eng) return;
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
        if (s.mode === 'resourceEdit') ctl.exitResourceEdit();
        else if (s.tool === 'measure' || s.tool === 'fill') s.setTool('select');
        else if (s.several) s.setSeveral(false);
        else s.select([]);
        return;
      }
      if (s.mode !== 'normal') return;
      if (mod && k.toLowerCase() === 'c') { if (s.copy()) handled(); return; }
      if (mod && k.toLowerCase() === 'x') { if (s.copy()) { handled(); s.deleteSelection(); } return; }
      if (mod && k.toLowerCase() === 'v') { handled(); s.paste(); return; }
      if (mod && k.toLowerCase() === 'd') { handled(); s.duplicate(); return; }
      if (mod && k.toLowerCase() === 'g') { handled(); s.toggleGroup(); return; }
      if (mod && k.toLowerCase() === 'a') { handled(); s.selectAll(); return; }
      if (mod && k === '0') { handled(); eng.smoothFit(); return; }
      if (mod && k.toLowerCase() === 'p') { handled(); setExportOpen(true); return; }
      if (!mod && !e.altKey) {
        const tools: Record<string, () => void> = {
          v: () => s.setTool('select'), h: () => s.setTool('pan'), m: () => s.setTool(s.tool === 'measure' ? 'select' : 'measure'),
          a: () => ctl.fillArea(), g: () => s.setCheckSpace(!s.checkSpace),
          t: () => ctl.editText(s.addText()), r: () => s.addShape('rect'), c: () => s.addShape('ellipse'), l: () => s.addShape('line'), e: () => ctl.addArrow(e.shiftKey ? 'curved' : 'arrow'),
          z: () => eng.smoothZoom(e.shiftKey ? 0.7 : 1.4), f: () => eng.smoothFit(),
          s: () => { s.toggleSnap(); toast(s.snapEnabled ? 'Snapping is on' : 'Snapping is off', 'info', 1500); },
          '/': () => { setDrawer('add'); document.querySelector<HTMLInputElement>('.find-furniture')?.focus(); },
        };
        const go = tools[k.toLowerCase()];
        if (go) { handled(); if (!e.repeat || k.toLowerCase() === 'z') go(); return; }
      }
      if (!s.selection.length) return;
      if (!mod && !e.altKey && !e.repeat && k.toLowerCase() === 'q') { handled(); s.turnSelection(); return; }
      if (!mod && !e.altKey && !e.repeat && k.toLowerCase() === 'k') { handled(); s.toggleLock(); return; }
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
      // with or without Shift (which turns [ and ] into { and })
      if (!mod && (k === '-' || k === '_' || k === '[' || e.code === 'BracketLeft')) { handled(); s.layerStep(-1); return; }
      if (!mod && (k === '+' || k === '=' || k === ']' || e.code === 'BracketRight')) { handled(); s.layerStep(1); return; }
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
  const eng = engineRef.current;
  const report = (message?: string) => openReport({ kind: 'measurement', locationId: room.locationId, message });

  /** Right-click (or More) on selected furniture, text or shapes. */
  useEffect(() => { setDrawer(phone && s.mode !== 'normal' ? 'panel' : null); }, [phone, s.mode]);
  // measuring happens on the map, so get the sheet out of the way, and bring it back for the answer
  const picking = !!s.mapDraft?.measuring, wasPicking = useRef(false);
  useEffect(() => {
    if (phone && picking) setDrawer(null);
    else if (phone && wasPicking.current && mapEdit) setDrawer('panel');
    wasPicking.current = picking;
  }, [phone, picking]);
  useEffect(() => { if (drawer) clearToasts(); }, [drawer]);
  useEffect(() => { if (!sel) setDrawer((d) => (d === 'item' ? null : d)); }, [sel]);
  const rename = async () => {
    const name = await promptDialog({ title: 'Event name', label: 'What is this event called?', value: s.event.eventName, confirm: 'Save', placeholder: "e.g. Women's Ministry Brunch" });
    if (name && name !== s.event.eventName) s.setName(name);
  };

  const itemMenu = (x: number, y: number): MenuEntry[] => {
    // read right now: the right-click itself may have just selected this item
    const picked = s.selectedItems, one = picked.length === 1 ? picked[0] : null;
    const oneId = one?.type === 'resource' ? tableId(one.resourceId) : '', oneDef = oneId ? s.lookup(oneId) : undefined;
    const tables = s.chairTables, sit = tables.length > 0 && tables.length === picked.length, on = sit && tables.every(hasChairs);
    const chairs: MenuEntry[] = sit ? [{ label: on ? 'Take the chairs away' : 'Put chairs around it', icon: 'chair', onSelect: () => s.setChairs(tables, !on) }] : [];
    if (picked.some(isFixed)) return [...chairs, 'divider', { label: 'Report wrong size…', icon: 'flag', onSelect: () => report(`${oneDef?.name}: `) }];
    const roomOnly = picked.every(isBuiltIn);
    return [
    ...chairs,
    ...(phone && !s.selectionLocked ? [{ label: 'Settings…', icon: 'sliders' as const, onSelect: () => setDrawer('item') }] : []),
    ...(s.selectionLocked ? [] : [
      ...(roomOnly ? [] : [
        { label: 'Duplicate', icon: 'copy' as const, shortcut: `${MOD}D`, onSelect: () => s.duplicate() },
        { label: 'Copy', icon: 'copy' as const, shortcut: `${MOD}C`, onSelect: () => s.copy() },
      ]),
      { label: 'Turn a quarter turn', icon: 'rotate' as const, shortcut: 'Q', onSelect: () => s.turnSelection() },
      ...(one?.type === 'text' ? [{ label: 'Edit words', icon: 'edit' as const, onSelect: () => ctl.editText(one.id) }] : []),
      ...(oneDef && !roomOnly ? [{ label: 'Fill an area with these…', icon: 'fill' as const, onSelect: () => ctl.fillArea(oneDef.id) }] : []),
      ...(s.selectionUnits.length > 1 ? [{ label: 'Line up or space evenly…', icon: 'alignCenterX' as const, onSelect: () => showMenu(x, y, arrangeMenu(s)) }] : []),
      ...(s.selectionIsGroup || picked.length > 1 ? [{ label: s.selectionIsGroup ? 'Ungroup' : 'Group together', icon: s.selectionIsGroup ? 'ungroup' as const : 'group' as const, shortcut: `${MOD}G`, onSelect: () => s.toggleGroup() }] : []),
    ]),
    ...(s.selectionLocked || s.several ? [] : [{ label: 'Select more things', icon: 'check' as const, shortcut: 'Shift+click', onSelect: () => s.setSeveral(true) }]),
    { label: s.selectionLocked ? 'Unlock' : 'Lock in place', icon: s.selectionLocked ? 'unlock' : 'lock', shortcut: 'K', onSelect: () => s.toggleLock() },
    ...(s.selectionLocked ? [] : [
      'divider' as const,
      { label: 'Bring forward', icon: 'layersUp' as const, shortcut: 'Shift+]', onSelect: () => s.layerStep(1) },
      { label: 'Send backward', icon: 'layersDown' as const, shortcut: 'Shift+[', onSelect: () => s.layerStep(-1) },
      { label: 'Bring to front', icon: 'toFront' as const, shortcut: `${MOD}+`, onSelect: () => s.layerExtreme(1) },
      { label: 'Send to back', icon: 'toBack' as const, shortcut: `${MOD}−`, onSelect: () => s.layerExtreme(-1) },
    ]),
    ...(oneDef ? [
      'divider' as const,
      ...(isManager && s.resourceById.has(oneDef.id) ? [{ label: 'Change this item for the room…', icon: 'sliders' as const, onSelect: () => ctl.startResourceEdit(oneDef.id) }] : []),
      { label: 'Report wrong size…', icon: 'flag' as const, onSelect: () => report(`${oneDef.name}: `) },
    ] : []),
    ...(s.selectionLocked || roomOnly ? [] : ['divider' as const, { label: 'Delete', icon: 'trash' as const, shortcut: 'Del', danger: true, onSelect: () => s.deleteSelection() }]),
    ];
  };

  const viewItems = (): MenuEntry[] => [
    { label: 'Fit the whole room', icon: 'fit', shortcut: 'F', onSelect: () => eng?.smoothFit() },
    { label: s.snapEnabled ? 'Turn snapping off' : 'Turn snapping on', icon: 'magnet', shortcut: 'S', onSelect: () => s.toggleSnap() },
    ...(normal ? [spaceItem()] : []),
  ];
  function spaceItem(): MenuEntry { return { label: s.checkSpace ? 'Stop checking walking space' : 'Check walking space', icon: 'gap', shortcut: 'G', onSelect: () => s.setCheckSpace(!s.checkSpace) }; }
  const shareItems = (): MenuEntry[] => [
    { label: 'Share a link…', icon: 'share', onSelect: share },
    { label: 'Make a copy', icon: 'copy', disabled: !s.diagramId, onSelect: makeCopy },
    ...(isManager ? [{ label: 'Save as a ready-made setup…', icon: 'bookmark' as const, disabled: s.items.every(isBuiltIn) && !s.diagramId, onSelect: makeSetup }] : []),
  ];

  /** Right-click on the room itself. New things go right where you clicked. */
  const roomMenu = (at: { x: number; y: number }, tapeId?: string): MenuEntry[] => [
    ...(tapeId ? [
      { label: 'Delete this measurement', icon: 'trash' as const, danger: true, onSelect: () => s.setTapes(s.tapes.filter((t) => t.id !== tapeId)) },
      { label: 'Clear all measurements', icon: 'measure' as const, onSelect: () => s.setTapes([]) },
      'divider' as const,
    ] : []),
    { label: 'Paste here', icon: 'copy', shortcut: `${MOD}V`, disabled: !s.canPaste, onSelect: () => s.paste(undefined, 'paste', at) },
    { label: 'Add text here', icon: 'text', onSelect: () => ctl.editText(s.addText(at)) },
    { label: 'Add a rectangle here', icon: 'square', onSelect: () => s.addShape('rect', at) },
    { label: 'Fill an area…', icon: 'fill', shortcut: 'A', onSelect: () => ctl.fillArea() },
    { label: 'Measure a distance', icon: 'measure', shortcut: 'M', onSelect: () => s.setTool('measure') },
    'divider',
    { label: 'Select several…', icon: 'check', shortcut: 'Drag a box', disabled: !s.items.length, onSelect: () => s.setSeveral(true) },
    { label: 'Select all', icon: 'pointer', shortcut: `${MOD}A`, disabled: !s.items.length, onSelect: () => s.selectAll() },
    ...viewItems(),
    'divider',
    { label: 'Report a wrong measurement…', icon: 'flag', onSelect: () => report() },
  ];
  menus.current = {
    canvas: (x, y, on) => showMenu(x, y, on.item ? itemMenu(x, y) : roomMenu(on.at, on.tapeId)),
  };

  /** The three dots on small screens, and right-click on the bars around the room. */
  const moreItems = (): MenuEntry[] => phone && normal ? [
    { label: 'Home', icon: 'home', onSelect: goHome },
    { label: 'Event name', icon: 'edit', onSelect: rename },
    { label: 'Save now', icon: 'save', onSelect: () => doSave(true).then((ok) => ok && toast('Saved', 'success', 1500)) },
    { label: 'Download or print', icon: 'download', onSelect: () => setExportOpen(true) },
    ...shareItems(),
    'divider',
    spaceItem(),
    { label: 'Select several…', icon: 'check', shortcut: 'Drag a box', disabled: !s.items.length, onSelect: () => s.setSeveral(true) },
    { label: 'Select all', icon: 'pointer', disabled: !s.items.length, onSelect: () => s.selectAll() },
    { label: 'Paste', icon: 'copy', disabled: !s.canPaste, onSelect: () => s.paste() },
    { label: s.snapEnabled ? 'Turn snapping off' : 'Turn snapping on', icon: 'magnet', onSelect: () => s.toggleSnap() },
    ...(isManager ? [{ label: 'Edit room map', icon: 'map' as const, onSelect: () => ctl.enterMapEdit() }] : []),
    'divider',
    ...settingsItems(),
    { label: 'Send a report…', icon: 'flag', onSelect: () => openReport({ locationId: room.locationId }) },
  ] : [
    { label: 'Zoom in', icon: 'zoomIn', shortcut: 'Z', onSelect: () => eng?.smoothZoom(1.4) },
    { label: 'Zoom out', icon: 'zoomOut', shortcut: 'Shift+Z', onSelect: () => eng?.smoothZoom(0.7) },
    ...viewItems(),
    ...(normal ? [
      { label: 'Measure a distance', icon: 'measure' as const, shortcut: 'M', onSelect: () => s.setTool('measure') },
      'divider' as const,
      { label: 'Event details', icon: 'calendar' as const, onSelect: () => setEventOpen(true) },
      { label: 'Download or print', icon: 'download' as const, shortcut: `${MOD}P`, onSelect: () => setExportOpen(true) },
      ...shareItems(),
      ...(isManager ? [{ label: 'Edit room map', icon: 'map' as const, onSelect: () => ctl.enterMapEdit() }] : []),
    ] : []),
    'divider',
    ...settingsItems(),
    { label: 'Send a report…', icon: 'flag', onSelect: () => openReport({ locationId: room.locationId }) },
  ];

  const fillPanel = <FillPanel key={s.fillEdit?.groupId ?? fillWith ?? ''} store={s} engine={engineReady} startWith={fillWith} phone={phone}
    onPlaced={(n, id) => toast(`Added ${n} as one group`, 'success', 7000, { label: 'Fill another area', onClick: () => ctl.fillArea(id) })} />;

  return (
    <div className={`editor ${drawer ? 'drawer-open' : ''} mode-${s.mode}`}
      onContextMenu={(e) => { if (menuTaken(e.nativeEvent)) return; e.preventDefault(); showMenu(e.clientX, e.clientY, moreItems()); }}>
      {phone ? (
        <header className="toolbar phone-bar">
          <button className="tb-btn" onClick={goBack} aria-label="Back"><Icon name="back" size={24} /></button>
          {normal ? (
            <button className="tb-title" onClick={rename} aria-label={s.event.eventName ? `${s.name}. Tap to rename` : 'Name your event'}>
              <b><span>{s.event.eventName || 'Name your event'}</span><Icon name="edit" size={14} /></b>
              <SaveLine state={s.saveState} blank={!s.diagramId} room={roomLabel(room.locationId)} />
            </button>
          ) : <span className="tb-title"><b><span>{mapEdit ? 'Editing room map' : 'Editing furniture'}</span></b><small>{roomLabel(room.locationId)}</small></span>}
          <button className="tb-btn" aria-label="More tools" onClick={(e) => menuUnder(e.currentTarget, moreItems(), 'right')}><Icon name="more" size={22} /></button>
          {normal && <button className="btn btn-primary tb-export" aria-label="Download" onClick={() => setExportOpen(true)}><Icon name="download" size={20} /></button>}
        </header>
      ) : (
      <header className="toolbar">
        <div className="tb-group">
          <button className="tb-btn" onClick={goBack} title="Back to where you were" aria-label="Back"><Icon name="back" /><span className="tb-label hide-lg">Back</span></button>
          <button className="tb-btn" onClick={goHome} title="Home (My Diagrams)" aria-label="Home"><Icon name="home" /><span className="tb-label hide-lg">Home</span></button>
          <input className="name-input" value={s.event.eventName} onChange={(e) => s.setName(e.target.value)} placeholder="Name your event" aria-label="Event name" title={`${roomLabel(room.locationId)}. This name is how you find it in My Diagrams`} />
        </div>
        <div className="tb-group tb-center">
          {!mapEdit && <>
            <ToolBtn icon="pointer" text="Select" label="Select and move items (V)" active={s.tool === 'select'} onClick={() => s.setTool('select')} />
            <ToolBtn icon="hand" text="Move map" label="Drag the map around (H, or hold Space)" active={s.tool === 'pan'} onClick={() => s.setTool('pan')} />
            <ToolBtn className="hide-md" icon="measure" text="Measure" label="Measuring tape: drag between two points (M)" active={s.tool === 'measure'} onClick={() => s.setTool(s.tool === 'measure' ? 'select' : 'measure')} />
            <ToolBtn className="hide-md" icon="gap" text="Spacing" label="Check walking space between tables (G)" active={s.checkSpace} onClick={() => s.setCheckSpace(!s.checkSpace)} />
            <span className="tb-sep" />
            <ToolBtn icon="undo" text="Undo" label={`Undo (${MOD}Z)`} disabled={!s.canUndo || !normal} onClick={() => s.undo()} />
            <ToolBtn icon="redo" text="Redo" label={`Redo (${MOD}Shift+Z)`} disabled={!s.canRedo || !normal} onClick={() => s.redo()} />
            <span className="tb-sep hide-md" />
          </>}
          <ToolBtn className="hide-md" icon="zoomOut" text="Zoom out" label="Zoom out (Shift+Z)" onClick={() => eng?.smoothZoom(0.7)} />
          <ToolBtn className="hide-md" icon="zoomIn" text="Zoom in" label="Zoom in (Z)" onClick={() => eng?.smoothZoom(1.4)} />
          <ToolBtn className="hide-md" icon="fit" text="Fit" label="Fit the whole room on screen (F)" onClick={() => eng?.smoothFit()} />
          {!mapEdit && <>
            <ToolBtn className="hide-md" icon="magnet" text="Snap" label={s.snapEnabled ? 'Snapping on: items line up with each other (S to switch, or hold Ctrl to place freely)' : 'Snapping off (S)'} active={s.snapEnabled} onClick={() => s.toggleSnap()} />
          </>}
          <button className="tb-btn show-md" onClick={(e) => menuUnder(e.currentTarget, moreItems(), 'right')} aria-label="More tools"><Icon name="more" /></button>
        </div>
        <div className="tb-group tb-right">
          {mapEdit ? <span className="mode-pill">Editing room map</span> : <>
            {isManager && normal && <button className="tb-btn tb-tool hide-md" onClick={() => ctl.enterMapEdit()} title="Edit room map (manager)"><Icon name="map" /><span className="tb-word">Edit map</span></button>}
            {normal && <button className="tb-btn tb-tool hide-md" onClick={makeCopy} disabled={!s.diagramId} title="Make a copy and keep working in it. This one stays as it is"><Icon name="copy" /><span className="tb-word">Make a copy</span></button>}
            {normal && <button className="tb-btn tb-tool" onClick={(e) => menuUnder(e.currentTarget, shareItems(), 'right')} title="Share a link, or make a copy"><Icon name="share" /><span className="tb-word">Share</span></button>}
            <button className="tb-btn tb-tool" onClick={() => doSave(true).then((ok) => ok && toast('Saved', 'success', 1500))} title={`Save (${MOD}S)`}><Icon name="save" /><span className="tb-word">Save</span></button>
            <button className="btn btn-primary tb-export" onClick={() => setExportOpen(true)} disabled={!normal}><Icon name="download" size={18} /><span className="hide-sm">Download</span></button>
          </>}
        </div>
      </header>
      )}

      <div className="editor-body">
        <aside ref={sheetRef} className="sidebar" aria-label="Editor tools" {...(phone && !drawer ? { inert: '' } : {})}>
          {phone && (
            <div className="sheet-head">
              <i />
              <b>{drawer === 'item' ? 'Settings' : normal ? 'Add to the room' : mapEdit ? 'Room map' : 'Furniture'}</b>
              <button className="icon-btn" onClick={closeDrawer} aria-label="Close panel"><Icon name="close" /></button>
            </div>
          )}
          <Sidebar store={s} ctl={ctl} isManager={isManager} fill={!phone && normal && s.tool === 'fill' && fillPanel} only={phone ? (drawer === 'item' ? 'item' : 'add') : undefined} />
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
          {normal && s.tool === 'fill' && !phone && !s.fillBox && !s.fillEdit && <FillHint store={s} />}
          {phone && normal && s.tool === 'fill' && fillPanel}
          {normal && s.checkSpace && (s.tool === 'select' || s.tool === 'pan') && <SpaceBar store={s} />}
          {normal && s.several && <div className="mode-banner">{sel ? `${s.selectionUnits.length} selected` : `${phone ? 'Tap' : 'Click'} things, or drag a box around them`} · <button className="link" onClick={() => s.setSeveral(false)}>Done</button></div>}
          {phone && picking && <div className="mode-banner">Tap two points on the map · <button className="link" onClick={() => ctl.toggleMeasure()}>Cancel</button></div>}
          {s.mode === 'resourceEdit' && <div className="mode-banner">Editing resource for this room · <button className="link" onClick={() => ctl.exitResourceEdit()}>Exit</button></div>}
          <FloatingToolbar store={s} engine={engineReady} hidden={!!editingText || drawer === 'item'} mod={MOD} onEdit={phone ? () => setDrawer('item') : undefined} onSeveral={phone ? () => s.setSeveral(true) : undefined}
            onMore={(x, y) => showMenu(x, y, itemMenu(x, y))} onArrange={(x, y) => showMenu(x, y, arrangeMenu(s))} />
          {phone && normal && <PhoneSeats store={s} />}
          {phone && normal && (
            <div className="phone-undo">
              <button data-tour="undo" aria-label="Undo" disabled={!s.canUndo} onClick={() => s.undo()}><Icon name="undo" size={22} /></button>
              <button aria-label="Redo" disabled={!s.canRedo} onClick={() => s.redo()}><Icon name="redo" size={22} /></button>
            </div>
          )}
          {phone && <div className={`sheet-cover ${drawer && drawer !== 'panel' ? 'on' : ''}`} onPointerDown={closeDrawer} />}
        </main>
      </div>

      {phone ? (
        <nav className="dock" aria-label="Tools">
          {normal ? <>
            <DockBtn main icon="plus" text="Add" onClick={() => setDrawer('add')} />
            <DockBtn icon="fill" tour="fill" text="Fill area" active={s.tool === 'fill'} onClick={() => (s.tool === 'fill' ? s.setTool('select') : ctl.fillArea())} />
            <DockBtn icon="measure" text="Measure" active={s.tool === 'measure'} onClick={() => s.setTool(s.tool === 'measure' ? 'select' : 'measure')} />
            <DockBtn icon="calendar" text="Event" onClick={() => setEventOpen(true)} />
            <DockBtn icon="fit" text="Whole room" onClick={() => eng?.smoothFit()} />
          </> : <button className="btn btn-primary btn-block" onClick={() => setDrawer((d) => (d ? null : 'panel'))}><Icon name={drawer ? 'map' : 'sliders'} size={18} /> {drawer ? 'Show the map' : 'Show options'}</button>}
        </nav>
      ) : (
      <footer className="bottombar">
        <UsageSummary store={s} />
        <span className="bb-zoom">{zoom}%</span>
        <button className="bb-report hide-sm" onClick={startTour}><Icon name="help" size={14} /> Tutorial</button>
        <button className="bb-report hide-sm" onClick={() => openReport({ locationId: room.locationId })}><Icon name="flag" size={14} /> Report a problem</button>
        <SaveStatus blank={!s.diagramId} state={s.saveState} onRetry={() => doSave(true)} />
      </footer>
      )}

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

function FillHint({ store }: { store: EditorStore }) {
  return <div className="mode-banner">Drag a box on the floor to fill it · <button className="link" onClick={() => store.setTool('select')}>Cancel</button></div>;
}

function DockBtn({ icon, text, active, main, tour, onClick }: { tour?: string; icon: IconName; text: string; active?: boolean; main?: boolean; onClick: () => void }) {
  return <button data-tour={tour} className={`${main ? 'main' : ''} ${active ? 'on' : ''}`} aria-pressed={active} onClick={onClick}><i><Icon name={icon} size={22} /></i><span>{text}</span></button>;
}

/** Under the name on phones: is it saved, and which room is this. */
function SaveLine({ state, blank, room }: { state: EditorStore['saveState']; blank: boolean; room: string }) {
  const text = { saved: blank ? '' : 'Saved', saving: 'Saving…', dirty: 'Saving…', offline: 'Offline, will retry', error: 'Not saved, retrying', conflict: 'Changed elsewhere' }[state];
  const bad = state === 'offline' || state === 'error' || state === 'conflict';
  return <small className={bad ? 'bad' : ''} aria-live="polite">{[text, room].filter(Boolean).join(' · ')}</small>;
}

function PhoneSeats({ store }: { store: EditorStore }) {
  const { seats } = resourceSummary(store.items, store.lookup), n = store.conflicts.size;
  if (!seats && !n) return null;
  return <div className="phone-seats">{seats > 0 && <b className="bb-seats">Seats: {seats}</b>}{n > 0 && <span className="bb-warn"><Icon name="alert" size={14} /> {n} overlapping</span>}</div>;
}

function ToolBtn({ icon, text, label, onClick, active, disabled, className = '' }: { icon: IconName; text: string; label: string; onClick: () => void; active?: boolean; disabled?: boolean; className?: string }) {
  return (
    <button data-tour={icon} className={`tb-btn tb-tool ${active ? 'active' : ''} ${className}`} onClick={onClick} disabled={disabled} title={label} aria-label={label} aria-pressed={active}>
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

function SaveStatus({ state, blank, onRetry }: { state: EditorStore['saveState']; blank: boolean; onRetry: () => void }) {
  const map = {
    saved: { icon: 'check' as IconName, text: 'Saved', cls: 'ok' },
    saving: { icon: 'save' as IconName, text: 'Saving…', cls: '' },
    dirty: { icon: 'edit' as IconName, text: 'Unsaved changes', cls: '' },
    offline: { icon: 'cloudOff' as IconName, text: 'Offline — will retry', cls: 'warn' },
    error: { icon: 'alert' as IconName, text: 'Unable to save', cls: 'err' },
    conflict: { icon: 'alert' as IconName, text: 'Changed elsewhere', cls: 'err' },
  }[state];
  if (blank && state === 'saved') return <span className="bb-save" title="If you leave without changing anything, nothing is added to My Diagrams">Saves once you change something</span>;
  return (
    <button className={`bb-save ${map.cls}`} onClick={state === 'error' || state === 'offline' ? onRetry : undefined} aria-live="polite">
      <Icon name={map.icon} size={14} /> {map.text}
    </button>
  );
}

const PROMPT = 'Type here';
function TextEditOverlay({ store, engine, id, onDone }: { store: EditorStore; engine: CanvasEngine | null; id: string; onDone: () => void }) {
  const item = store.itemById(id) as TextItem | undefined;
  const fresh = item?.text === NEW_TEXT;
  const [text, setText] = useState(fresh ? '' : item?.text ?? '');
  const ref = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  // the box takes the place of the words on the map, and stays on them while zooming or when a phone's keyboard opens
  useEffect(() => {
    if (!engine || !item) return;
    engine.editing = id;
    engine.schedule();
    let raf = 0;
    const follow = () => {
      const p = engine.toScreen(item.x, item.y), k = Math.max(engine.scale, 12 / item.fontSize); // never too small to read while typing
      if (box.current) box.current.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) rotate(${item.rotation}deg) scale(${(k * item.fontSize) / 20})`;
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => { cancelAnimationFrame(raf); engine.editing = null; engine.schedule(); };
  }, [engine, id]);
  if (!item || !engine) return null;
  // laid out at 20px and scaled, so it looks exactly like the text on the map
  const sz = measureText({ ...item, fontSize: 20, text: text || PROMPT });
  const finish = () => {
    const t = text.trim() ? text : fresh ? NEW_TEXT : 'Text';
    if (t !== item.text) store.updateItems((i) => (i.id === id && i.type === 'text' ? { ...i, text: t } : i), { ids: [id] });
    onDone();
  };
  return (
    <div ref={box} className="text-overlay" style={{ width: sz.w + 4, height: sz.h, color: item.color, background: item.showBackground ? item.background : 'rgba(255,255,255,0.85)', borderRadius: 5 }}>
      <textarea ref={ref} value={text} placeholder={PROMPT} rows={(text || PROMPT).split('\n').length} wrap="off" aria-label="Text" spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onBlur={finish}
        onKeyDown={(e) => { if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); finish(); } e.stopPropagation(); }}
        style={{ fontFamily: FONT }} />
    </div>
  );
}
