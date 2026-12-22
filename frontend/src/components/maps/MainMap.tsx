import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import { BASEMAPS, type BasemapId } from './basemaps';
import { round4, wrapLon } from '../../lib/geo';
import type { LonLat } from '../../types';

interface Props {
  basemap: BasemapId;
  onReady: (map: L.Map | null) => void;
  /** Called for every map click (consumers decide by mode). */
  onClick: (c: LonLat) => void;
  onDoubleClick: () => void;
  crosshair: boolean;
  disableDoubleClickZoom: boolean;
}

/** Full-screen Leaflet map; overlay layers and controls are separate components that receive the map. */
export const MainMap: React.FC<Props> = ({ basemap, onReady, onClick, onDoubleClick, crosshair, disableDoubleClickZoom }) => {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseRef = useRef<L.Layer | null>(null);
  const cb = useRef({ onClick, onDoubleClick });
  useEffect(() => {
    cb.current = { onClick, onDoubleClick };
  });

  useEffect(() => {
    if (!el.current || mapRef.current) return;
    const map = L.map(el.current, {
      center: [22, 60],
      zoom: 3,
      minZoom: 2,
      maxZoom: 19,
      zoomControl: false,
      worldCopyJump: true,
      attributionControl: true,
    });
    map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
    L.control.scale({ position: 'bottomright', metric: true, imperial: true, maxWidth: 110 }).addTo(map);
    map.on('click', (e: L.LeafletMouseEvent) => cb.current.onClick({ lon: round4(wrapLon(e.latlng.lng)), lat: round4(e.latlng.lat) }));
    map.on('dblclick', () => cb.current.onDoubleClick());
    mapRef.current = map;
    onReady(map);
    return () => {
      onReady(null);
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseRef.current) map.removeLayer(baseRef.current);
    const layer = BASEMAPS[basemap].create();
    layer.addTo(map);
    (layer as L.TileLayer).bringToBack?.();
    baseRef.current = layer;
  }, [basemap]);

  useEffect(() => {
    if (el.current) el.current.style.cursor = crosshair ? 'crosshair' : '';
    const map = mapRef.current;
    if (!map) return;
    if (disableDoubleClickZoom) map.doubleClickZoom.disable();
    else map.doubleClickZoom.enable();
  }, [crosshair, disableDoubleClickZoom]);

  return <div ref={el} className="absolute inset-0 z-0" />;
};
