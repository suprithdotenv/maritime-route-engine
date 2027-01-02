import { Suspense, lazy, useEffect } from 'react';
import { useRoute, type Route } from './lib/router';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { Landing } from './landing/Landing';

const Planner = lazy(() => import('./App'));
const Operations = lazy(() => import('./ops/OpsApp'));

const TITLES: Record<Route, string> = {
  plan: 'Route planner · VoyageIQ',
  ops: 'Operations · VoyageIQ',
  landing: 'VoyageIQ · Intelligent maritime route planning',
};

/** Dark from the first paint: the operations styles arrive with the lazy chunk. */
function OperationsLoading() {
  return <div className="flex h-full items-center justify-center bg-[#071421] text-sm text-[#A9BDCC]" role="status">Loading operations…</div>;
}

function PlannerLoading() {
  return (
    <div className="flex h-full w-full items-center justify-center bg-abyss" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-4">
        <div className="relative h-1 w-48 overflow-hidden rounded-full bg-ink/10"><div className="indeterminate absolute inset-y-0 w-1/3 rounded-full bg-accent" /></div>
        <span className="text-sm text-muted">Loading the route planner…</span>
      </div>
    </div>
  );
}

export function Root() {
  const route = useRoute();
  useEffect(() => {
    document.body.classList.toggle('app-locked', route !== 'landing');
    document.title = TITLES[route];
    if (route === 'landing') window.scrollTo(0, 0);
  }, [route]);

  if (route === 'plan') {
    return (
      <ErrorBoundary
        fallback={(e) => (
          <div className="flex h-full items-center justify-center bg-abyss p-6 text-center">
            <div className="max-w-md space-y-3">
              <h1 className="text-lg font-semibold">The route planner could not start</h1>
              <p className="text-sm text-muted">{e.message}</p>
              <p className="text-sm text-muted">The interactive map needs WebGL. Try a current browser, or enable hardware acceleration.</p>
              <a href="#/" className="inline-block rounded-lg border border-line px-4 py-2 text-sm hover:bg-ink/5">Back to the home page</a>
            </div>
          </div>
        )}
      >
        <Suspense fallback={<PlannerLoading />}>
          <Planner />
        </Suspense>
      </ErrorBoundary>
    );
  }
  if (route === 'ops') {
    return (
      <ErrorBoundary
        fallback={(e) => (
          <div className="flex h-full items-center justify-center bg-[#071421] p-6 text-center text-[#E8F0F6]">
            <div className="max-w-md space-y-3">
              <h1 className="text-lg font-semibold">Operations stopped working</h1>
              <p className="text-sm text-[#A9BDCC]">{e.message}</p>
              <button type="button" onClick={() => window.location.reload()} className="rounded-lg border border-[#35526B] px-4 py-2 text-sm">Reload</button>
            </div>
          </div>
        )}
      >
        <Suspense fallback={<OperationsLoading />}>
          <Operations />
        </Suspense>
      </ErrorBoundary>
    );
  }
  return <Landing />;
}
