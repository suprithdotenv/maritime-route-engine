import { useEffect, useState } from 'react';

export interface OpsLocation {
  parts: string[];
  query: URLSearchParams;
}

/** "#/ops/voyages/42?x=1" gives parts ["voyages","42"] and the query. */
export function parseOps(hash: string): OpsLocation {
  const [path, query = ''] = hash.replace(/^#\/ops\/?/, '').split('?');
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  return { parts: path.split('/').filter(Boolean).map(decode), query: new URLSearchParams(query) };
}

export const ops = (...parts: string[]) => `#/ops${parts.map((p) => `/${encodeURIComponent(p)}`).join('')}`;
export const go = (href: string) => { window.location.hash = href; };

export function useOpsLocation(): OpsLocation {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return parseOps(hash);
}
