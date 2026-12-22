import React, { useState } from 'react';
import type L from 'leaflet';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import { BASEMAPS, type BasemapId } from './basemaps';

interface Props {
  map: L.Map | null;
  basemap: BasemapId;
  onBasemap: (b: BasemapId) => void;
  onRecenter: () => void;
  bottomOffset?: number;
}

/** Google-style map controls: zoom +/- and recenter (bottom-right), layer thumbnail (bottom-left). */
export const MapControls: React.FC<Props> = ({ map, basemap, onBasemap, onRecenter, bottomOffset = 0 }) => {
  const [hover, setHover] = useState(false);
  const other: BasemapId = basemap === 'map' ? 'satellite' : 'map';
  return (
    <>
      <div className="pointer-events-none absolute right-3 z-[400] flex flex-col items-end gap-2" style={{ bottom: 44 + bottomOffset }}>
        <button
          type="button"
          onClick={onRecenter}
          className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full bg-white text-gsub shadow-md hover:text-gtext"
          title="Recenter on route / selection"
          aria-label="Recenter"
        >
          <LocateFixed className="h-5 w-5" />
        </button>
        <div className="pointer-events-auto flex flex-col overflow-hidden rounded-lg bg-white shadow-md">
          <button type="button" onClick={() => map?.zoomIn()} className="flex h-10 w-10 items-center justify-center text-gsub hover:bg-gray-100 hover:text-gtext" aria-label="Zoom in" title="Zoom in">
            <Plus className="h-5 w-5" />
          </button>
          <div className="mx-2 h-px bg-gray-200" />
          <button type="button" onClick={() => map?.zoomOut()} className="flex h-10 w-10 items-center justify-center text-gsub hover:bg-gray-100 hover:text-gtext" aria-label="Zoom out" title="Zoom out">
            <Minus className="h-5 w-5" />
          </button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onBasemap(other)}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        className="absolute left-3 z-[400] h-[74px] w-[74px] overflow-hidden rounded-lg border-2 border-white bg-gray-200 shadow-md transition-transform hover:scale-105"
        style={{ bottom: 24 + bottomOffset }}
        title={`Switch to ${BASEMAPS[other].label}`}
        aria-label={`Switch basemap to ${BASEMAPS[other].label}`}
      >
        <img src={BASEMAPS[other].thumb} alt="" className="h-full w-full object-cover" draggable={false} />
        <span className={`absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 py-1 text-[11px] font-medium ${other === 'satellite' ? 'bg-gradient-to-t from-black/70 text-white' : 'bg-gradient-to-t from-white/90 text-gtext'}`}>
          {hover ? 'Layers' : BASEMAPS[other].label}
        </span>
      </button>
    </>
  );
};
