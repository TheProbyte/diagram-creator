import { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '../../shared/types';
import { LOCATION_TREE, ROOMS, findNode, type LocationNode } from '../../shared/locations';
import { api } from '../api';
import { navigate, useScrollBack } from '../router';
import { AppHeader } from '../ui/AppHeader';
import { Icon } from '../ui/Icon';
import { showMenu, toast } from '../ui/dialogs';
import { useKeys } from '../ui/keys';
import { openReport } from '../ui/ReportDialog';

type Avail = Record<string, { available: boolean; thumbUrl: string | null }>;

export function RoomPicker({ user, onSignOut, at }: { user: User; onSignOut: () => void; at: string | null }) {
  const [avail, setAvail] = useState<Avail | null>(null);
  const typed = () => new URLSearchParams(location.search).get('q') ?? '';
  const [q, setQ] = useState(typed);
  const find = (text: string) => {
    setQ(text);
    const params = new URLSearchParams({ ...(at ? { at } : {}), ...(text.trim() ? { q: text } : {}) }).toString();
    history.replaceState(history.state, '', `/new${params ? `?${params}` : ''}`); // so Back from a room finds the same results
  };
  useEffect(() => { setQ(typed()); }, [at]);
  useScrollBack(!!avail);
  useEffect(() => { api.locations().then((r) => setAvail(r.locations)).catch((e) => toast(e.message, 'error')); }, []);

  const node = at ? findNode(at) : null;
  const children: LocationNode[] = node?.children ?? LOCATION_TREE;
  const crumbs = useMemo(() => {
    if (!at) return [];
    const path: LocationNode[] = [];
    const walk = (nodes: LocationNode[], trail: LocationNode[]): boolean => {
      for (const n of nodes) {
        if (n.id === at) { path.push(...trail, n); return true; }
        if (n.children && walk(n.children, [...trail, n])) return true;
      }
      return false;
    };
    walk(LOCATION_TREE, []);
    return path;
  }, [at]);

  const results = q.trim() ? ROOMS.filter((r) => [...r.path, r.name].join(' ').toLowerCase().includes(q.trim().toLowerCase())) : null;
  const isManager = user.role === 'manager';

  // Just opens the room. It becomes one of My Diagrams once something is changed.
  const choose = (roomId: string) => navigate(`/new/${roomId}`);
  const search = useRef<HTMLInputElement>(null);
  useKeys({ '/': () => search.current?.focus() });

  const countRooms = (n: LocationNode): { total: number; ready: number } => {
    if (!n.children) return { total: 1, ready: avail?.[n.id]?.available ? 1 : 0 };
    return n.children.map(countRooms).reduce((a, b) => ({ total: a.total + b.total, ready: a.ready + b.ready }), { total: 0, ready: 0 });
  };

  const roomCard = (id: string, name: string, sub?: string) => {
    const a = avail?.[id];
    const ready = !!a?.available;
    const disabled = !avail || (!ready && !isManager);
    return (
      <button key={id} className={`card room-card ${ready ? '' : 'unavailable'}`} disabled={disabled} onClick={() => choose(id)}
        onContextMenu={(e) => {
          e.preventDefault();
          showMenu(e.clientX, e.clientY, [
            { label: 'New diagram here', icon: 'plus', onSelect: () => choose(id) },
            { label: 'Report a wrong measurement…', icon: 'ruler', onSelect: () => openReport({ kind: 'measurement', locationId: id }) },
          ]);
        }}>
        <div className="thumb">
          {a?.thumbUrl ? <img src={a.thumbUrl} alt="" loading="lazy" /> : <Icon name="map" size={30} />}
          {!ready && avail && <span className="thumb-badge">Map coming soon</span>}
        </div>
        <div className="card-body">
          <h3 className="card-title">{name}</h3>
          {sub && <div className="card-meta muted">{sub}</div>}
          {!ready && isManager && avail && <div className="card-meta muted">Manager: open to upload a map</div>}
        </div>
      </button>
    );
  };

  return (
    <div className="page">
      <AppHeader user={user} onSignOut={onSignOut} />
      <main className="container">
        <nav className={`crumbs ${at ? 'deep' : ''}`} aria-label="Breadcrumb">
          <button className="link" onClick={() => navigate('/')}>My Diagrams</button>
          <Icon name="chevronRight" size={16} />
          <button className="link" onClick={() => navigate('/new')} disabled={!at}>Choose a room</button>
          {crumbs.map((c) => (
            <span key={c.id} className="crumb">
              <Icon name="chevronRight" size={16} />
              <button className="link" onClick={() => navigate(`/new?at=${c.id}`)} disabled={c.id === at}>{c.name}</button>
            </span>
          ))}
        </nav>
        <div className="page-head">
          <div>
            <h1>{node ? node.name : 'Where is your event?'}</h1>
            <p className="muted">{node ? 'Choose a room.' : 'Choose a campus, or search for a room.'}</p>
          </div>
          <div className="search-box wide">
            <Icon name="search" size={18} />
            <input ref={search} className="input" type="search" placeholder="Search rooms, like G3 or Lobby" value={q} onChange={(e) => find(e.target.value)} aria-label="Search rooms" />
          </div>
        </div>

        {results ? (
          <>
            {!results.length && <p className="muted">No rooms match “{q}”.</p>}
            <div className="grid">{results.map((r) => roomCard(r.id, r.name, r.path.join(' · ')))}</div>
          </>
        ) : (
          <div className="grid" key={at ?? 'top'}>
            {at && (
              <button className="card back-card" onClick={() => navigate(crumbs.length > 1 ? `/new?at=${crumbs[crumbs.length - 2].id}` : '/new')}>
                <Icon name="back" size={28} />
                <span>Back</span>
              </button>
            )}
            {children.map((n) => {
              if (!n.children) return roomCard(n.id, n.name);
              const c = countRooms(n);
              const thumb = firstThumb(n, avail);
              return (
                <button key={n.id} className="card room-card folder" onClick={() => navigate(`/new?at=${n.id}`)}>
                  <div className="thumb">{thumb ? <img src={thumb} alt="" loading="lazy" /> : <Icon name="building" size={32} />}</div>
                  <div className="card-body">
                    <h3 className="card-title">{n.name}</h3>
                    <div className="card-meta muted">{c.total} room{c.total === 1 ? '' : 's'}{avail && c.ready < c.total ? ` · ${c.ready} ready` : ''}</div>
                  </div>
                  <Icon name="chevronRight" size={20} />
                </button>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}

function firstThumb(n: LocationNode, avail: Avail | null): string | null {
  if (!avail) return null;
  if (!n.children) return avail[n.id]?.thumbUrl ?? null;
  for (const c of n.children) {
    const t = firstThumb(c, avail);
    if (t) return t;
  }
  return null;
}
