// "Report" window: anyone can send managers a bug, an idea or a wrong measurement.
import { useState } from 'react';
import type { ReportKind } from '../../shared/types';
import { LOCATION_TREE, ROOMS } from '../../shared/locations';
import { api } from '../api';
import { Icon, type IconName } from './Icon';
import { touchOnly } from './touch';
import { EaseHeight } from './motion';
import { Modal, mountDialog, toast } from './dialogs';

export const REPORT_KINDS: Record<ReportKind, { label: string; icon: IconName; ask: string; example: string }> = {
  bug: { label: 'Something is broken', icon: 'bug', ask: 'What happened?', example: 'What were you doing, and what went wrong?' },
  idea: { label: 'Idea or request', icon: 'bulb', ask: 'What would you like?', example: 'It would help if I could…' },
  measurement: { label: 'Wrong measurement', icon: 'ruler', ask: "What's wrong, and what should it be?", example: 'The stage shows 24 ft wide, but it is really 22 ft.' },
};

export function openReport(start: { kind?: ReportKind; locationId?: string; message?: string } = {}) {
  void mountDialog<void>((done) => <ReportDialog start={start} onClose={() => done()} />);
}

function ReportDialog({ start, onClose }: { start: { kind?: ReportKind; locationId?: string; message?: string }; onClose: () => void }) {
  const [kind, setKind] = useState<ReportKind>(start.kind ?? 'bug');
  const [room, setRoom] = useState(start.locationId ?? '');
  const [message, setMessage] = useState(start.message ?? '');
  const [busy, setBusy] = useState(false);
  const k = REPORT_KINDS[kind];
  const needsRoom = kind === 'measurement' && !room;
  const send = async () => {
    setBusy(true);
    try {
      await api.sendReport({ kind, locationId: room || null, message });
      window.dispatchEvent(new Event('np:reports'));
      onClose();
      toast('Thank you! Your report was sent to the managers.', 'success', 4500);
    } catch (e: any) { toast(e.message, 'error', 5000); setBusy(false); }
  };
  return (
    <Modal title="Send a report" width={560} onClose={onClose}
      footer={<>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy || !message.trim() || needsRoom} onClick={send}>{busy ? 'Sending…' : 'Send report'}</button>
      </>}>
      <div className="report-kinds" role="radiogroup" aria-label="What kind of report?">
        {(Object.keys(REPORT_KINDS) as ReportKind[]).map((id) => (
          <button key={id} role="radio" aria-checked={kind === id} className={kind === id ? 'on' : ''} onClick={() => setKind(id)}>
            <Icon name={REPORT_KINDS[id].icon} size={24} /><span>{REPORT_KINDS[id].label}</span>
          </button>
        ))}
      </div>
      <EaseHeight>
        <label className="field">
          <span className="field-label">{kind === 'measurement' ? 'Which room?' : 'Which room? (if it matters)'}</span>
          <select className="input" value={room} onChange={(e) => setRoom(e.target.value)}>
            <option value="">{kind === 'measurement' ? 'Choose a room' : 'No room in particular'}</option>
            {LOCATION_TREE.map((c) => (
              <optgroup key={c.id} label={c.name}>
                {ROOMS.filter((r) => r.campusId === c.id).map((r) => <option key={r.id} value={r.id}>{[...r.path.slice(1), r.name].join(' · ')}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{k.ask}</span>
          <textarea className="input textarea" rows={5} maxLength={2000} autoFocus={!touchOnly()} value={message} placeholder={k.example} onChange={(e) => setMessage(e.target.value)} />
        </label>
      </EaseHeight>
    </Modal>
  );
}
