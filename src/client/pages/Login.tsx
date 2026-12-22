import { useState } from 'react';
import type { User } from '../../shared/types';
import { api } from '../api';
import { Logo } from '../ui/Logo';

export function LoginPage({ onSignedIn, hasSharedWork, why, onBack }: { onSignedIn: (u: User) => void; hasSharedWork?: boolean; why?: string; onBack?: () => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [remember, setRemember] = useState(true);
  const [newEmail, setNewEmail] = useState(''); // set once we know this email has no account yet
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.login(newEmail ? { email: newEmail, name, remember } : { email, remember });
      if (r.user) onSignedIn(r.user);
      else setNewEmail(r.email ?? email);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };

  // The two forms need their own keys: otherwise React reuses the "go back" button as "Sign in" mid-click and submits.
  if (newEmail) {
    return (
      <div className="login-page">
        <form key="name" className="login-card" onSubmit={submit}>
          <Logo size={44} />
          <h1>Welcome!</h1>
          <p className="muted">It's your first time here as <b className="login-email">{newEmail}</b>. What's your name?</p>
          <label className="field">
            <span className="field-label">Your name</span>
            <input className="input input-lg" type="text" name="name" autoComplete="name" autoFocus maxLength={60} placeholder="First and last name"
              value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          {error && <p className="error-text" role="alert">{error}</p>}
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !name.trim()}>{busy ? 'One moment…' : 'Get started'}</button>
          <button type="button" className="btn btn-ghost btn-back" onClick={() => { setNewEmail(''); setError(''); }}>That's not my email, go back</button>
        </form>
      </div>
    );
  }

  return (
    <div className="login-page">
      <form key="email" className="login-card" onSubmit={submit}>
        <Logo size={44} />
        <h1>Room Setups</h1>
        <p className="muted">
          {why ?? (hasSharedWork ? 'Everyone has their own account now. Sign in here and the diagrams you already made will move to yours.' : 'Create and download setup diagrams for Northpointe rooms.')}
        </p>
        <label className="field">
          <span className="field-label">Northpointe email</span>
          <input className="input input-lg" type="text" inputMode="email" name="email" autoComplete="email" autoCapitalize="none" spellCheck={false} autoFocus placeholder="you@northpointe.org"
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Keep me signed in on this device
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={busy || !email.trim()}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {onBack && <button type="button" className="btn btn-ghost btn-back" onClick={onBack}>Go back to the diagram</button>}
      </form>
    </div>
  );
}
