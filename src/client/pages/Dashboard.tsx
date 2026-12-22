import { useEffect, useMemo, useRef, useState } from 'react';
import type { DiagramSummary, User } from '../../shared/types';
import { isBlankName, LOCATION_TREE, ROOMS_BY_ID, roomLabel } from '../../shared/locations';
import { api } from '../api';
import { navigate, useScrollBack } from '../router';
import { Icon } from '../ui/Icon';
import { menuUnder, promptDialog, showMenu, toast, type MenuEntry } from '../ui/dialogs';
import { AppHeader } from '../ui/AppHeader';
import { dayOf, relTime, today, WEEKDAYS } from '../ui/dates';
import { useKeys } from '../ui/keys';
import { useSlide } from '../ui/motion';
import { openReport } from '../ui/ReportDialog';
import { openShare } from '../ui/ShareDialog';
import { eachOf, PickBar, PickMark, usePicking } from '../ui/picking';
import { saveAsSetup, SetupCard, useSetups } from '../ui/setups';

type Sort = 'modified' | 'created' | 'name';
const campusShort = (name: string) => name.replace(' Campus', '');

export function Dashboard({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [list, setList] = useState<DiagramSummary[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>(() => (localStorage.getItem('np-sort') as Sort) || 'modified');
  const [campus, setCampus] = useState('');
  const [thumbs, setThumbs] = useState<Record<string, { thumbUrl: string | null }>>({});
  const setups = useSetups();
  const [allSetups, setAllSetups] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  useSlide(cards);

  const load = () => api.diagrams().then((r) => setList(r.diagrams)).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    api.locations().then((r) => setThumbs(r.locations)).catch(() => {});
    window.addEventListener('np:diagrams', load); // something finished saving after its editor was closed
    return () => window.removeEventListener('np:diagrams', load);
  }, []);
  useEffect(() => { localStorage.setItem('np-sort', sort); }, [sort]);
  useKeys({ n: () => navigate('/new'), '/': () => search.current?.focus() });

  const campuses = useMemo(() => {
    const n = new Map<string, number>();
    for (const d of list ?? []) { const c = ROOMS_BY_ID.get(d.locationId)?.campusId; if (c) n.set(c, (n.get(c) ?? 0) + 1); }
    return LOCATION_TREE.filter((c) => n.has(c.id)).map((c) => ({ id: c.id, name: campusShort(c.name), n: n.get(c.id)! }));
  }, [list]);
  // the last diagram of a campus was just deleted
  const inCampus = campuses.some((c) => c.id === campus) ? campus : '';

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (list ?? []).filter((d) => {
      const room = ROOMS_BY_ID.get(d.locationId);
      if (inCampus && room?.campusId !== inCampus) return false;
      return !needle || [d.name, roomLabel(d.locationId), room?.campusName].some((t) => t?.toLowerCase().includes(needle));
    }).sort((a, b) => (sort === 'name' ? a.name.localeCompare(b.name) : sort === 'created' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt));
  }, [list, q, sort, inCampus]);

  useScrollBack(!!list);
  const picking = usePicking(shown.map((d) => d.id));

  // rooms this person uses, latest first
  const myRooms = useMemo(() => [...new Set([...(list ?? [])].sort((a, b) => b.updatedAt - a.updatedAt).map((d) => d.locationId))].filter((id) => ROOMS_BY_ID.has(id)).slice(0, 4), [list]);

  // setups for those rooms come first
  const mineFirst = useMemo(() => [...setups].sort((a, b) => Number(myRooms.includes(b.locationId)) - Number(myRooms.includes(a.locationId))), [setups, myRooms]);

  const rename = async (d: DiagramSummary) => {
    const name = await promptDialog({ title: 'Rename', label: 'Event name', value: isBlankName(d.name, d.locationId) ? '' : d.name, placeholder: "e.g. Women's Ministry Brunch", confirm: 'Rename' });
    if (!name || name === d.name) return;
    try { await api.renameDiagram(d.id, name); load(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const duplicate = async (d: DiagramSummary) => {
    try { await api.duplicateDiagram(d.id); toast('Copy made. It is at the top of My Diagrams.', 'success'); load(); } catch (e: any) { toast(e.message, 'error'); }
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
  const removeMany = async () => {
    const ids = picking.ids;
    picking.stop();
    const gone = await eachOf(ids, api.deleteDiagram);
    setList((l) => l?.filter((x) => !gone.includes(x.id)) ?? null);
    if (gone.length < ids.length) toast(`${ids.length - gone.length} could not be deleted. Please try again.`, 'error', 5000);
    if (gone.length) toast(`${gone.length} ${gone.length === 1 ? 'diagram' : 'diagrams'} moved to Recently Deleted.`, 'info', 7000, { label: 'Undo', onClick: () => eachOf(gone, api.restoreDiagram).then(load) });
  };
  const copyMany = async () => {
    const ids = [...picking.ids].reverse(); // the newest copy goes first, so they end up in the same order
    picking.stop();
    let n = 0;
    for (const id of ids) await api.duplicateDiagram(id).then(() => n++, () => {});
    toast(n < ids.length ? `${ids.length - n} could not be copied. Please try again.` : `${n} ${n === 1 ? 'copy' : 'copies'} made.`, n < ids.length ? 'error' : 'success', 4000);
    load();
  };
  const itemsFor = (d: DiagramSummary): MenuEntry[] => [
    { label: 'Open', icon: 'open', onSelect: () => navigate(`/d/${d.id}`) },
    { label: 'Rename', icon: 'edit', onSelect: () => rename(d) },
    { label: 'Make a copy', icon: 'copy', onSelect: () => duplicate(d) },
    { label: 'Download or print', icon: 'download', onSelect: () => navigate(`/d/${d.id}?export=1`) },
    { label: 'Share a link…', icon: 'share', note: d.shared ? 'on' : undefined, onSelect: () => openShare(d) },
    ...(user.role === 'manager' ? [{ label: 'Save as a ready-made setup…', icon: 'bookmark' as const, onSelect: () => saveAsSetup(d.id, isBlankName(d.name, d.locationId) ? '' : d.name, d.locationId) }] : []),
    { label: 'New diagram in this room', icon: 'plus', onSelect: () => navigate(`/new/${d.locationId}`) },
    { label: 'Select several', icon: 'check', onSelect: () => picking.start(d.id) },
    'divider',
    { label: 'Delete', icon: 'trash', danger: true, onSelect: () => remove(d) },
  ];

  const card = (d: DiagramSummary) => {
    const room = ROOMS_BY_ID.get(d.locationId);
    const day = d.eventDate ? dayOf(d.eventDate) : null;
    return (
      <article key={d.id} data-flip={d.id} className={`card diagram-card ${picking.on && picking.has(d.id) ? 'picked' : ''}`} tabIndex={0}
        onClick={(e) => { if (picking.on) picking.tap(d.id, e.shiftKey); else if (e.shiftKey || e.ctrlKey || e.metaKey) picking.start(d.id); else navigate(`/d/${d.id}`); }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (picking.on && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); picking.tap(d.id); } else if (e.key === 'Enter') navigate(`/d/${d.id}`);
        }}
        onContextMenu={(e) => { e.preventDefault(); if (!picking.on) showMenu(e.clientX, e.clientY, itemsFor(d)); }}>
        <div className="thumb">
          <PickMark picking={picking} id={d.id} name={d.name} />
          {d.thumbVersion > 0 ? <img src={`/api/diagrams/${d.id}/thumb?v=${d.thumbVersion}`} alt="" loading="lazy" />
            : thumbs[d.locationId]?.thumbUrl ? <img src={thumbs[d.locationId].thumbUrl!} alt="" loading="lazy" /> : <Icon name="map" size={32} />}
          {d.oldMap && <span className="map-chip" title="This room's map has changed. Open the diagram to move it to the new one."><Icon name="map" size={14} /> New room map</span>}
          {d.weekday != null && <span className="day weekly" title={`Every ${WEEKDAYS[d.weekday]}`}><small>Every</small><b>{WEEKDAYS[d.weekday].slice(0, 3)}</b></span>}
          {day && d.weekday == null && (
            <span className={`day ${d.eventDate! < today() ? 'past' : ''}`} title={day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}>
              <small>{day.toLocaleDateString(undefined, { month: 'short' })}</small><b>{day.getDate()}</b>
            </span>
          )}
        </div>
        <div className="card-body">
          <div className="card-title-row">
            <h3 className="card-title" title={d.name}>{d.name}</h3>
            <button className="icon-btn" aria-label="Diagram options" onClick={(e) => { e.stopPropagation(); menuUnder(e.currentTarget, itemsFor(d), 'right'); }}><Icon name="moreV" /></button>
          </div>
          <div className="card-meta">{room ? `${campusShort(room.campusName)} · ${roomLabel(d.locationId)}` : 'Unknown room'}</div>
          <div className="card-meta muted small">Edited {relTime(d.updatedAt)}{d.shared && <span className="is-shared" title="There is a link other people can open"> · <Icon name="link" size={13} /> Shared</span>}</div>
        </div>
      </article>
    );
  };

  const total = list?.length ?? 0;
  return (
    <div className="page">
      <AppHeader user={user} onSignOut={onSignOut} />
      <main className="container">
        <div className="page-head">
          <div>
            <h1>Start a new diagram</h1>
            <p className="muted">Pick a room and arrange the furniture.</p>
          </div>
          <div className="page-actions">
            <button className="btn btn-primary btn-lg" onClick={() => navigate('/new')} title="Start a new diagram (N)"><Icon name="plus" /> New Diagram</button>
          </div>
        </div>

        {total > 0 && (
          <section className="quick" aria-label="Start in a room you use">
            <h2><Icon name="building" size={18} /> Start in a room you use</h2>
            <div className="quick-rooms">
              {myRooms.map((id) => {
                const room = ROOMS_BY_ID.get(id)!;
                return (
                  <button key={id} className="quick-room" onClick={() => navigate(`/new/${id}`)} title={`New diagram in ${roomLabel(id)}`}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      showMenu(e.clientX, e.clientY, [
                        { label: 'New diagram here', icon: 'plus', onSelect: () => navigate(`/new/${id}`) },
                        { label: 'Report a wrong measurement…', icon: 'ruler', onSelect: () => openReport({ kind: 'measurement', locationId: id }) },
                      ]);
                    }}>
                    <span className="quick-pic">{thumbs[id]?.thumbUrl ? <img src={thumbs[id].thumbUrl!} alt="" /> : <Icon name="map" size={20} />}</span>
                    <span className="quick-text"><b>{room.name}</b><small>{room.path.map(campusShort).join(' · ')}</small></span>
                  </button>
                );
              })}
              <button className="quick-room all" onClick={() => navigate('/new')}><span className="quick-pic"><Icon name="building" size={20} /></span><span className="quick-text"><b>All rooms</b></span></button>
            </div>
          </section>
        )}
        {setups.length > 0 && (
          <section className="quick ready" aria-label="Ready-made setups">
            <h2><Icon name="bookmark" size={18} /> Ready-made setups</h2>
            <p className="muted small">The furniture is already in place. Pick one and you get your own copy to change.</p>
            <div className="quick-rooms">
              {(allSetups ? mineFirst : mineFirst.slice(0, 5)).map((s) => <SetupCard key={s.id} setup={s} user={user} showRoom />)}
              {!allSetups && setups.length > 5 && <button className="quick-room all" onClick={() => setAllSetups(true)}><span className="quick-pic"><Icon name="bookmark" size={20} /></span><span className="quick-text"><b>All {setups.length} setups</b></span></button>}
            </div>
          </section>
        )}

        <div className="mine-head">
          <h2>My Diagrams</h2>
          <span>
            {shown.length > 1 && !picking.on && <button className="btn btn-ghost btn-sm" onClick={() => picking.start()} title="Select several diagrams"><Icon name="check" size={16} /> Select</button>}
            <button className="btn btn-ghost btn-sm" onClick={() => navigate('/deleted')}><Icon name="trash" size={16} /> <span><span className="hide-sm">Recently </span>Deleted</span></button>
          </span>
        </div>
        {total > 0 && <>
          <div className="filters">
            {campuses.length > 1 && (
              <div className="chips" role="group" aria-label="Campus">
                <button aria-pressed={!inCampus} onClick={() => setCampus('')}>All <i>{total}</i></button>
                {campuses.map((c) => <button key={c.id} aria-pressed={inCampus === c.id} onClick={() => setCampus(inCampus === c.id ? '' : c.id)}>{c.name} <i>{c.n}</i></button>)}
              </div>
            )}
            <div className="search-box">
              <Icon name="search" size={18} />
              <input ref={search} className="input" type="search" placeholder="Search by event or room" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search diagrams"
                onKeyDown={(e) => { if (e.key === 'Escape') { setQ(''); e.currentTarget.blur(); } }} />
            </div>
            <select className="input select" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
              <option value="modified">Last edited first</option>
              <option value="created">Newest first</option>
              <option value="name">A to Z</option>
            </select>
          </div>
        </>}

        {error && <p className="error-text">{error}</p>}
        {!list && !error && <div className="grid">{Array.from({ length: 6 }, (_, i) => <div key={i} className="card skeleton" />)}</div>}
        {list && !total && (
          <div className="empty">
            <div className="empty-art"><Icon name="layers" size={40} /></div>
            <h2>No diagrams yet</h2>
            <p className="muted">Pick a room, arrange the furniture, and download a setup sheet for your event request.</p>
            <button className="btn btn-primary btn-lg" onClick={() => navigate('/new')}><Icon name="plus" /> Create your first diagram</button>
          </div>
        )}
        {total > 0 && !shown.length && (
          <div className="empty">
            <p className="muted">No diagrams match your search.</p>
            <button className="btn" onClick={() => { setQ(''); setCampus(''); }}>Show all diagrams</button>
          </div>
        )}

        <div ref={cards} className={`card-groups ${picking.on ? 'picking' : ''}`}><div className="grid">{shown.map(card)}</div></div>
      </main>
      <PickBar picking={picking} total={shown.length}>
        <button className="btn btn-sm" disabled={!picking.ids.length} onClick={copyMany}><Icon name="copy" size={16} /> Copy</button>
        <button className="btn btn-sm btn-danger" disabled={!picking.ids.length} onClick={removeMany}><Icon name="trash" size={16} /> Delete</button>
      </PickBar>
    </div>
  );
}
