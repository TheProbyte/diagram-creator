import { useState } from 'react';
import type { User } from '../../shared/types';
import { navigate } from '../router';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { Menu } from './dialogs';
import { useTheme } from '../theme';

export function AppHeader({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [theme, toggle] = useTheme();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <header className="app-header">
      <button className="brand" onClick={() => navigate('/')}>
        <Logo size={32} />
        <span className="brand-text"><b>Room Setups</b><span className="hide-sm">Northpointe Community Church</span></span>
      </button>
      <div className="header-actions">
        <button className="icon-btn" onClick={toggle} aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
        </button>
        <button className="account-btn" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.right, y: r.bottom + 6 }); }} aria-label="Account menu">
          <span className="avatar">{(user.name || user.email).slice(0, 1).toUpperCase()}</span>
          <span className="hide-sm">{user.name || user.email}</span>
          <Icon name="chevronDown" size={16} />
        </button>
      </div>
      {menu && (
        <Menu x={menu.x} y={menu.y} align="right" onClose={() => setMenu(null)} items={[
          { label: user.role === 'manager' ? 'Manager account' : 'Signed in', icon: 'user', disabled: true, onSelect: () => {} },
          'divider',
          { label: 'Sign out', icon: 'logout', onSelect: onSignOut },
        ]} />
      )}
    </header>
  );
}
