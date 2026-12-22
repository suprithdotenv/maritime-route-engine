import type { StyleSpecification, LayerSpecification, ExpressionSpecification, Map as MlMap } from 'maplibre-gl';

/**
 * VoyageIQ map style: a dark nautical chart built on keyless, openly licensed sources.
 *
 *  - Vector basemap: OpenFreeMap (OpenMapTiles schema, OpenStreetMap data, no API key; https://openfreemap.org)
 *  - Land relief: Natural Earth II shaded relief (public domain), served by OpenFreeMap, zoom 0-6
 *  - Imagery: NASA GIBS "Blue Marble, Shaded Relief and Bathymetry" (NASA imagery, attribution requested), zoom 0-8
 *
 * Both base modes live in one style and are switched by visibility, so overlay layers (routes, zones)
 * survive a basemap change. Override the hosts with VITE_TILES_URL / VITE_GLYPHS_URL to self-host.
 */

export type BasemapId = 'chart' | 'imagery';

const OFM = 'https://tiles.openfreemap.org';
const TILEJSON = (import.meta.env.VITE_TILES_URL as string | undefined) || `${OFM}/planet`;
const GLYPHS = (import.meta.env.VITE_GLYPHS_URL as string | undefined) || `${OFM}/fonts/{fontstack}/{range}.pbf`;
const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg';

export const ATTRIBUTION = {
  osm: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  ne: '<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a>',
  nasa: 'Imagery: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a> Blue Marble',
};

export const PALETTE = {
  abyss: '#040a13',
  ocean: '#071a2c',
  land: '#121e2b',
  coast: '#2a5878',
  border: '#2c3d50',
  label: '#9fb2c6',
  water: '#5f93b5',
  accent: '#5ed3e6',
};

const NAME: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];

/** Layers belonging to each base mode (everything else is shared). */
export const CHART_LAYERS = ['land-relief', 'water', 'ice', 'landuse-urban'];
export const IMAGERY_LAYERS = ['imagery'];

