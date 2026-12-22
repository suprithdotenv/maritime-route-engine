import type { StyleSpecification, LayerSpecification, ExpressionSpecification, Map as MlMap } from 'maplibre-gl';

/**
 * VoyageIQ map style: a bright nautical chart and a satellite mode, built on keyless sources.
 *
 *  - Vector basemap: OpenFreeMap (OpenMapTiles schema, OpenStreetMap data, no API key; https://openfreemap.org)
 *  - Land relief: Natural Earth II shaded relief (public domain), served by OpenFreeMap, zoom 0-6
 *  - Globe-scale imagery: NASA GIBS "Blue Marble, Shaded Relief and Bathymetry" (zoom 0-8)
 *  - Port-scale imagery: Esri World Imagery (attribution required; see docs/DEPLOYMENT.md for its terms), from zoom 6
 *  - Elevation (3D terrain): Terrain Tiles on AWS Open Data (Mapzen terrarium encoding, no key)
 *  - 3D buildings: OpenStreetMap building footprints from the vector tiles; heights are OSM tags or estimates
 *
 * Both base modes live in one style and are switched by visibility, so overlay layers (routes, zones)
 * survive a basemap change. Override the hosts with VITE_TILES_URL / VITE_GLYPHS_URL / VITE_IMAGERY_URL.
 */

export type BasemapId = 'chart' | 'imagery';

const OFM = 'https://tiles.openfreemap.org';
const TILEJSON = (import.meta.env.VITE_TILES_URL as string | undefined) || `${OFM}/planet`;
const GLYPHS = (import.meta.env.VITE_GLYPHS_URL as string | undefined) || `${OFM}/fonts/{fontstack}/{range}.pbf`;
const GIBS = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg';
const ESRI = (import.meta.env.VITE_IMAGERY_URL as string | undefined)
  || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const DEM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

export const ATTRIBUTION = {
  osm: '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  ne: '<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a>',
  nasa: 'Imagery: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noopener">NASA GIBS</a> Blue Marble',
  esri: 'Imagery: <a href="https://www.esri.com/" target="_blank" rel="noopener">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
  dem: 'Elevation: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Terrain Tiles</a> (Mapzen, AWS Open Data)',
};

export const PALETTE = {
  page: '#FAFCFA',
  ocean: '#A9D6EC',
  oceanDeep: '#8CC5E0',
  land: '#F3F0E8',
  coast: '#5FA8CB',
  border: '#B9A992',
  label: '#173B50',
  labelSoft: '#4A6475',
  water: '#1F6E96',
  accent: '#2587B8',
  foam: '#BFE9DC',
};

const NAME: ExpressionSpecification = ['coalesce', ['get', 'name:en'], ['get', 'name_en'], ['get', 'name']];

/** Layers belonging to each base mode (everything else is shared). */
export const CHART_LAYERS = ['land-relief', 'water', 'ice', 'landuse-urban', 'buildings'];
export const IMAGERY_LAYERS = ['imagery', 'imagery-hires'];
/** Labels whose colours change between modes. */
const LABEL_LAYERS = ['water-name-point', 'water-name-line', 'place-country', 'place-city', 'place-town'];

const labelPaint = (basemap: BasemapId, strong = false) => basemap === 'imagery'
  ? { 'text-color': '#FFFFFF', 'text-halo-color': 'rgba(13,38,54,0.82)', 'text-halo-width': strong ? 1.6 : 1.3 }
  : { 'text-color': strong ? PALETTE.label : PALETTE.labelSoft, 'text-halo-color': 'rgba(255,255,255,0.92)', 'text-halo-width': 1.4 };

