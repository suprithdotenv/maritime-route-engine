import { useEffect, useState } from 'react';

/** Hash routes keep the static nginx setup simple (no server-side rewrites): #/ landing, #/plan planner. */
export type Route = 'landing' | 'plan';

export const parseRoute = (hash: string): Route => (/^#\/plan(\/|$|\?)/.test(hash) ? 'plan' : 'landing');

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const PLAN_HREF = '#/plan';
export const HOME_HREF = '#/';
export const REPO_URL = 'https://github.com/suprithdotenv/maritime-route-engine';
export const DOCS_URL = `${REPO_URL}/tree/main/docs`;
