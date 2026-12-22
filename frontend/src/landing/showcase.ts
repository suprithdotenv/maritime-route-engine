import showcase from '../data/showcase-routes.json';
import type { Position } from '../types';

export interface ShowcaseRoute {
  from: string;
  to: string;
  distance_nm: number;
  passages: string[];
  coordinates: Position[];
}

/** Real routes computed by the VoyageIQ engine (scripts/showcase_routes.py), used on the landing page. */
export const SHOWCASE = showcase as { note: string; generated: string; routes: ShowcaseRoute[] };
