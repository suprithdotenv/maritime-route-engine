import React from 'react';
import type { HealthState } from '../../types';

/** Engine readiness from GET /api/v1/health (503 => still loading). */
export const HealthPill: React.FC<{ health: HealthState; compact?: boolean }> = ({ health, compact = false }) => {
  const map = {
    loading: ['bg-warn animate-pulse', 'Connecting…'],
    ready: ['bg-ok', 'Engine ready'],
    not_ready: ['bg-warn animate-pulse', 'Engine loading…'],
    unreachable: ['bg-danger', 'API unreachable'],
  } as const;
  const [dot, label] = map[health.kind];
  const title =
    health.kind === 'not_ready'
      ? 'The routing engine is loading its geographic data; routes can be calculated once it is ready.'
      : health.kind === 'unreachable' ? `The API could not be reached (${health.message}).` : health.kind === 'ready' ? `Ocean graph: ${health.body.checks.graph_nodes ?? '?'} nodes` : '';
  return (
    <div className={`flex h-9 items-center gap-2 rounded-xl text-[12px] text-muted ${compact ? 'px-2' : 'glass px-3'}`} title={title} aria-live="polite">
      <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      <span className={compact ? 'sr-only' : ''}>{label}</span>
    </div>
  );
};