const layers = (basemap: BasemapId): LayerSpecification[] => {
  const vis = (mode: BasemapId) => ({ visibility: (basemap === mode ? 'visible' : 'none') as 'visible' | 'none' });
  return [
    { id: 'background', type: 'background', paint: { 'background-color': PALETTE.land } },
    {
      id: 'land-relief', type: 'raster', source: 'relief', layout: vis('chart'),
      paint: { 'raster-opacity': 0.55, 'raster-saturation': -0.75, 'raster-brightness-max': 0.42, 'raster-contrast': 0.15 },
    },
    {
      id: 'imagery', type: 'raster', source: 'imagery', layout: vis('imagery'),
      paint: { 'raster-saturation': -0.15, 'raster-brightness-max': 0.88, 'raster-contrast': 0.05 },
    },
    {
      id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', layout: vis('chart'),
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: { 'fill-color': PALETTE.ocean, 'fill-antialias': false },
    },
    {
      id: 'ice', type: 'fill', source: 'omt', 'source-layer': 'landcover', maxzoom: 8, layout: vis('chart'),
      filter: ['in', ['get', 'subclass'], ['literal', ['ice_shelf', 'glacier']]],
      paint: { 'fill-color': '#1c2a38', 'fill-opacity': 0.8 },
    },
    {
      id: 'landuse-urban', type: 'fill', source: 'omt', 'source-layer': 'landuse', minzoom: 8, layout: vis('chart'),
      filter: ['in', ['get', 'class'], ['literal', ['residential', 'industrial', 'commercial']]],
      paint: { 'fill-color': '#1a2836', 'fill-opacity': 0.7 },
    },
    {
      id: 'coastline', type: 'line', source: 'omt', 'source-layer': 'water',
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: {
        'line-color': PALETTE.coast,
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 0, 0.55, 6, 0.8],
        'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.4, 8, 0.9, 14, 1.4],
      },
    },
    {
      id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 6,
      paint: { 'line-color': PALETTE.coast, 'line-opacity': 0.5, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.3, 14, 1.5] },
    },
    {
      id: 'pier', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12,
      filter: ['==', ['get', 'class'], 'pier'],
      paint: { 'line-color': '#3b4f63', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 16, 4] },
    },
    {
      id: 'roads-major', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 6,
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]],
      paint: { 'line-color': '#26384a', 'line-opacity': 0.8, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.4, 14, 2.5] },
    },
    {
      id: 'buildings', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14,
      paint: { 'fill-color': '#1f2e3d', 'fill-opacity': 0.8 },
    },
    {
      id: 'boundary-country', type: 'line', source: 'omt', 'source-layer': 'boundary',
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1], ['!', ['has', 'claimed_by']]],
      paint: {
        'line-color': basemap === 'imagery' ? 'rgba(230,240,250,0.35)' : PALETTE.border,
        'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.5, 8, 1.2],
      },
    },
    {
      id: 'water-name-point', type: 'symbol', source: 'omt', 'source-layer': 'water_name',
      filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
      layout: {
        'text-field': NAME, 'text-font': ['Noto Sans Italic'], 'text-max-width': 8, 'text-letter-spacing': 0.12,
        'text-size': ['interpolate', ['linear'], ['zoom'], 1, ['match', ['get', 'class'], 'ocean', 13, 10], 6, ['match', ['get', 'class'], 'ocean', 16, 13]],
      },
      paint: { 'text-color': PALETTE.water, 'text-halo-color': 'rgba(4,10,19,0.7)', 'text-halo-width': 1 },
    },
    {
      id: 'water-name-line', type: 'symbol', source: 'omt', 'source-layer': 'water_name',
      filter: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
      layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': ['Noto Sans Italic'], 'text-size': 11, 'text-letter-spacing': 0.1 },
      paint: { 'text-color': PALETTE.water, 'text-halo-color': 'rgba(4,10,19,0.7)', 'text-halo-width': 1 },
    },
    {
      id: 'place-country', type: 'symbol', source: 'omt', 'source-layer': 'place', maxzoom: 7,
      filter: ['==', ['get', 'class'], 'country'],
      layout: {
        'text-field': NAME, 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase', 'text-letter-spacing': 0.18,
        'text-max-width': 7, 'text-size': ['interpolate', ['linear'], ['zoom'], 1, 9, 4, 12, 6, 14],
      },
      paint: { 'text-color': '#7c90a5', 'text-halo-color': 'rgba(4,10,19,0.8)', 'text-halo-width': 1.2 },
    },
    {
      id: 'place-city', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 3.5,
      filter: ['in', ['get', 'class'], ['literal', ['city', 'town']]],
      layout: {
        'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-max-width': 8,
        'text-size': ['interpolate', ['linear'], ['zoom'], 4, ['match', ['get', 'class'], 'city', 11, 9], 10, ['match', ['get', 'class'], 'city', 15, 12]],
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: { 'text-color': PALETTE.label, 'text-halo-color': 'rgba(4,10,19,0.85)', 'text-halo-width': 1.2 },
    },
  ];
};

export function buildStyle(basemap: BasemapId = 'chart', projection: 'globe' | 'mercator' = 'globe'): StyleSpecification {
  return {
    version: 8,
    projection: { type: projection },
    glyphs: GLYPHS,
    sky: {
      'sky-color': '#071a33',
      'horizon-color': '#1d5c88',
      'fog-color': '#071a33',
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.7,
      'fog-ground-blend': 0.9,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 0.8, 7, 0],
    },
    sources: {
      omt: { type: 'vector', url: TILEJSON, attribution: ATTRIBUTION.osm },
      relief: { type: 'raster', tiles: [`${OFM}/natural_earth/ne2sr/{z}/{x}/{y}.png`], tileSize: 256, maxzoom: 6, attribution: ATTRIBUTION.ne },
      imagery: { type: 'raster', tiles: [GIBS], tileSize: 256, maxzoom: 8, attribution: ATTRIBUTION.nasa },
    },
    layers: layers(basemap),
  };
}

/** Switch base mode in place (keeps overlay sources and layers). */
export function applyBasemap(map: MlMap, basemap: BasemapId) {
  for (const id of CHART_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', basemap === 'chart' ? 'visible' : 'none');
  for (const id of IMAGERY_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', basemap === 'imagery' ? 'visible' : 'none');
  if (map.getLayer('boundary-country')) map.setPaintProperty('boundary-country', 'line-color', basemap === 'imagery' ? 'rgba(230,240,250,0.35)' : PALETTE.border);
  if (map.getLayer('coastline')) {
    map.setPaintProperty('coastline', 'line-opacity', (basemap === 'imagery' ? 0.25 : ['interpolate', ['linear'], ['zoom'], 0, 0.55, 6, 0.8]) as never);
  }
}

/** True when WebGL is available (MapLibre requires it). */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}
