import React from 'react';
import { ArrowLeft, CheckCircle2, XCircle } from 'lucide-react';
import type { MetaResponse } from '../../types';
import { NOT_FOR_NAVIGATION } from '../common/NoticePill';

interface Props {
  meta: MetaResponse | null;
  catalogueVersion: string | null;
  provenance: string | null;
  dataLimitations: string[];
  onBack: () => void;
}

/** Data provenance: port catalogue, passage registry and request limits (GET /api/v1/meta). */
export const AboutPanel: React.FC<Props> = ({ meta, catalogueVersion, provenance, dataLimitations, onBack }) => (
  <div className="space-y-4 p-4 text-sm text-gtext">
    <div className="flex items-center gap-2">
      <button type="button" onClick={onBack} className="flex h-9 w-9 items-center justify-center rounded-full text-gsub hover:bg-[#f1f3f4]" aria-label="Back"><ArrowLeft className="h-5 w-5" /></button>
      <h2 className="text-lg">About the data</h2>
    </div>
    <p className="rounded-lg bg-[#fef7e0] p-3 text-xs">{NOT_FOR_NAVIGATION}</p>
    {dataLimitations.length > 0 && (
      <ul className="list-disc space-y-1 pl-5 text-xs text-gsub">{dataLimitations.map((d, i) => <li key={i}>{d}</li>)}</ul>
    )}
    <section className="space-y-1">
      <h3 className="font-medium">Port catalogue {catalogueVersion}</h3>
      <p className="text-xs text-gsub">{provenance ?? 'Loading…'}</p>
    </section>
    {meta && (
      <>
        <section className="space-y-1">
          <h3 className="font-medium">Passage registry ({meta.passages.length})</h3>
          <ul className="space-y-1 text-xs">
            {meta.passages.map((p) => (
              <li key={p.id} className="flex gap-2">
                {p.supported ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ggreen" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d93025]" />}
                <span>{p.name}{p.note && <span className="block text-gsub">{p.note}</span>}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="space-y-1 text-xs text-gsub">
          <h3 className="text-sm font-medium text-gtext">Request limits</h3>
          <p>Up to {meta.limits.max_waypoints} stops, {meta.limits.max_alternatives} alternatives, refinement levels {meta.limits.refinement_levels.join('/')}, {meta.limits.route_rate_limit_per_minute} routing requests per minute.</p>
        </section>
      </>
    )}
    <section className="space-y-1 text-xs text-gsub">
      <h3 className="text-sm font-medium text-gtext">Map & imagery</h3>
      <p>Basemap © OpenStreetMap contributors (standard tile layer); satellite imagery © Esri and partners. Port View photos come from Wikimedia Commons under their individual licences, credited on each photo.</p>
    </section>
  </div>
);