const layers = (basemap: BasemapId): LayerSpecification[] => {
  const vis = (mode: BasemapId) => ({ visibility: (basemap === mode ? 'visible' : 'none') as 'visible' | 'none' });
  return [
    { id: 'background', type: 'background', paint: { 'background-color': PALETTE.land } },
    {
      id: 'land-relief', type: 'raster', source: 'relief', layout: vis('chart'),
      paint: { 'raster-opacity': 0.5, 'raster-saturation': -0.55, 'raster-brightness-min': 0.62, 'raster-contrast': -0.05 },
    },
    {
      id: 'imagery', type: 'raster', source: 'imagery', layout: vis('imagery'),
      paint: {
        'raster-saturation': 0.08, 'raster-brightness-min': 0.04, 'raster-contrast': 0.06,
        // Hand over to the sharper Esri imagery between zoom 6 and 7.
        'raster-opacity': ['interpolate', ['linear'], ['zoom'], 6, 1, 7.2, 0],
      },
    },
    {
      id: 'imagery-hires', type: 'raster', source: 'imagery-hires', minzoom: 5.5, layout: vis('imagery'),
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5.5, 0, 6.8, 1], 'raster-contrast': 0.04 },
    },
    {
      id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', layout: vis('chart'),
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: {
        'fill-color': ['interpolate', ['linear'], ['zoom'], 0, PALETTE.oceanDeep, 6, PALETTE.ocean, 12, '#B8DEEF'],
        'fill-antialias': false,
      },
    },
    {
      id: 'ice', type: 'fill', source: 'omt', 'source-layer': 'landcover', maxzoom: 8, layout: vis('chart'),
      filter: ['in', ['get', 'subclass'], ['literal', ['ice_shelf', 'glacier']]],
      paint: { 'fill-color': '#FFFFFF', 'fill-opacity': 0.85 },
    },
    {
      id: 'landuse-urban', type: 'fill', source: 'omt', 'source-layer': 'landuse', minzoom: 8, layout: vis('chart'),
      filter: ['in', ['get', 'class'], ['literal', ['residential', 'industrial', 'commercial']]],
      paint: { 'fill-color': ['match', ['get', 'class'], 'industrial', '#E6E2DA', '#ECE8E0'], 'fill-opacity': 0.9 },
    },
    {
      id: 'coastline', type: 'line', source: 'omt', 'source-layer': 'water',
      filter: ['!=', ['get', 'brunnel'], 'tunnel'],
      paint: {
        'line-color': basemap === 'imagery' ? 'rgba(255,255,255,0.5)' : PALETTE.coast,
        'line-opacity': basemap === 'imagery' ? 0.0 : ['interpolate', ['linear'], ['zoom'], 0, 0.5, 6, 0.75],
        'line-width': ['interpolate', ['linear'], ['zoom'], 0, 0.4, 8, 0.8, 14, 1.2],
      },
    },
    {
      id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', minzoom: 6,
      paint: { 'line-color': PALETTE.coast, 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.3, 14, 1.5] },
    },
    {
      id: 'pier', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 12,
      filter: ['==', ['get', 'class'], 'pier'],
      paint: { 'line-color': basemap === 'imagery' ? 'rgba(255,255,255,0.7)' : '#9AA7B1', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 1, 16, 4] },
    },
    {
      id: 'roads-major', type: 'line', source: 'omt', 'source-layer': 'transportation', minzoom: 6,
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary']]],
      paint: {
        'line-color': basemap === 'imagery' ? 'rgba(255,240,200,0.55)' : '#FFFFFF',
        'line-opacity': 0.9, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.5, 14, 3],
      },
    },
    {
      id: 'buildings', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14, layout: vis('chart'),
      paint: { 'fill-color': '#DCD6CC', 'fill-opacity': 0.9 },
    },
    {
      // Extruded OpenStreetMap footprints; hidden until 3D is switched on (setPortScene3D).
      id: 'buildings-3d', type: 'fill-extrusion', source: 'omt', 'source-layer': 'building', minzoom: 13.5,
      layout: { visibility: 'none' },
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 6], 0, '#E9E4DA', 40, '#D7DEE4', 120, '#BFD0DC'],
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 6],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.88,
      },
    },
    {
      id: 'boundary-country', type: 'line', source: 'omt', 'source-layer': 'boundary',
      filter: ['all', ['==', ['get', 'admin_level'], 2], ['!=', ['get', 'maritime'], 1], ['!', ['has', 'claimed_by']]],
      paint: {
        'line-color': basemap === 'imagery' ? 'rgba(255,255,255,0.55)' : PALETTE.border,
        'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 8, 1.4],
        'line-dasharray': [3, 2],
      },
    },
    {
      id: 'water-name-point', type: 'symbol', source: 'omt', 'source-layer': 'water_name',
      filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false],
      layout: {
        'text-field': NAME, 'text-font': ['Noto Sans Italic'], 'text-max-width': 8, 'text-letter-spacing': 0.12,
        'text-size': ['interpolate', ['linear'], ['zoom'], 1, ['match', ['get', 'class'], 'ocean', 13, 10], 6, ['match', ['get', 'class'], 'ocean', 16, 13]],
      },
      paint: basemap === 'imagery'
        ? { 'text-color': '#E3F4FB', 'text-halo-color': 'rgba(13,38,54,0.6)', 'text-halo-width': 1 }
        : { 'text-color': PALETTE.water, 'text-halo-color': 'rgba(255,255,255,0.7)', 'text-halo-width': 1 },
    },
    {
      id: 'water-name-line', type: 'symbol', source: 'omt', 'source-layer': 'water_name',
      filter: ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
      layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': ['Noto Sans Italic'], 'text-size': 11, 'text-letter-spacing': 0.1 },
      paint: basemap === 'imagery'
        ? { 'text-color': '#E3F4FB', 'text-halo-color': 'rgba(13,38,54,0.6)', 'text-halo-width': 1 }
        : { 'text-color': PALETTE.water, 'text-halo-color': 'rgba(255,255,255,0.7)', 'text-halo-width': 1 },
    },
    {
      id: 'place-country', type: 'symbol', source: 'omt', 'source-layer': 'place', maxzoom: 8,
      filter: ['==', ['get', 'class'], 'country'],
      layout: {
        'text-field': NAME, 'text-font': ['Noto Sans Bold'], 'text-transform': 'uppercase', 'text-letter-spacing': 0.14,
        'text-max-width': 7, 'text-size': ['interpolate', ['linear'], ['zoom'], 1, 10, 3, 13, 5, 16, 7, 18],
        'symbol-sort-key': ['coalesce', ['get', 'rank'], 9],
      },
      paint: labelPaint(basemap, true),
    },
    {
      id: 'place-city', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 3.5,
      filter: ['==', ['get', 'class'], 'city'],
      layout: {
        'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-max-width': 8,
        'text-size': ['interpolate', ['linear'], ['zoom'], 4, 11, 10, 16],
        'symbol-sort-key': ['get', 'rank'],
      },
      paint: labelPaint(basemap),
    },
    {
      id: 'place-town', type: 'symbol', source: 'omt', 'source-layer': 'place', minzoom: 8,
      filter: ['in', ['get', 'class'], ['literal', ['town', 'suburb']]],
      layout: { 'text-field': NAME, 'text-font': ['Noto Sans Regular'], 'text-max-width': 8, 'text-size': ['interpolate', ['linear'], ['zoom'], 8, 10, 14, 13] },
      paint: labelPaint(basemap),
    },
  ];
};

