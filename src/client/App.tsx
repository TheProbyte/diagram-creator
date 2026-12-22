import { useEffect, useState } from 'react';
import type { User } from '../shared/types';
import { api } from './api';
import { navigate, useLocation } from './router';
import { LoginPage } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { RoomPicker } from './pages/RoomPicker';
import { TrashPage } from './pages/Trash';
import { EditorPage } from './editor/Editor';

export function App() {
  const [auth, setAuth] = useState<{ user: User | null; authMode: 'dev' | 'locked' } | null>(null);
  const loc = useLocation();

  useEffect(() => {
    api.me().then(setAuth).catch(() => setAuth({ user: null, authMode: 'locked' }));
    const out = () => setAuth((a) => (a ? { ...a, user: null } : a));
    window.addEventListener('np:signed-out', out);
    return () => window.removeEventListener('np:signed-out', out);
  }, []);

  if (!auth) return <div className="page-center"><div className="spinner" /></div>;
  if (!auth.user) return <LoginPage authMode={auth.authMode} onSignedIn={(user) => { setAuth({ ...auth, user }); navigate(location.pathname === '/login' ? '/' : location.pathname + location.search, true); }} />;

  const user = auth.user;
  const signOut = async () => {
    await api.logout().catch(() => {});
    setAuth({ ...auth, user: null });
    navigate('/', true);
  };

  const editor = loc.path.match(/^\/d\/([\w-]+)$/);
  if (editor) return <EditorPage id={editor[1]} user={user} />;
  if (loc.path === '/new') return <RoomPicker user={user} onSignOut={signOut} at={new URLSearchParams(loc.search).get('at')} />;
  if (loc.path === '/deleted') return <TrashPage user={user} onSignOut={signOut} />;
  return <Dashboard user={user} onSignOut={signOut} />;
}
