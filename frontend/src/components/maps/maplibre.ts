import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

// MapLibre 6 loads its worker from a separate module next to the library file, which a bundler does not
// copy on its own. Ship it as a hashed same-origin asset and point MapLibre at it (CSP: script-src 'self').
maplibregl.setWorkerUrl(workerUrl);

export { maplibregl };
