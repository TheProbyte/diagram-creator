import { useEffect, useRef, useState } from 'react';
import type { DeletedDiagram, User } from '../../shared/types';
import { ROOMS_BY_ID, roomLabel } from '../../shared/locations';
import { api } from '../api';
import { navigate } from '../router';
import { Icon } from '../ui/Icon';
import { useSlide } from '../ui/motion';
import { confirmDialog, showMenu, toast } from '../ui/dialogs';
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
        <div className="grid" ref={grid}>
          {list?.map((d) => {
            const room = ROOMS_BY_ID.get(d.locationId);
            const left = Math.max(1, Math.ceil((d.expiresAt - Date.now()) / 86_400_000));
            return (
              <article key={d.id} data-flip={d.id} className="card static" onContextMenu={(e) => {
                e.preventDefault();
                showMenu(e.clientX, e.clientY, [
                  { label: 'Restore', icon: 'undo', onSelect: () => restore(d) },
                  'divider',
                  { label: 'Delete forever', icon: 'trash', danger: true, onSelect: () => forever(d) },
                ]);
              }}>
                <div className="thumb">{d.thumbVersion > 0 ? <img src={`/api/diagrams/${d.id}/thumb?v=${d.thumbVersion}`} alt="" loading="lazy" /> : <Icon name="map" size={32} />}</div>
                <div className="card-body">
                  <h3 className="card-title">{d.name}</h3>
                  <div className="card-meta">{room ? `${room.campusName.replace(' Campus', '')} · ${roomLabel(d.locationId)}` : 'Unknown room'}</div>
                  <div className="card-meta muted">{left} day{left === 1 ? '' : 's'} left</div>
                  <div className="chip-row">
                    <button className="btn btn-sm btn-primary" onClick={() => restore(d)}><Icon name="undo" size={15} /> Restore</button>
                    <button className="btn btn-sm btn-danger-ghost btn-ghost" onClick={() => forever(d)}>Delete forever</button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </main>
    </div>
  );
}
