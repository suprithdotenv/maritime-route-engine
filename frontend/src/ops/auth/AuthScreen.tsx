import { useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { Logo } from '../../components/common/Logo';
import { client } from '../api/client';
import type { User } from '../api/types';
import { ErrorNote, Field, Notice } from '../ui/kit';

/** Sign in or create an account. */
export function AuthScreen({ note, onSignedIn }: { note: string | null; onSignedIn: (u: User) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const register = mode === 'register';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const auth = register
        ? await client.signIn('/auth/register', { email: email.trim(), password, displayName: displayName.trim() })
        : await client.signIn('/auth/login', { email: email.trim(), password });
      onSignedIn(auth.user);
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
    }
  };

  return (
    <main className="flex h-full overflow-y-auto">
      <div className="m-auto w-full max-w-sm px-5 py-10">
        <a href="#/" aria-label="VoyageIQ home"><Logo /></a>
        <h1 className="mb-5 mt-10 text-2xl font-semibold tracking-tight">{register ? 'Create an operations account' : 'Sign in to operations'}</h1>
        {note && !error && <div className="mb-4"><Notice>{note}</Notice></div>}
        {error && <div className="mb-4"><ErrorNote error={error} /></div>}
        <form onSubmit={submit} className="space-y-4">
          {register && (
            <Field label="Name">{(p) => <input {...p} className="field" required maxLength={100} autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />}</Field>
          )}
          <Field label="Email">{(p) => <input {...p} className="field" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Field label="Password" hint={register ? '12 to 128 characters' : undefined}>
            {(p) => (
              <input
                {...p} className="field" type="password" required minLength={register ? 12 : undefined} maxLength={128}
                autoComplete={register ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
          <button type="submit" className="ops-btn ops-btn-primary w-full" disabled={busy}>{busy ? 'Please wait…' : register ? 'Create account' : 'Sign in'}</button>
        </form>
        <p className="mt-5 text-muted">
          {register ? 'Already have an account?' : 'No account yet?'}{' '}
          <button type="button" className="ops-link" onClick={() => { setMode(register ? 'login' : 'register'); setError(null); }}>{register ? 'Sign in' : 'Create one'}</button>
        </p>
        <p className="mt-8 text-[0.8125rem] text-muted">Planning routes without an account? <a className="ops-link" href="#/plan">Open the public planner</a></p>
      </div>
    </main>
  );
}
