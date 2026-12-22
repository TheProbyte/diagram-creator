// What people see when they open a share link: the diagram, the details, and (if allowed) a button to make their own copy.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SharedDiagram, User } from '../../shared/types';
import { ROOMS_BY_ID, roomLabel } from '../../shared/locations';
import { api } from '../api';
import { navigate } from '../router';
import { Icon } from '../ui/Icon';
import { Logo } from '../ui/Logo';
import { menuUnder, toast } from '../ui/dialogs';
import { relTime } from '../ui/dates';
import { useTheme } from '../theme';
import { CanvasEngine } from '../editor/engine';
import { FONT } from '../editor/render';
import { eventWhen, formatTime, loadImage, renderSheet, resourceSummary, setupWhen, sheetFileName } from '../editor/sheet';
import { EditorStore } from '../editor/store';
import { LoginPage } from './Login';

export function SharedPage({ token, user, onSignedIn }: { token: string; user: User | null; onSignedIn: (u: User) => void }) {
  const [d, setD] = useState<SharedDiagram | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState('');
  const [signIn, setSignIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [theme, toggleTheme] = useTheme();

  const load = useCallback(async () => {
    try {
      const next = await api.shared(token);
      const img = next.room.map.imageUrl ? await loadImage(next.room.map.imageUrl).catch(() => null) : null;
      await document.fonts?.load(`700 16px ${FONT}`).catch(() => {});
      setImage(img);
      setD((was) => (was && was.version === next.version && was.copies === next.copies && was.myCopy === next.myCopy && was.ownId === next.ownId ? was : next));
      setError('');
    } catch (e: any) { if (e.status !== 0) { setD(null); setError(e.message); } else setError((x) => x || e.message); }
  }, [token]);
  useEffect(() => { void load(); }, [load, user?.id]);
  // came back to this page later: show the newest version
  useEffect(() => {
    const on = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, [load]);
  useEffect(() => { if (d) document.title = `${d.name} · Room Setups`; return () => { document.title = 'Northpointe Room Setups'; }; }, [d?.name]);

  const copy = async () => {
    setBusy(true);
    try {
      const { id } = await api.copyShared(token);
      navigate(`/d/${id}`);
      toast('This is your own copy. Change anything you like.', 'success', 5000);
    } catch (e: any) { toast(e.message, 'error', 5000); }
    setBusy(false);
  };

  if (signIn && !user) return <LoginPage why="Sign in to make your own copy of this diagram." onBack={() => setSignIn(false)} onSignedIn={async (u) => {
    onSignedIn(u);
    setSignIn(false);
    // they may have made one before, or it may even be their own diagram
    const now = await api.shared(token).catch(() => null);
    if (now && (now.ownId || now.myCopy)) setD(now); else void copy();
  }} />;
  if (!d) return (
    <div className="page-center">
      {error ? <><Icon name="link" size={36} /><p>{error}</p><button className="btn btn-primary" onClick={() => navigate('/')}>Go to Room Setups</button></> : <><div className="spinner" /><p className="muted">Opening diagram…</p></>}
    </div>
  );

  const room = ROOMS_BY_ID.get(d.room.locationId);
  const mainButton = d.ownId ? <button className="btn btn-primary" onClick={() => navigate(`/d/${d.ownId}`)}><Icon name="edit" size={18} /> Open to edit</button>
    : d.myCopy ? <button className="btn btn-primary" onClick={() => navigate(`/d/${d.myCopy}`)}><Icon name="edit" size={18} /> Open my copy</button>
    : d.copies ? <button className="btn btn-primary" disabled={busy} onClick={() => (user ? copy() : setSignIn(true))}><Icon name="copy" size={18} /> Edit my own copy</button> : null;

  return (
    <div className="shared">
      <header className="toolbar shared-bar">
        <button className="brand" onClick={() => navigate('/')} aria-label="Room Setups home"><Logo size={30} /></button>
        <div className="shared-title"><b title={d.name}>{d.name}</b><small>Shared by {d.from} · Changed {relTime(d.updatedAt)}</small></div>
        <button className="icon-btn" onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
      </header>
      <div className="shared-body">
        <SharedRoom d={d} image={image} />
        <aside className="shared-info">
          {d.oldMap && <p className="map-note"><Icon name="map" size={18} /> <span>This room's map changed after this was arranged. {d.ownId ? 'Open it to move it to the new map.' : `Ask ${d.from} to open it and check it.`}</span></p>}
          <Details d={d} where={room ? `${room.campusName.replace(' Campus', '')} · ${roomLabel(d.room.locationId)}` : ''} />
        </aside>
      </div>
      <footer className="shared-foot">
        {!d.copies && !d.ownId && !d.myCopy && <span className="muted small">You can look at this one, but not change it.</span>}
        {d.myCopy && d.copies && !d.ownId && <button className="btn btn-ghost" disabled={busy} onClick={(e) => menuUnder(e.currentTarget, [{ label: 'Make another copy', icon: 'copy', onSelect: copy }])} aria-label="More"><Icon name="more" /></button>}
        <button className="btn" onClick={() => downloadSheet(d, image)}><Icon name="download" size={18} /> Download</button>
        {mainButton}
      </footer>
    </div>
  );
}

const makeStore = (d: SharedDiagram) => new EditorStore({ id: '', name: d.name, event: d.event, doc: { ...d.doc, tapes: [] }, version: d.version, room: d.room });

/** The room itself: drag to move around, pinch or scroll to zoom. Nothing can be selected or changed. */
function SharedRoom({ d, image }: { d: SharedDiagram; image: HTMLImageElement | null }) {
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<CanvasEngine | null>(null);
  useEffect(() => {
    const store = makeStore(d);
    store.tool = 'pan';
    store.checkSpace = false;
    store.conflicts.clear();
    const e = new CanvasEngine(host.current!, store, image, { onContextMenu: () => {}, onEditText: () => {}, onMeasured: () => {} });
    engine.current = e;
    return () => e.destroy();
  }, [d, image]);
  return (
    <main className="workspace">
      <div className="canvas-host" ref={host} />
      <div className="shared-zoom">
        <button aria-label="Zoom in" onClick={() => engine.current?.smoothZoom(1.5)}><Icon name="zoomIn" size={22} /></button>
        <button aria-label="Zoom out" onClick={() => engine.current?.smoothZoom(1 / 1.5)}><Icon name="zoomOut" size={22} /></button>
        <button aria-label="Show the whole room" onClick={() => engine.current?.smoothFit()}><Icon name="fit" size={22} /></button>
      </div>
    </main>
  );
}

function Details({ d, where }: { d: SharedDiagram; where: string }) {
  const sum = useMemo(() => { const s = makeStore(d); return resourceSummary(s.items, s.lookup); }, [d]);
  const e = d.event;
  const facts = ([
    ['Ministry', e.ministry], ['Room', where], ['When', eventWhen(e)],
    ['Starts', e.startTime && formatTime(e.startTime)], ['Set up by', e.setupBy && setupWhen(e)],
  ] as [string, string][]).filter(([, v]) => v);
  return <>
    <dl>{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    <h3>Furniture{sum.seats > 0 && <span> · {sum.seats} seat{sum.seats === 1 ? '' : 's'}</span>}</h3>
    {sum.lines.length ? <ul>{sum.lines.map((l) => <li key={l}>{l}</li>)}</ul> : <p className="muted">{sum.notes.length ? 'No extra furniture' : 'No furniture'}</p>}
    {sum.notes.filter((n) => /always/.test(n)).map((n) => <p key={n} className="muted small">{n}</p>)}
    {e.notes.trim() && <><h3>Notes</h3><p className="shared-notes">{e.notes.trim()}</p></>}
  </>;
}

function downloadSheet(d: SharedDiagram, image: HTMLImageElement | null) {
  try {
    const s = makeStore(d);
    const canvas = renderSheet({ items: s.items, lookup: s.lookup, ppf: s.ppf, map: s.map, image, locationId: d.room.locationId, event: s.event, diagramName: d.name });
    canvas.toBlob((b) => {
      if (!b) { toast("Couldn't create the picture. Please try again.", 'error'); return; }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = sheetFileName(s.event, d.name);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    }, 'image/png');
  } catch { toast("Couldn't create the picture. Please try again.", 'error'); }
}
