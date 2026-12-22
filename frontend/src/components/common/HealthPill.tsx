import React from 'react';
import type { HealthState } from '../../types';

/** Engine readiness from GET /api/v1/health (503 => loading / not ready). */
export const HealthPill: React.FC<{ health: HealthState }> = ({ health }) => {
  const map = {
    loading: ['bg-[#fbbc04] animate-pulse', 'Checking engine…'],
    ready: ['bg-[#34a853]', 'Routing engine ready'],
    not_ready: ['bg-[#fbbc04] animate-pulse', 'Routing engine loading…'],
    unreachable: ['bg-[#ea4335]', 'API unreachable'],
  } as const;
  const [dot, label] = map[health.kind];
  const title =
    health.kind === 'not_ready'
      ? Object.entries(health.body.checks).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')
      : health.kind === 'unreachable' ? `${health.code}: ${health.message}` : health.kind === 'ready' ? `Ocean graph ${health.body.checks.graph_nodes ?? '?'} nodes` : '';
  return (
    <div className="flex h-8 items-center gap-2 rounded-full bg-white px-3 text-[12px] text-gtext shadow-md" title={title} aria-live="polite">
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      {label}
    </div>
  );
};
