import type { Candidate, MetaPassage } from '../types';
import { wrapLon, type TrackModel } from './geo';

export interface VoyageEvent {
  km: number;
  kind: 'depart' | 'enter' | 'leave' | 'waypoint' | 'arrive';
  text: string;
}

function inBbox(lon: number, lat: number, b: [number, number, number, number]) {
  const [minLon, minLat, maxLon, maxLat] = b;
  const L = wrapLon(lon);
  const inLon = minLon <= maxLon ? L >= minLon && L <= maxLon : L >= minLon || L <= maxLon;
  return inLon && lat >= minLat && lat <= maxLat;
}

/**
 * Derive the voyage's event timeline from real data only:
 * - passages: the candidate's `traversed_passages`, located along the geometry with the
 *   bounding boxes from GET /api/v1/meta;
 * - waypoints: leg boundaries from `candidate.legs` (scaled to the geometry's own length);
 * - departure / arrival at the route ends.
 */
export function buildVoyageEvents(
  c: Candidate, track: TrackModel, passages: MetaPassage[], originLabel: string, destLabel: string, stopLabels: string[],
): VoyageEvent[] {
  const ev: VoyageEvent[] = [{ km: 0, kind: 'depart', text: `Depart ${originLabel}` }];
  for (const p of c.traversed_passages) {
    const meta = passages.find((m) => m.id === p.id);
    if (!meta?.bbox) continue;
    let enter = -1;
    let leave = -1;
    for (let i = 0; i < track.pts.length; i++) {
      const inside = inBbox(track.pts[i][0], track.pts[i][1], meta.bbox);
      if (inside && enter < 0) enter = i;
      if (!inside && enter >= 0) {
        leave = i;
        break;
      }
    }
    if (enter < 0) continue;
    if (track.cum[enter] > 0) ev.push({ km: track.cum[enter], kind: 'enter', text: `Enter ${p.name}` });
    if (leave > 0) ev.push({ km: track.cum[leave], kind: 'leave', text: `Leave ${p.name}` });
  }
  const legSum = c.legs.reduce((s, l) => s + l.distance_km, 0);
  if (c.legs.length > 1 && legSum > 0) {
    let acc = 0;
    c.legs.slice(0, -1).forEach((l, i) => {
      acc += l.distance_km;
      ev.push({ km: (acc / legSum) * track.totalKm, kind: 'waypoint', text: `Reach stop ${i + 1}${stopLabels[i] ? `: ${stopLabels[i]}` : ''}` });
    });
  }
  ev.push({ km: track.totalKm, kind: 'arrive', text: `Arrive at ${destLabel}` });
  return ev.sort((a, b) => a.km - b.km);
}
