import { useEffect, useMemo, useState } from 'react';
import type { DiagramSummary, User } from '../../shared/types';
import { LOCATION_TREE, ROOMS_BY_ID, roomLabel } from '../../shared/locations';
import { api } from '../api';
import { navigate } from '../router';
import { Icon } from '../ui/Icon';
import { Menu, promptDialog, toast } from '../ui/dialogs';
import { AppHeader } from '../ui/AppHeader';

type Sort = 'modified' | 'created' | 'name';

export function Dashboard({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [list, setList] = useState<DiagramSummary[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('np-sort') as Sort) || 'modified');
  const [campus, setCampus] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; d: DiagramSummary } | null>(null);

  const load = () => api.diagrams().then((r) => setList(r.diagrams)).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);
  useEffect(() => { localStorage.setItem('np-sort', sort); }, [sort]);

  const shown = useMemo(() => {
    if (!list) return [];
    const needle = q.trim().toLowerCase();
    let out = list.filter((d) => {
      const room = ROOMS_BY_ID.get(d.locationId);
      if (campus && room?.campusId !== campus) return false;
      if (!needle) return true;
      return d.name.toLowerCase().includes(needle) || roomLabel(d.locationId).toLowerCase().includes(needle) || (room?.campusName.toLowerCase().includes(needle) ?? false);
    });
    out = [...out].sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name) : sort === 'created' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt);
    return out;
  }, [list, q, sort, campus]);

  const rename = async (d: DiagramSummary) => {
    const name = await promptDialog({ title: 'Rename diagram', label: 'Diagram name', value: d.name, confirm: 'Rename' });
    if (!name || name === d.name) return;
    try { await api.renameDiagram(d.id, name); load(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const duplicate = async (d: DiagramSummary) => {
    try { await api.duplicateDiagram(d.id); toast('Diagram duplicated.', 'success'); load(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const remove = async (d: DiagramSummary) => {
    try {
      await api.deleteDiagram(d.id);
      setList((l) => l?.filter((x) => x.id !== d.id) ?? null);
      toast(`“${d.name}” moved to Recently Deleted.`, 'info', 7000, {
        label: 'Undo', onClick: () => api.restoreDiagram(d.id).then(load).catch((e) => toast(e.message, 'error')),
      });
    } catch (e: any) { toast(e.message, 'error'); }
  };

  return (
    <div className="page">
      <AppHeader user={user} onSignOut={onSignOut} />
      <main className="container">
        <div className="page-head">
          <div>
            <h1>My Diagrams</h1>
            <p className="muted">Open a saved setup, or start a new one.</p>
          </div>
          <div className="page-actions">
            <button className="btn btn-ghost" onClick={() => navigate('/deleted')}><Icon name="trash" size={18} /> Recently Deleted</button>
            <button className="btn btn-primary btn-lg" onClick={() => navigate('/new')}><Icon name="plus" /> Create New Diagram</button>
          </div>
        </div>

        {list && list.length > 0 && (
          <div className="filters">
            <div className="search-box">
              <Icon name="search" size={18} />
              <input className="input" placeholder="Search by name or room" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search diagrams" />
            </div>
            <select className="input select" value={campus} onChange={(e) => setCampus(e.target.value)} aria-label="Filter by campus">
              <option value="">All campuses</option>
              {LOCATION_TREE.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select className="input select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
              <option value="modified">Recently modified</option>
              <option value="created">Date created</option>
              <option value="name">Alphabetical</option>
            </select>
          </div>
        )}

        {error && <p className="error-text">{error}</p>}
        {!list && !error && <div className="grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="card skeleton" />)}</div>}
        {list && list.length === 0 && (
          <div className="empty">
            <div className="empty-art"><Icon name="layers" size={40} /></div>
            <h2>No diagrams yet</h2>
            <p className="muted">Pick a room, arrange the furniture, and download a setup sheet for your event request.</p>
            <button className="btn btn-primary btn-lg" onClick={() => navigate('/new')}><Icon name="plus" /> Create your first diagram</button>
          </div>
        )}
        {list && list.length > 0 && shown.length === 0 && <p className="muted">No diagrams match your search.</p>}

        <div className="grid">
          {shown.map((d) => {
            const room = ROOMS_BY_ID.get(d.locationId);
            return (
              <article key={d.id} className="card diagram-card" onClick={() => navigate(`/d/${d.id}`)} tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/d/${d.id}`); }}
                onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, d }); }}>
                <div className="thumb">
                  {d.thumbVersion > 0 ? <img src={`/api/diagrams/${d.id}/thumb?v=${d.thumbVersion}`} alt="" loading="lazy" /> : <Icon name="map" size={32} />}
                </div>
                <div className="card-body">
                  <div className="card-title-row">
                    <h3 className="card-title">{d.name}</h3>
                    <button className="icon-btn" aria-label="Diagram options"
                      onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right, y: r.bottom + 4, d }); }}>
                      <Icon name="moreV" />
                    </button>
                  </div>
                  <div className="card-meta">{room ? `${room.campusName.replace(' Campus', '')} · ${roomLabel(d.locationId)}` : 'Unknown room'}</div>
                  <div className="card-meta muted">
                    {d.eventDate && <span className="pill"><Icon name="calendar" size={13} /> {shortDate(d.eventDate)}</span>}
                    <span>Edited {relTime(d.updatedAt)}</span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </main>
      {menu && (
        <Menu x={menu.x} y={menu.y} align="right" onClose={() => setMenu(null)} items={[
          { label: 'Open', icon: 'open', onSelect: () => navigate(`/d/${menu.d.id}`) },
          { label: 'Rename', icon: 'edit', onSelect: () => rename(menu.d) },
          { label: 'Duplicate', icon: 'copy', onSelect: () => duplicate(menu.d) },
          { label: 'Download PNG', icon: 'download', onSelect: () => navigate(`/d/${menu.d.id}?export=1`) },
          { label: 'Print', icon: 'print', onSelect: () => navigate(`/d/${menu.d.id}?export=1`) },
          'divider',
          { label: 'Delete', icon: 'trash', danger: true, onSelect: () => remove(menu.d) },
        ]} />
      )}
    </div>
  );
}

function shortDate(d: string) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function relTime(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} day${s < 86400 * 2 ? '' : 's'} ago`;
  return new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