export function buildStyle(basemap: BasemapId = 'chart', projection: 'globe' | 'mercator' = 'globe'): StyleSpecification {
  return {
    version: 8,
    projection: { type: projection },
    glyphs: GLYPHS,
    sky: {
      // Daylight atmosphere: a soft blue rim on a bright page.
      'sky-color': '#BFE4F5',
      'horizon-color': '#FFFFFF',
      'fog-color': '#E7F4FA',
      'sky-horizon-blend': 0.5,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.85,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 0.75, 7, 0],
    },
    sources: {
      omt: { type: 'vector', url: TILEJSON, attribution: ATTRIBUTION.osm },
      relief: { type: 'raster', tiles: [`${OFM}/natural_earth/ne2sr/{z}/{x}/{y}.png`], tileSize: 256, maxzoom: 6, attribution: ATTRIBUTION.ne },
      imagery: { type: 'raster', tiles: [GIBS], tileSize: 256, maxzoom: 8, attribution: ATTRIBUTION.nasa },
      'imagery-hires': { type: 'raster', tiles: [ESRI], tileSize: 256, minzoom: 5, maxzoom: 18, attribution: ATTRIBUTION.esri },
      dem: { type: 'raster-dem', tiles: [DEM], tileSize: 256, maxzoom: 14, encoding: 'terrarium', attribution: ATTRIBUTION.dem },
    },
    layers: layers(basemap),
  };
}

/** Switch base mode in place (keeps overlay sources and layers). */
export function applyBasemap(map: MlMap, basemap: BasemapId) {
  for (const id of CHART_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', basemap === 'chart' ? 'visible' : 'none');
  for (const id of IMAGERY_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', basemap === 'imagery' ? 'visible' : 'none');
  const fresh = layers(basemap);
  for (const id of [...LABEL_LAYERS, 'boundary-country', 'coastline', 'pier', 'roads-major']) {
    const spec = fresh.find((l) => l.id === id);
    if (!spec || !map.getLayer(id) || !('paint' in spec) || !spec.paint) continue;
    for (const [k, v] of Object.entries(spec.paint)) map.setPaintProperty(id, k as never, v as never);
  }
}

/** Terrain and extruded OSM buildings for the port scene; off restores the flat map. */
export function setPortScene3D(map: MlMap, on: boolean) {
  if (map.getLayer('buildings-3d')) map.setLayoutProperty('buildings-3d', 'visibility', on ? 'visible' : 'none');
  if (map.getLayer('buildings')) map.setLayoutProperty('buildings', 'visibility', on ? 'none' : (map.getLayoutProperty('water', 'visibility') === 'none' ? 'none' : 'visible'));
  try {
    map.setTerrain(on ? { source: 'dem', exaggeration: 1.2 } : null);
  } catch {
    // Terrain is unsupported in globe projection on some versions: buildings still extrude.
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
