// Managers only: everyone who has signed in, with a switch for manager access.
import { useEffect, useState } from 'react';
import type { Person, User } from '../../shared/types';
import { api } from '../api';
import { Icon } from '../ui/Icon';
import { confirmDialog, showMenu, toast } from '../ui/dialogs';
import { relTime } from '../ui/dates';
import { ManagerPage } from './ManagerPage';

export function PeoplePage({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [list, setList] = useState<Person[] | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => { api.people().then((r) => setList(r.people)).catch((e) => setError(e.message)); }, []);

  const setManager = async (p: Person, on: boolean) => {
    const who = p.name || p.email;
    if (on && !(await confirmDialog({
      title: `Make ${who} a manager?`, confirm: 'Make manager',
      message: 'Managers can change room maps and furniture for everyone, read reports, and choose who else is a manager.',
    }))) return;
    const put = (role: Person['role']) => setList((l) => l?.map((x) => (x.id === p.id ? { ...x, role } : x)) ?? null);
    setBusy(p.id);
    put(on ? 'manager' : 'user');
    try {
      await api.setManager(p.id, on);
      toast(on ? `${who} is now a manager.` : `${who} is no longer a manager.`, 'success');
    } catch (e: any) { put(p.role); toast(e.message, 'error', 5000); }
    setBusy('');
  };

  const remove = async (p: Person) => {
    const who = p.name || p.email, n = p.diagrams;
    if (!(await confirmDialog({
      title: `Delete ${who}?`, confirm: 'Delete person', danger: true,
      message: <><p>{p.email}</p><p>{n ? `Their ${n === 1 ? 'diagram is' : `${n} diagrams are`} deleted too, for good. ` : ''}Any reports they sent are deleted as well. This can't be undone.</p><p>If they sign in again, they start over with an empty account.</p></>,
    }))) return;
    setBusy(p.id);
    try {
      await api.deletePerson(p.id);
      setList((l) => l?.filter((x) => x.id !== p.id) ?? null);
      toast(`${who} was deleted.`, 'success');
    } catch (e: any) { toast(e.message, 'error', 5000); }
    setBusy('');
  };

  const needle = q.trim().toLowerCase();
  const shown = list?.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(needle)) ?? [];
  return (
    <ManagerPage user={user} onSignOut={onSignOut} tab="/people" title="People" sub="Everyone who has signed in. Managers can change rooms and furniture.">
      {(list?.length ?? 0) > 8 && (
        <div className="search-box wide list-search"><Icon name="search" size={18} /><input className="input" type="search" placeholder="Find a person" aria-label="Find a person" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      )}
      {error && <p className="error-text">{error}</p>}
      {!list && !error && <div className="card skeleton rows-skeleton" />}
      {list && (
        <ul className="people">
          {shown.map((p) => {
            const me = p.id === user.id, on = p.role === 'manager', fixed = me || p.fixed;
            return (
              <li key={p.id} onContextMenu={(e) => {
                if (getSelection()?.toString()) return;
                e.preventDefault();
                showMenu(e.clientX, e.clientY, [
                  { label: on ? 'Remove manager access' : 'Make manager', icon: 'users', disabled: fixed, onSelect: () => setManager(p, !on) },
                  { label: 'Copy email address', icon: 'copy', onSelect: () => { navigator.clipboard.writeText(p.email).then(() => toast('Email copied.'), () => toast(p.email)); } },
                  ...(fixed ? [] : ['divider' as const, { label: 'Delete person…', icon: 'trash' as const, danger: true, onSelect: () => remove(p) }]),
                ]);
              }}>
                <span className="avatar">{(p.name || p.email).slice(0, 1).toUpperCase()}</span>
                <span className="person">
                  <b>{p.name || p.email} {me && <span className="badge">You</span>}</b>
                  <small>{p.email}</small>
                </span>
                <span className="person-info">{p.diagrams} diagram{p.diagrams === 1 ? '' : 's'}<small>{p.lastSeenAt ? `Last here ${relTime(p.lastSeenAt)}` : ''}</small></span>
                <button className="switch" role="switch" aria-checked={on} disabled={fixed || busy === p.id} onClick={() => setManager(p, !on)}
                  aria-label={`Manager access for ${p.name || p.email}`} title={me ? "You can't turn off your own access. Another manager can." : p.fixed ? 'Always a manager (site settings)' : undefined}>
                  <span>Manager</span><i />
                </button>
                <button className="icon-btn person-del" disabled={fixed || busy === p.id} aria-label={`Delete ${p.name || p.email}`} title={me ? "You can't delete yourself" : p.fixed ? 'Always a manager (site settings)' : 'Delete this person'} onClick={() => remove(p)}><Icon name="trash" size={18} /></button>
              </li>
            );
          })}
          {!shown.length && <li className="muted">No one matches “{q}”.</li>}
        </ul>
      )}
    </ManagerPage>
  );
}
