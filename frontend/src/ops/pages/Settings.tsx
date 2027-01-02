import { useState } from 'react';
import { type ApiError, toApiError } from '../../services/api';
import { useSession } from '../auth/session';
import { changePassword, patchMe } from '../api/platform';
import type { User } from '../api/types';
import { DEFAULT_PRIORITIES } from '../lib/labels';
import { ErrorNote, Field, PageBody, PageHead, Section } from '../ui/kit';
import { PriorityFields } from '../ui/PriorityFields';

/** Save state of one form: busy, error, and "Saved" until the next change. */
function useSave(run: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      await run();
      setSaved(true);
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };
  const footer = (label: string, disabled = false) => (
    <div className="space-y-3">
      {error && <ErrorNote error={error} />}
      <div className="flex items-center gap-3"><button type="submit" className="ops-btn" disabled={busy || disabled}>{busy ? 'Saving…' : label}</button><span role="status" className="text-ok">{saved && 'Saved'}</span></div>
    </div>
  );
  return { submit, footer, touched: () => setSaved(false) };
}

function Profile({ user, setUser }: { user: User; setUser: (u: User) => void }) {
  const [name, setName] = useState(user.displayName);
  const { submit, footer, touched } = useSave(async () => setUser(await patchMe({ displayName: name.trim() })));
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-muted">Signed in as {user.email}</p>
      <Field label="Name">{(p) => <input {...p} className="field" required maxLength={100} autoComplete="name" value={name} onChange={(e) => { setName(e.target.value); touched(); }} />}</Field>
      {footer('Save name', !name.trim())}
    </form>
  );
}

function DefaultPriorities({ user, setUser }: { user: User; setUser: (u: User) => void }) {
  const [value, setValue] = useState(user.priorities ?? DEFAULT_PRIORITIES);
  const { submit, footer, touched } = useSave(async () => setUser(await patchMe({ priorities: value })));
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-muted">New voyages start with these. Existing voyages keep their own.</p>
      <PriorityFields value={value} onChange={(p) => { setValue(p); touched(); }} />
      {footer('Save priorities', Object.values(value).every((v) => v === 0))}
    </form>
  );
}

function Password({ user, signOut }: { user: User; signOut: (note?: string) => Promise<void> }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const { submit, footer } = useSave(async () => {
    await changePassword(current, next);
    await signOut('Your password was changed and all sessions were ended. Sign in with the new password.');
  });
  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-muted">Changing it signs you out on every device.</p>
      <input type="email" autoComplete="username" value={user.email} readOnly hidden />
      <Field label="Current password">{(p) => <input {...p} type="password" className="field" required autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
      <Field label="New password" hint="12 to 128 characters">{(p) => <input {...p} type="password" className="field" required minLength={12} maxLength={128} autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
      {footer('Change password')}
    </form>
  );
}

export default function Settings() {
  const { user, setUser, signOut } = useSession();
  return (
    <PageBody width="max-w-xl">
      <PageHead title="Settings" />
      <div className="divide-y divide-line [&>*]:py-7 [&>*:first-child]:pt-0">
        <Section title="Profile"><Profile user={user} setUser={setUser} /></Section>
        <Section title="Default priorities"><DefaultPriorities user={user} setUser={setUser} /></Section>
        <Section title="Password"><Password user={user} signOut={signOut} /></Section>
      </div>
    </PageBody>
  );
}
