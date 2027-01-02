import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { buildStyle } from '../../components/maps/style';

const KEEP = new Set(['omt']);
const TEXT = (color: string) => ({ 'text-color': color, 'text-halo-color': 'rgba(7,20,33,0.9)', 'text-halo-width': 1.3 });

/** Paint overrides by layer id; layers of the shared style that are not listed are dropped. */
const PAINT: Record<string, Record<string, unknown>> = {
  background: { 'background-color': '#1B2F41' },
  water: { 'fill-color': ['interpolate', ['linear'], ['zoom'], 0, '#0A1D2F', 8, '#0C2338'], 'fill-antialias': false },
  ice: { 'fill-color': '#2A4156', 'fill-opacity': 0.8 },
  coastline: { 'line-color': '#4A6C88', 'line-opacity': 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.5, 8, 0.9, 14, 1.2] },
  waterway: { 'line-color': '#27475F', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.3, 14, 1.5] },
  pier: { 'line-color': '#4A6C88', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 16, 4] },
  'roads-major': { 'line-color': '#2C455B', 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.5, 14, 3] },
  'boundary-country': { 'line-color': '#45627A', 'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 8, 1.2], 'line-dasharray': [3, 2] },
  'water-name-point': TEXT('#7FA3BE'),
  'water-name-line': TEXT('#7FA3BE'),
  'place-country': TEXT('#8FA6B8'),
  'place-city': TEXT('#B4C6D3'),
  'place-town': TEXT('#9DB2C1'),
};

/** The shared nautical style (same sources, filters and labels) repainted for the dark workspace, flat and without imagery. */
export function buildDarkStyle(): StyleSpecification {
  const base = buildStyle('chart', 'mercator');
  const { sky: _sky, ...rest } = base;
  return {
    ...rest,
    sources: Object.fromEntries(Object.entries(base.sources).filter(([id]) => KEEP.has(id))),
    layers: base.layers.filter((l) => l.id in PAINT).map((l) => ({ ...l, paint: PAINT[l.id] }) as LayerSpecification),
  };
}
