// Shared frame for the two manager pages, People and Reports.
import type { ReactNode } from 'react';
import type { User } from '../../shared/types';
import { navigate } from '../router';
import { AppHeader } from '../ui/AppHeader';
import { Icon } from '../ui/Icon';
import { Segmented } from '../ui/motion';

export function ManagerPage({ user, onSignOut, tab, title, sub, children }: { user: User; onSignOut: () => void; tab: '/people' | '/reports'; title: string; sub: string; children: ReactNode }) {
  return (
    <div className="page">
      <AppHeader user={user} onSignOut={onSignOut} />
      <main className="container narrow">
        <button className="btn btn-ghost btn-sm back-link" onClick={() => navigate('/')}><Icon name="back" size={18} /> My Diagrams</button>
        <div className="page-head">
          <div><h1>{title}</h1><p className="muted">{sub}</p></div>
          <Segmented label="Manager pages" value={tab} onChange={(to) => navigate(to)} options={[['/people', 'People'], ['/reports', 'Reports']]} />
        </div>
        {children}
      </main>
    </div>
  );
}
