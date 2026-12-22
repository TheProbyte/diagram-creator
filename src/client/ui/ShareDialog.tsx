// Share a diagram with a link: others can look, and if you allow it, make their own copy to change.
import { useEffect, useState } from 'react';
import type { ShareInfo } from '../../shared/types';
import { api } from '../api';
import { confirmDialog, Modal, mountDialog, toast } from './dialogs';
import { Icon, type IconName } from './Icon';
import { touchOnly } from './touch';

export const openShare = (d: { id: string; name: string }) => mountDialog<void>((done) => <ShareDialog d={d} onClose={() => done()} />)
  .then(() => { window.dispatchEvent(new Event('np:diagrams')); });

const CHOICES: [boolean, IconName, string, string][] = [
  [true, 'copy', 'Look, or change their own copy', 'Their copy is saved in their My Diagrams. Yours stays the same.'],
  [false, 'search', 'Only look', 'They can see it and download the setup sheet.'],
];

function ShareDialog({ d, onClose }: { d: { id: string; name: string }; onClose: () => void }) {
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => { api.share(d.id).then(setInfo).catch((e) => { toast(e.message, 'error'); onClose(); }); }, []);
  if (!info) return null;

  const url = info.token ? `${location.origin}/s/${info.token}` : '';
  const save = async (copies: boolean) => {
    setBusy(true);
    try { setInfo(await api.setShare(d.id, copies)); } catch (e: any) { toast(e.message, 'error'); }
    setBusy(false);
  };
  const pick = (copies: boolean) => { if (info.token) void save(copies); else setInfo({ ...info, copies }); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); } catch {
      const el = document.querySelector<HTMLInputElement>('.share-link input');
      el?.select();
      if (!document.execCommand('copy')) { toast('Press and hold the link to copy it.', 'info', 5000); return; }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  const stop = async () => {
    if (!(await confirmDialog({ title: 'Stop sharing?', message: 'The link stops working right away. Copies people already made stay theirs. If you share again later, you get a new link.', confirm: 'Stop sharing', danger: true }))) return;
    try { await api.stopSharing(d.id); setInfo({ ...info, token: null }); toast('The link no longer works.', 'success'); } catch (e: any) { toast(e.message, 'error'); }
  };

  return (
    <Modal title="Share this diagram" onClose={onClose} width={520} className="share"
      footer={info.token ? <>
        <button className="btn btn-ghost btn-danger-ghost share-stop" onClick={stop}>Stop sharing</button>
        <button className="btn btn-primary" onClick={onClose}>Done</button>
      </> : <>
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => save(info.copies)}><Icon name="link" size={18} /> Create link</button>
      </>}>
      <p className="field-label" id="share-can">People with the link can</p>
      <div className="share-choices" role="radiogroup" aria-labelledby="share-can">
        {CHOICES.map(([v, icon, title, text]) => (
          <button key={title} role="radio" aria-checked={info.copies === v} className={info.copies === v ? 'on' : ''} onClick={() => pick(v)}>
            <Icon name={icon} size={20} /><span><b>{title}</b><small>{text}</small></span>{info.copies === v && <Icon name="check" size={18} />}
          </button>
        ))}
      </div>
      {info.token && (
        <div className="share-link">
          <input className="input" readOnly value={url} aria-label="Link to this diagram" onFocus={(e) => e.target.select()} />
          <button className="btn btn-primary" onClick={copy}><Icon name={copied ? 'check' : 'copy'} size={18} /> {copied ? 'Copied' : 'Copy link'}</button>
          {touchOnly() && 'share' in navigator && <button className="btn" onClick={() => navigator.share({ title: d.name, url }).catch(() => {})}><Icon name="share" size={18} /> Send</button>}
        </div>
      )}
      <p className="share-note"><Icon name="info" size={16} /><span>Anyone who has the link can see this diagram, its event details and notes, without signing in. They always see your latest version.</span></p>
    </Modal>
  );
}
