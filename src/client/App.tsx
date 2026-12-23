import { useEffect, useState } from 'react';
import type { User } from '../shared/types';
import { api } from './api';
import { navigate, useLocation } from './router';
import { LoginPage } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { RoomPicker } from './pages/RoomPicker';
import { TrashPage } from './pages/Trash';
import { PeoplePage } from './pages/People';
import { ReportsPage } from './pages/Reports';
import { SharedPage } from './pages/Shared';
import { MenuHost } from './ui/dialogs';
import { openShortcuts, useKeys } from './ui/keys';
import { onAnyRightClick } from './ui/siteMenu';
import { Tour } from './ui/tour';
import { EditorPage } from './editor/Editor';

export function App() {
  const [auth, setAuth] = useState<{ user: User | null; hasSharedWork?: boolean } | null>(null);
  const loc = useLocation();

  useEffect(() => {
    api.me().then(setAuth).catch(() => setAuth({ user: null }));
    const out = () => setAuth((a) => (a ? { ...a, user: null } : a));
    window.addEventListener('np:signed-out', out);
    return () => window.removeEventListener('np:signed-out', out);
  }, []);

  const user = auth?.user ?? null;
  useKeys(user ? { '?': openShortcuts } : {});
  useEffect(() => {
    if (!user) return;
    const on = (e: MouseEvent) => onAnyRightClick(e, user);
    window.addEventListener('contextmenu', on);
    return () => window.removeEventListener('contextmenu', on);
  }, [user]);

  if (!auth) return <div className="page-center"><div className="spinner" /></div>;
  // share links work without signing in
  const shared = loc.path.match(/^\/s\/([\w-]+)$/);
  if (shared) return <><SharedPage key={shared[1]} token={shared[1]} user={user} onSignedIn={(user) => setAuth({ user })} /><MenuHost /></>;
  if (!user) return <LoginPage hasSharedWork={auth.hasSharedWork} onSignedIn={(user) => { setAuth({ user }); navigate(location.pathname === '/login' ? '/' : location.pathname + location.search, true); }} />;

  const signOut = async () => {
    await api.logout().catch(() => {});
    setAuth({ user: null });
    navigate('/', true);
  };

  const page = () => {
    const editor = loc.path.match(/^\/(d|new)\/([\w-]+)$/);
    if (editor) return <EditorPage id={editor[1] === 'd' ? editor[2] : undefined} newRoom={editor[1] === 'new' ? editor[2] : undefined} setup={new URLSearchParams(loc.search).get('setup') ?? undefined} user={user} />;
    if (loc.path === '/people' && user.role === 'manager') return <PeoplePage user={user} onSignOut={signOut} />;
    if (loc.path === '/reports' && user.role === 'manager') return <ReportsPage user={user} onSignOut={signOut} />;
    if (loc.path === '/new') return <RoomPicker user={user} onSignOut={signOut} at={new URLSearchParams(loc.search).get('at')} />;
    if (loc.path === '/deleted') return <TrashPage user={user} onSignOut={signOut} />;
    return <Dashboard user={user} onSignOut={signOut} />;
  };
  return <>{page()}<Tour key={user.id} user={user} onSeen={() => setAuth((a) => (a?.user ? { ...a, user: { ...a.user, tourAt: Date.now() } } : a))} /><MenuHost /></>;
}
