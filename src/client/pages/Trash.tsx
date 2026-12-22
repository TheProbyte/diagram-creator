import { useEffect, useRef, useState } from 'react';
import type { DeletedDiagram, User } from '../../shared/types';
import { ROOMS_BY_ID, roomLabel } from '../../shared/locations';
import { api } from '../api';
import { navigate } from '../router';
import { Icon } from '../ui/Icon';
import { useSlide } from '../ui/motion';
import { confirmDialog, showMenu, toast } from '../ui/dialogs';
import { eachOf, PickBar, PickMark, usePicking } from '../ui/picking';
import { AppHeader } from '../ui/AppHeader';

export function TrashPage({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [list, setList] = useState<DeletedDiagram[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { api.trash().then((r) => setList(r.diagrams)).catch((e) => setError(e.message)); }, []);
  const grid = useRef<HTMLDivElement>(null);
  useSlide(grid);
  const drop = (id: string) => setList((l) => l?.filter((d) => d.id !== id) ?? null);

  const restore = async (d: DeletedDiagram) => {
    try { await api.restoreDiagram(d.id); drop(d.id); toast(`“${d.name}” is back in My Diagrams.`, 'success'); } catch (e: any) { toast(e.message, 'error'); }
  };
  const forever = async (d: DeletedDiagram) => {
    const ok = await confirmDialog({ title: 'Delete forever?', message: <>“{d.name}” will be gone for good. This can't be undone.</>, confirm: 'Delete forever', danger: true });
    if (!ok) return;
    try { await api.deleteForever(d.id); drop(d.id); toast('Deleted forever.'); } catch (e: any) { toast(e.message, 'error'); }
  };

  const picking = usePicking((list ?? []).map((d) => d.id));
  const many = async (run: (id: string) => Promise<unknown>, said: (n: string) => string) => {
    const ids = picking.ids;
    picking.stop();
    const done = await eachOf(ids, run);
    setList((l) => l?.filter((d) => !done.includes(d.id)) ?? null);
    if (done.length < ids.length) toast(`${ids.length - done.length} didn't work. Please try again.`, 'error', 5000);
    if (done.length) toast(said(`${done.length} ${done.length === 1 ? 'diagram' : 'diagrams'}`), 'success');
  };
  const foreverMany = async () => {
    const n = picking.ids.length;
    if (await confirmDialog({ title: `Delete ${n === 1 ? 'this one' : `these ${n}`} forever?`, message: "They will be gone for good. This can't be undone.", confirm: 'Delete forever', danger: true }))
      many(api.deleteForever, (t) => `${t} deleted forever.`);
  };

  return (
    <div className="page">
      <AppHeader user={user} onSignOut={onSignOut} />
      <main className="container">
        <button className="btn btn-ghost btn-sm back-link" onClick={() => navigate('/')}><Icon name="back" size={18} /> My Diagrams</button>
        <div className="page-head">
          <div>
            <h1>Recently Deleted</h1>
            <p className="muted">Deleted diagrams stay here for 30 days, then they're gone for good.</p>
          </div>
          {(list?.length ?? 0) > 1 && !picking.on && <button className="btn" onClick={() => picking.start()}><Icon name="check" size={16} /> Select</button>}
        </div>
        {error && <p className="error-text">{error}</p>}
        {!list && !error && <div className="grid">{Array.from({ length: 3 }, (_, i) => <div key={i} className="card skeleton" />)}</div>}
        {list?.length === 0 && (
          <div className="empty">
            <div className="empty-art"><Icon name="trash" size={36} /></div>
            <h2>Nothing here</h2>
            <p className="muted">When you delete a diagram, you can get it back from this page.</p>
          </div>
        )}
        <div className={`grid ${picking.on ? 'picking' : ''}`} ref={grid}>
          {list?.map((d) => {
            const room = ROOMS_BY_ID.get(d.locationId);
            const left = Math.max(1, Math.ceil((d.expiresAt - Date.now()) / 86_400_000));
            return (
              <article key={d.id} data-flip={d.id} className={`card static ${picking.on && picking.has(d.id) ? 'picked' : ''}`}
                onClick={(e) => { if (picking.on) picking.tap(d.id, e.shiftKey); }} onContextMenu={(e) => {
                e.preventDefault();
                if (picking.on) return;
                showMenu(e.clientX, e.clientY, [
                  { label: 'Restore', icon: 'undo', onSelect: () => restore(d) },
                  'divider',
                  { label: 'Delete forever', icon: 'trash', danger: true, onSelect: () => forever(d) },
                ]);
              }}>
                <div className="thumb"><PickMark picking={picking} id={d.id} name={d.name} />{d.thumbVersion > 0 ? <img src={`/api/diagrams/${d.id}/thumb?v=${d.thumbVersion}`} alt="" loading="lazy" /> : <Icon name="map" size={32} />}</div>
                <div className="card-body">
                  <h3 className="card-title">{d.name}</h3>
                  <div className="card-meta">{room ? `${room.campusName.replace(' Campus', '')} · ${roomLabel(d.locationId)}` : 'Unknown room'}</div>
                  <div className="card-meta muted">{left} day{left === 1 ? '' : 's'} left</div>
                  {!picking.on && <div className="chip-row">
                    <button className="btn btn-sm btn-primary" onClick={() => restore(d)}><Icon name="undo" size={15} /> Restore</button>
                    <button className="btn btn-sm btn-danger-ghost btn-ghost" onClick={() => forever(d)}>Delete forever</button>
                  </div>}
                </div>
              </article>
            );
          })}
        </div>
      </main>
      <PickBar picking={picking} total={list?.length ?? 0}>
        <button className="btn btn-sm btn-primary" disabled={!picking.ids.length} onClick={() => many(api.restoreDiagram, (t) => `${t} back in My Diagrams.`)}><Icon name="undo" size={16} /> Restore</button>
        <button className="btn btn-sm btn-danger" disabled={!picking.ids.length} onClick={foreverMany}><Icon name="trash" size={16} /> Delete forever</button>
      </PickBar>
    </div>
  );
}
