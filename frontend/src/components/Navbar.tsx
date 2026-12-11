import React from 'react';
import { Compass, ExternalLink } from 'lucide-react';
import type { HealthState } from '../types';

interface NavbarProps {
  health: HealthState;
}

const CHECK_LABELS: Record<string, string> = {
  water_index: 'Water polygons',
  ocean_graph: 'Ocean graph',
  database: 'Database',
};

export const Navbar: React.FC<NavbarProps> = ({ health }) => {
  const apiBase = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

  let dot = 'bg-amber-400 animate-pulse';
  let label = 'Checking engine…';
  let tone = 'text-slate-400';
  let title = 'GET /api/v1/health';
  if (health.kind === 'ready') {
    dot = 'bg-emerald-400';
    label = 'Engine ready';
    tone = 'text-emerald-400';
    const n = health.body.checks.graph_nodes;
    title = `Ready${typeof n === 'number' ? ` — ocean graph ${n.toLocaleString()} nodes` : ''}`;
  } else if (health.kind === 'not_ready') {
    dot = 'bg-amber-400 animate-pulse';
    label = 'Engine loading / not ready';
    tone = 'text-amber-300';
    title = Object.entries(health.body.checks)
      .filter(([k]) => k in CHECK_LABELS)
      .map(([k, v]) => `${CHECK_LABELS[k]}: ${v ? 'ok' : 'not ready'}`)
      .join(' · ');
  } else if (health.kind === 'unreachable') {
    dot = 'bg-rose-500';
    label = 'API unreachable';
    tone = 'text-rose-400';
    title = `${health.code}: ${health.message}`;
  }

  return (
    <header className="z-30 flex h-12 shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/95 px-4 text-slate-100">
      <div className="flex items-center gap-3">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-tr from-cyan-600 to-blue-500 text-white">
          <Compass className="h-4.5 w-4.5" />
        </div>
        <div className="leading-tight">
          <div className="flex items-center gap-2">
            <h1 className="text-sm font-bold tracking-wide">VoyageIQ</h1>
            <span className="rounded border border-cyan-800/60 bg-cyan-950/80 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-cyan-300">
              Planning workspace · API v1
            </span>
          </div>
          <p className="hidden text-[10px] text-slate-400 sm:block">Route candidates, exclusion zones, waypoints and rerouting</p>
        </div>
      </div>

      <div className="flex items-center gap-3">
        <div
          className="flex items-center gap-2 rounded-full border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-xs"
          title={title}
          aria-live="polite"
        >
          <span className={`h-2 w-2 rounded-full ${dot}`} />
          <span className={`font-medium ${tone}`}>{label}</span>
        </div>
        <a
          href={`${apiBase}/docs`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
          title="OpenAPI documentation served by the backend"
        >
          <span className="hidden sm:inline">API docs</span>
          <ExternalLink className="h-3.5 w-3.5 text-cyan-400" />
        </a>
      </div>
    </header>
  );
};
