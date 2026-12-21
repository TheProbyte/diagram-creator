import { useState } from 'react';
import type { User } from '../../shared/types';
import { api } from '../api';
import { Logo } from '../ui/Logo';

export function LoginPage({ onSignedIn, authMode }: { onSignedIn: (u: User) => void; authMode: 'dev' | 'locked' }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { user } = await api.login(email);
      onSignedIn(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="login-page">
      <form className="login-card" onSubmit={submit}>
        <Logo size={44} />
        <h1>Room Setups</h1>
        <p className="muted">Create and download setup diagrams for Northpointe rooms.</p>
        <label className="field">
          <span className="field-label">Northpointe email</span>
          <input className="input input-lg" type="text" autoComplete="email" autoFocus placeholder="you@northpointe.org"
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {error && <p className="error-text">{error}</p>}
        <button className="btn btn-primary btn-lg btn-block" disabled={busy || !email.trim()}>{busy ? 'Signing in…' : 'Sign in'}</button>
        {authMode === 'dev' && <p className="muted xsmall center">Preview mode: secure Northpointe sign-in will be switched on before launch.</p>}
      </form>
    </div>
  );
}
