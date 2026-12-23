import { useEffect, useState } from 'react';
import type { User } from '../../shared/types';
import { api } from '../api';
import { navigate } from '../router';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { menuUnder } from './dialogs';
import { openShortcuts } from './keys';
import { openReport } from './ReportDialog';
import { touchOnly } from './touch';
import { startTour } from './tour';
import { useTheme } from '../theme';

let lastOpen = 0; // reports waiting to be read; remembered so the number doesn't flicker between pages

export function AppHeader({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [theme, toggle] = useTheme();
  const isManager = user.role === 'manager';
  const [open, setOpen] = useState(lastOpen);
  useEffect(() => {
    if (!isManager) return;
    const load = () => api.openReports().then((r) => setOpen((lastOpen = r.open))).catch(() => {});
    load();
    window.addEventListener('np:reports', load);
    return () => window.removeEventListener('np:reports', load);
  }, [isManager]);
  return (
    <header className="app-header">
      <button className="brand" onClick={() => navigate('/')}>
        <Logo size={32} />
        <span className="brand-text"><b>Room Setups</b><span className="hide-sm">Northpointe Community Church</span></span>
      </button>
      <div className="header-actions">
        <button className="btn btn-ghost btn-sm report-btn" onClick={startTour} title="Shows you how to make a diagram, step by step" aria-label="Tutorial">
          <Icon name="help" size={17} /><span className="hide-sm">Tutorial</span>
        </button>
        <button className="btn btn-ghost btn-sm report-btn" onClick={() => openReport()} title="Tell the managers about a problem, an idea or a wrong measurement" aria-label="Send a report">
          <Icon name="flag" size={17} /><span className="hide-sm">Report</span>
        </button>
        <button className="icon-btn hide-sm" onClick={toggle} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        <button className="account-btn" aria-label="Account menu" onClick={(e) => menuUnder(e.currentTarget, [
          { label: user.email, icon: 'user', disabled: true, onSelect: () => {} },
          'divider',
          ...(isManager ? [
            { label: 'People', icon: 'users' as const, onSelect: () => navigate('/people') },
            { label: 'Reports', icon: 'flag' as const, note: open ? `${open} new` : undefined, onSelect: () => navigate('/reports') },
            'divider' as const,
          ] : []),
          { label: 'Tutorial', icon: 'help', onSelect: startTour },
          { label: theme === 'dark' ? 'Light mode' : 'Dark mode', icon: theme === 'dark' ? 'sun' : 'moon', onSelect: toggle },
          ...(touchOnly() ? [] : [{ label: 'Keyboard shortcuts', icon: 'keyboard' as const, shortcut: '?', onSelect: openShortcuts }]),
          { label: 'Sign out', icon: 'logout', onSelect: onSignOut },
        ], 'right')}>
          <span className="avatar">{(user.name || user.email).slice(0, 1).toUpperCase()}{isManager && open > 0 && <i className="dot" title={`${open} new report${open === 1 ? '' : 's'}`} />}</span>
          <span className="hide-sm">{user.name || user.email}</span>
          <Icon name="chevronDown" size={16} />
        </button>
      </div>
    </header>
  );
}
