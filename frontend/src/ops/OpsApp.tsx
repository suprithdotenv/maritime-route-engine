import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { Anchor, LayoutDashboard, LogOut, Settings as SettingsIcon, ShieldAlert, Ship } from 'lucide-react';
import './ops.css';
import { Logo } from '../components/common/Logo';
import { type ApiError, toApiError } from '../services/api';
import { client } from './api/client';
import type { User } from './api/types';
import { AuthScreen } from './auth/AuthScreen';
import { SessionContext } from './auth/session';
import { ops, useOpsLocation } from './lib/opsRouter';
import { Empty, ErrorNote, PageBody } from './ui/kit';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Voyages = lazy(() => import('./pages/Voyages'));
const VoyageForm = lazy(() => import('./pages/VoyageForm'));
const VoyagePage = lazy(() => import('./voyage/VoyagePage'));
const Vessels = lazy(() => import('./pages/Vessels'));
const Security = lazy(() => import('./pages/Security'));
const Settings = lazy(() => import('./pages/Settings'));

const NAV = [
  { key: '', href: ops(), label: 'Overview', icon: LayoutDashboard },
  { key: 'voyages', href: ops('voyages'), label: 'Voyages', icon: Anchor },
  { key: 'vessels', href: ops('vessels'), label: 'Vessels', icon: Ship },
  { key: 'security', href: ops('security'), label: 'Security', icon: ShieldAlert },
  { key: 'settings', href: ops('settings'), label: 'Settings', icon: SettingsIcon },
];

const Waiting = ({ label }: { label: string }) => <div className="flex h-full items-center justify-center text-muted" role="status">{label}</div>;

function Pages() {
  const { parts, query } = useOpsLocation();
  const [section = '', id, sub] = parts;
  useEffect(() => {
    document.title = `${NAV.find((n) => n.key === section)?.label ?? 'Operations'} · VoyageIQ operations`;
  }, [section]);
  if (section === '') return <Dashboard />;
  if (section === 'voyages') {
    if (!id) return <Voyages query={query} />;
    if (id === 'new') return <VoyageForm key="new" />;
    return sub === 'edit' ? <VoyageForm key={id} voyageId={id} /> : <VoyagePage key={id} id={id} tab={sub} />;
  }
  if (section === 'vessels') return <Vessels id={id} />;
  if (section === 'security') return <Security />;
  if (section === 'settings') return <Settings />;
  return <PageBody><Empty title="Page not found"><a className="ops-link" href={ops()}>Go to the overview</a></Empty></PageBody>;
}

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const { parts } = useOpsLocation();
  const current = parts[0] ?? '';
  return (
    <div className="flex h-full flex-col">
      <a href="#ops-main" onClick={(e) => { e.preventDefault(); document.getElementById('ops-main')?.focus(); }} className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-panel focus:p-3">Skip to content</a>
      <header className="flex h-14 shrink-0 items-center gap-6 border-b border-line bg-deep px-4 sm:px-5">
        <a href="#/" aria-label="VoyageIQ home page" className="shrink-0"><Logo /></a>
        <nav aria-label="Operations" className="hidden h-full items-stretch gap-1 md:flex">
          {NAV.map((n) => (
            <a
              key={n.key} href={n.href} aria-current={current === n.key ? 'page' : undefined}
              className={`flex items-center border-b-2 px-3 font-medium ${current === n.key ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'}`}
            >{n.label}</a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-4">
          <a href="#/plan" className="hidden text-muted hover:text-ink lg:inline">Public planner</a>
          <button type="button" onClick={onSignOut} className="ops-btn ops-btn-sm"><LogOut className="h-4 w-4" aria-hidden="true" /> Sign out</button>
        </div>
      </header>
      <main id="ops-main" tabIndex={-1} className="min-h-0 flex-1 outline-none">
        <Suspense fallback={<Waiting label="Loading…" />}><Pages /></Suspense>
      </main>
      <nav aria-label="Operations" className="grid shrink-0 grid-cols-5 border-t border-line bg-deep pb-[env(safe-area-inset-bottom)] md:hidden">
        {NAV.map((n) => (
          <a key={n.key} href={n.href} aria-current={current === n.key ? 'page' : undefined} className={`flex flex-col items-center gap-0.5 py-2 text-xs ${current === n.key ? 'text-ink' : 'text-muted'}`}>
            <n.icon className={`h-5 w-5 ${current === n.key ? 'text-accent' : ''}`} aria-hidden="true" />{n.label}
          </a>
        ))}
      </nav>
    </div>
  );
}

/** Signed-in workspace under #/ops. The address is kept while signing in, so links open where they point. */
export default function OpsApp() {
  const [user, setUser] = useState<User | null>(null);
  const [phase, setPhase] = useState<'restoring' | 'ready'>('restoring');
  const [problem, setProblem] = useState<ApiError | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const restore = useCallback(async () => {
    setPhase('restoring');
    setProblem(null);
    try {
      setUser((await client.refresh()).user);
    } catch (e) {
      const err = toApiError(e);
      if (err.status !== 401 && err.status !== 403) setProblem(err);
    } finally {
      setPhase('ready');
    }
  }, []);

  useEffect(() => {
    client.setSessionLostHandler(() => {
      setUser(null);
      setNote('Your session has ended. Sign in again to continue.');
    });
    void restore();
  }, [restore]);

  const signOut = useCallback(async (message?: string) => {
    setUser(null);
    setNote(message ?? null);
    try {
      await client.signOut();
    } catch {
      setNote('You are signed out here, but the server could not be reached to end the session. Close the browser on a shared computer.');
    }
  }, []);

  const session = useMemo(() => (user ? { user, setUser, signOut } : null), [user, signOut]);
  let body: React.ReactNode;
  if (phase === 'restoring') body = <Waiting label="Checking your session…" />;
  else if (session) body = <SessionContext.Provider value={session}><Shell onSignOut={() => void signOut()} /></SessionContext.Provider>;
  else if (problem) {
    body = (
      <div className="flex h-full items-center justify-center p-5"><div className="w-full max-w-md space-y-4">
        <ErrorNote title="Operations is not reachable" error={problem} onRetry={() => void restore()} />
        <p className="text-muted">The <a className="ops-link" href="#/plan">public planner</a> does not depend on this service.</p>
      </div></div>
    );
  } else body = <AuthScreen note={note} onSignedIn={(u) => { setNote(null); setUser(u); }} />;
  return <div className="ops h-full">{body}</div>;
}
