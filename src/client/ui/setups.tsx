// Ready-made setups: starting points that managers save and everyone can use.
import { useEffect, useState } from 'react';
import type { SetupSummary, User } from '../../shared/types';
import { roomLabel } from '../../shared/locations';
import { api, ApiError } from '../api';
import { navigate } from '../router';
import { confirmDialog, menuUnder, Modal, promptDialog, showMenu, toast, type MenuEntry } from './dialogs';
import { Icon } from './Icon';

const startUrl = (s: SetupSummary) => `/new/${s.locationId}?setup=${s.id}`;

export async function saveAsSetup(diagramId: string, suggested: string, locationId: string) {
  const name = await promptDialog({
    title: 'Save as a ready-made setup', label: 'Setup name', value: suggested, confirm: 'Save setup', placeholder: 'e.g. Sunday service',
    message: `Anyone can start from it in ${roomLabel(locationId)}. It keeps the furniture, ministry and notes, but not the event name, date and times. Changing your diagram later won't change the setup.`,
  });
  if (!name) return;
  const save = (replace: boolean) => api.saveSetup({ diagramId, name, replace });
  try {
    try { await save(false); } catch (e) {
      if (!(e instanceof ApiError && e.data?.exists)) throw e;
      if (!(await confirmDialog({ title: 'Replace the old one?', message: `This room already has a setup called “${name}”. Replace it with this diagram?`, confirm: 'Replace' }))) return;
      await save(true);
    }
    toast(`“${name}” is ready for everyone to start from.`, 'success', 5000);
    window.dispatchEvent(new Event('np:setups'));
  } catch (e: any) { toast(e.message, 'error', 5000); }
}

export function useSetups() {
  const [list, setList] = useState<SetupSummary[]>([]);
  useEffect(() => {
    const load = () => api.setups().then((r) => setList(r.setups)).catch(() => {});
    load();
    window.addEventListener('np:setups', load);
    return () => window.removeEventListener('np:setups', load);
  }, []);
  return list;
}

export function SetupCard({ setup: s, user, showRoom, onStart }: { setup: SetupSummary; user: User; showRoom?: boolean; onStart?: () => void }) {
  const start = onStart ?? (() => navigate(startUrl(s)));
  const changed = () => window.dispatchEvent(new Event('np:setups'));
  const items: MenuEntry[] = [
    { label: 'Start from this', icon: 'plus', onSelect: start },
    ...(user.role === 'manager' ? [
      { label: 'Rename', icon: 'edit' as const, onSelect: async () => {
        const name = await promptDialog({ title: 'Rename setup', label: 'Setup name', value: s.name, confirm: 'Rename' });
        if (name && name !== s.name) api.renameSetup(s.id, name).then(changed).catch((e) => toast(e.message, 'error', 5000));
      } },
      'divider' as const,
      { label: 'Remove', icon: 'trash' as const, danger: true, onSelect: async () => {
        if (await confirmDialog({ title: 'Remove this setup?', message: `“${s.name}” will no longer be offered. Diagrams people already made from it stay as they are.`, confirm: 'Remove', danger: true }))
          api.deleteSetup(s.id).then(changed).catch((e) => toast(e.message, 'error', 5000));
      } },
    ] : []),
  ];
  const under = [s.seats ? `${s.seats} seat${s.seats === 1 ? '' : 's'}` : '', showRoom ? roomLabel(s.locationId) : ''].filter(Boolean).join(' · ');
  return (
    <div className={`setup ${user.role === 'manager' ? 'managed' : ''}`} onContextMenu={(e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, items); }}>
      <button className="quick-room" onClick={start} title={`Start a new diagram from “${s.name}”`}>
        <span className="quick-pic">{s.thumb ? <img src={`/api/setups/${s.id}/thumb?v=${s.thumb}`} alt="" loading="lazy" /> : <Icon name="bookmark" size={20} />}</span>
        <span className="quick-text"><b>{s.name}</b><small>{under || 'Ready-made setup'}</small></span>
      </button>
      {user.role === 'manager' && <button className="icon-btn" aria-label={`Options for ${s.name}`} onClick={(e) => menuUnder(e.currentTarget, items, 'right')}><Icon name="moreV" size={18} /></button>}
    </div>
  );
}

/** Opening an empty room that has ready-made setups: start from one, or from nothing. */
export function StartWith({ setups, user, locationId, onClose }: { setups: SetupSummary[]; user: User; locationId: string; onClose: () => void }) {
  return (
    <Modal title="How do you want to start?" onClose={onClose} width={620} className="start-with">
      <p className="muted small" style={{ marginTop: 0 }}>{roomLabel(locationId)}. You get your own copy to change however you like.</p>
      <div className="setup-list">
        <div className="setup">
          <button className="quick-room all" onClick={onClose}>
            <span className="quick-pic"><Icon name="plus" size={22} /></span><span className="quick-text"><b>Empty room</b><small>Start from nothing</small></span>
          </button>
        </div>
        {setups.map((s) => <SetupCard key={s.id} setup={s} user={user} onStart={() => navigate(startUrl(s), true)} />)}
      </div>
    </Modal>
  );
}
