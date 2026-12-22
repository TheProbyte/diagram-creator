// "This room has a new map": shown before an older diagram opens. It compares the two maps and moves
// everything over, so nobody keeps working on (or printing) an old one.
import { useEffect, useRef, useState } from 'react';
import type { Diagram, DiagramDoc, RoomData, User } from '../../shared/types';
import { isBuiltIn } from '../../shared/builtins';
import { roomLabel } from '../../shared/locations';
import { moveDoc } from '../../shared/mapVersion';
import { api, ApiError } from '../api';
import { navigate } from '../router';
import { Modal, toast } from '../ui/dialogs';
import { Icon } from '../ui/Icon';
import { compareMaps, type MapChange } from './mapChange';
import { drawScene, loadImage, renderThumb, type SceneInput } from './sheet';
import { EditorStore } from './store';

interface Ready {
  before: SceneInput | null;
  now: SceneInput;
  change: MapChange | null;
  doc: DiagramDoc;
  /** Things standing where the map changed, or no longer allowed where they are. */
  check: string[];
}

export function NewMap({ diagram, room, image, user, setup, onDone }: {
  diagram: Diagram; room: RoomData; image: HTMLImageElement | null; user: User;
  /** It is a ready-made setup that is out of date, not somebody's own diagram. */
  setup?: string;
  onDone: (d: Diagram, check: string[]) => void;
}) {
  const [ready, setReady] = useState<Ready | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const ref = diagram.doc.map!;
      const old = ref.url && /^\/(maps|api\/files)\//.test(ref.url) ? await loadImage(ref.url).catch(() => null) : null;
      const change = old && image ? await compareMaps(ref, old, room.map, image).catch((e) => { console.error(e); return null; }) : null;
      const store = new EditorStore({ ...diagram, room, doc: moveDoc(diagram.doc, room.map, change?.move ?? { k: ref.w ? room.map.imgW / ref.w : 1, dx: 0, dy: 0 }) });
      const check = store.items.filter((i) => i.type === 'resource' && !isBuiltIn(i) && (store.conflicts.has(i.id) || (change?.sure && change.touches(store.aabb(i))))).map((i) => i.id);
      if (!alive) return;
      setReady({
        change, check, doc: store.buildDoc(),
        before: old && { items: diagram.doc.items, lookup: store.lookup, ppf: ref.ppf, image: old, map: { ...room.map, imgW: ref.w, imgH: ref.h, crop: ref.crop } },
        now: { items: store.items, lookup: store.lookup, ppf: store.ppf, image, map: store.map },
      });
    })();
    return () => { alive = false; };
  }, [diagram, room, image]);

  const leave = () => navigate('/');
  const update = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const { doc, check } = ready;
    let next: Diagram = { ...diagram, doc };
    try {
      const picture = await renderThumb(ready.now).catch(() => null);
      if (diagram.id) {
        const saved = await api.saveDiagram(diagram.id, { name: diagram.name, event: diagram.event, doc, version: diagram.version });
        next = { ...next, version: saved.version };
        if (picture) await api.saveThumb(diagram.id, picture).catch(() => {});
      } else if (setup && user.role === 'manager') {
        await api.moveSetup(setup, doc);
        if (picture) await api.saveSetupThumb(setup, picture).catch(() => {});
      }
    } catch (e) {
      setBusy(false);
      toast(e instanceof ApiError && e.status === 409 ? 'This diagram was just changed somewhere else. Please open it again.' : e instanceof Error ? e.message : 'Please try again.', 'error', 6000);
      return;
    }
    onDone(next, check);
    toast(check.length ? `Moved to the new map. ${check.length === 1 ? 'The selected item is' : `The ${check.length} selected items are`} where the map changed, so take a look.` : 'Moved to the new map.', 'success', check.length ? 9000 : 4000);
  };

  const spots = ready?.change?.spots.length ?? 0, n = ready?.check.length ?? 0;
  const was = diagram.doc.map!;
  const rescaled = Math.abs((was.ppf * (ready?.change?.move.k ?? room.map.imgW / was.w)) / room.map.pxPerFoot - 1) > 0.01;
  return (
    <div>
      <Modal className="new-map" width={980} title={`${roomLabel(room.locationId)} has a new map`} onClose={leave}
        footer={<>
          <button className="btn" onClick={leave}>Not now</button>
          <button className="btn btn-primary" disabled={!ready || busy} onClick={update}><Icon name="check" size={18} /> {busy ? 'Moving…' : setup && !diagram.id ? 'Use the new map' : 'Move to the new map'}</button>
        </>}>
        <p>{setup && !diagram.id ? 'This ready-made setup' : <>“{diagram.name}”</>} was arranged on an older map of this room. Move it over so the setup matches the room as it is now. Your furniture and event details all come along.</p>
        {!ready ? <div className="page-center" style={{ minHeight: 260 }}><div className="spinner" /><p className="muted">Comparing the maps…</p></div> : <>
          <div className="new-map-pics" style={ready.before ? undefined : { gridTemplateColumns: 'minmax(0, 480px)' }}>
            {ready.before && <Picture label="Before" scene={ready.before} />}
            <Picture label="New map" now scene={ready.now} marks={ready.change?.sure ? ready.change.spots : []} />
          </div>
          <ul className="new-map-list">
            {ready.change?.sure && spots > 0 && <li><i /> {spots === 1 ? 'The part that changed is' : 'The parts that changed are'} marked in orange.</li>}
            {ready.change && !ready.change.sure && <li><Icon name="alert" size={18} /> The two maps look very different, so please check where everything ended up.</li>}
            {rescaled && <li><Icon name="ruler" size={18} /> The room's measurements were corrected, so check the space between things.</li>}
            {ready.change?.sure && (n > 0
              ? <li><Icon name="alert" size={18} /> {n === 1 ? '1 piece of furniture is' : `${n} pieces of furniture are`} where something changed. We'll select {n === 1 ? 'it' : 'them'} for you to check.</li>
              : <li><Icon name="check" size={18} /> None of your furniture is in the way.</li>)}
          </ul>
        </>}
      </Modal>
    </div>
  );
}

function Picture({ label, scene, marks, now }: { label: string; scene: SceneInput; marks?: MapChange['spots']; now?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const c = scene.map.crop;
  const k = 1100 / Math.max(c.w, c.h), w = Math.round(c.w * k), h = Math.round(c.h * k);
  useEffect(() => {
    const ctx = ref.current!.getContext('2d')!;
    drawScene(ctx, scene, 0, 0, w, h);
    ctx.strokeStyle = '#e0661b';
    ctx.lineWidth = 6;
    for (const m of marks ?? []) { ctx.beginPath(); ctx.roundRect((m.minX - c.x) * k, (m.minY - c.y) * k, (m.maxX - m.minX) * k, (m.maxY - m.minY) * k, 12); ctx.stroke(); }
  }, [scene, marks, c, k, w, h]);
  return <figure className={now ? 'now' : ''}><figcaption>{label}</figcaption><canvas ref={ref} width={w} height={h} /></figure>;
}
