// Managers only: bugs, ideas and wrong measurements people have sent in.
import { useEffect, useRef, useState } from 'react';
import type { Report, User } from '../../shared/types';
import { ROOMS_BY_ID, roomLabel } from '../../shared/locations';
import { api } from '../api';
import { navigate } from '../router';
import { Icon } from '../ui/Icon';
import { confirmDialog, showMenu, toast, type MenuEntry } from '../ui/dialogs';
import { relTime } from '../ui/dates';
import { useSlide } from '../ui/motion';
import { REPORT_KINDS } from '../ui/ReportDialog';
import { ManagerPage } from './ManagerPage';

export function ReportsPage({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [list, setList] = useState<Report[] | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const box = useRef<HTMLUListElement>(null);
  useSlide(box);
  const load = () => api.reports().then((r) => setList(r.reports)).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    window.addEventListener('np:reports', load);
    return () => window.removeEventListener('np:reports', load);
  }, []);

  const changed = () => window.dispatchEvent(new Event('np:reports')); // also updates the count in the header
  const finish = async (r: Report, on: boolean) => {
    setList((l) => l?.map((x) => (x.id === r.id ? { ...x, doneAt: on ? Date.now() : null } : x)) ?? null);
    try {
      await api.setReportDone(r.id, on);
      toast(on ? 'Marked as done.' : 'Moved back to new.', 'info', 5000, on ? { label: 'Undo', onClick: () => finish(r, false) } : undefined);
    } catch (e: any) { toast(e.message, 'error'); }
    changed();
  };
  const remove = async (r: Report) => {
    if (!(await confirmDialog({ title: 'Delete this report?', message: "It will be gone for good. To keep a record of it, mark it as done instead.", confirm: 'Delete', danger: true }))) return;
    try { await api.deleteReport(r.id); setList((l) => l?.filter((x) => x.id !== r.id) ?? null); } catch (e: any) { toast(e.message, 'error'); }
    changed();
  };

  const shown = list?.filter((r) => !!r.doneAt === done) ?? [];
  const count = (d: boolean) => list?.filter((r) => !!r.doneAt === d).length ?? 0;
  return (
    <ManagerPage user={user} onSignOut={onSignOut} tab="/reports" title="Reports" sub="Problems, ideas and wrong measurements people have sent. Every manager sees this list.">
      <div className="chips" role="group" aria-label="Which reports">
        <button aria-pressed={!done} onClick={() => setDone(false)}>New <i>{count(false)}</i></button>
        <button aria-pressed={done} onClick={() => setDone(true)}>Done <i>{count(true)}</i></button>
      </div>
      {error && <p className="error-text">{error}</p>}
      {!list && !error && <div className="card skeleton rows-skeleton" />}
      {list && !shown.length && (
        <div className="empty">
          <div className="empty-art"><Icon name={done ? 'flag' : 'check'} size={38} /></div>
          <h2>{done ? 'Nothing here yet' : 'All caught up'}</h2>
          <p className="muted">{done ? 'Reports you mark as done are kept here.' : 'When someone uses the Report button, it shows up here.'}</p>
        </div>
      )}
      <ul className="reports" ref={box}>
        {shown.map((r) => {
          const k = REPORT_KINDS[r.kind], room = r.locationId ? ROOMS_BY_ID.get(r.locationId) : null;
          const items: MenuEntry[] = [
            { label: done ? 'Move back to new' : 'Mark as done', icon: done ? 'undo' : 'check', onSelect: () => finish(r, !done) },
            ...(room ? [{ label: `Open ${room.name}`, icon: 'open' as const, onSelect: () => navigate(`/new/${room.id}`) }] : []),
            'divider',
            { label: 'Delete', icon: 'trash', danger: true, onSelect: () => remove(r) },
          ];
          return (
            <li key={r.id} data-flip={r.id} className={`report ${r.kind}`} onContextMenu={(e) => { if (getSelection()?.toString()) return; e.preventDefault(); showMenu(e.clientX, e.clientY, items); }}>
              <span className="report-icon"><Icon name={k.icon} size={20} /></span>
              <div className="report-body">
                <div className="report-head"><b>{k.label}</b>{room && <span>{room.campusName.replace(' Campus', '')} · {roomLabel(room.id)}</span>}</div>
                <p>{r.message}</p>
                <small className="muted" title={r.email}>{r.from || r.email} · {relTime(r.createdAt)}</small>
                <div className="chip-row">
                  <button className={`btn btn-sm ${done ? '' : 'btn-primary'}`} onClick={() => finish(r, !done)}><Icon name={done ? 'undo' : 'check'} size={15} /> {done ? 'Move back to new' : 'Mark as done'}</button>
                  {room && <button className="btn btn-sm" title="Look at the room. Nothing is saved unless you change something." onClick={() => navigate(`/new/${room.id}`)}><Icon name="open" size={15} /> Open room</button>}
                  <button className="btn btn-sm btn-ghost btn-danger-ghost" onClick={() => remove(r)}>Delete</button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </ManagerPage>
  );
}
