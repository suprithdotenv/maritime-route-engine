import L from 'leaflet';

export type BasemapId = 'map' | 'satellite';

export const BASEMAPS: Record<BasemapId, { label: string; create: () => L.Layer; thumb: string }> = {
  map: {
    label: 'Map',
    // OpenStreetMap standard tiles (no key). CARTO basemaps now answer "API key required".
    create: () =>
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }),
    thumb: 'https://tile.openstreetmap.org/3/5/3.png',
  },
  satellite: {
    label: 'Satellite',
    create: () =>
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxZoom: 19,
        attribution: 'Imagery &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
      }),
    thumb: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/3/3/5',
  },
};
