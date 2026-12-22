import React from 'react';
import { Globe2, Layers, Map as MapIcon, Minus, Plus, Scan } from 'lucide-react';
import type { BasemapId } from './style';
import type { ProjectionId } from './MainMap';
import type { MapInstance } from './overlay';

interface Props {
  map: MapInstance | null;
  basemap: BasemapId;
  onBasemap: (b: BasemapId) => void;
  projection: ProjectionId;
  onProjection: (p: ProjectionId) => void;
  onRecenter: () => void;
  recenterLabel: string;
  className?: string;
  style?: React.CSSProperties;
}

const btn = 'flex h-10 w-10 items-center justify-center text-muted transition-colors hover:bg-white/[0.06] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70';

/** Map controls: zoom, fit, projection (globe / flat) and base layer (chart / relief imagery). */
export const MapControls: React.FC<Props> = ({ map, basemap, onBasemap, projection, onProjection, onRecenter, recenterLabel, className = '', style }) => (
  <div className={`pointer-events-none flex flex-col items-end gap-2 ${className}`} style={style}>
    <div className="glass pointer-events-auto flex flex-col overflow-hidden rounded-xl">
      <button type="button" onClick={() => map?.zoomIn()} className={btn} aria-label="Zoom in" title="Zoom in"><Plus className="h-[18px] w-[18px]" /></button>
      <div className="mx-2 h-px bg-line" />
      <button type="button" onClick={() => map?.zoomOut()} className={btn} aria-label="Zoom out" title="Zoom out"><Minus className="h-[18px] w-[18px]" /></button>
    </div>
    <div className="glass pointer-events-auto flex flex-col overflow-hidden rounded-xl">
      <button type="button" onClick={onRecenter} className={btn} aria-label={recenterLabel} title={recenterLabel}><Scan className="h-[18px] w-[18px]" /></button>
      <div className="mx-2 h-px bg-line" />
      <button
        type="button"
        onClick={() => onProjection(projection === 'globe' ? 'mercator' : 'globe')}
        className={btn}
        aria-label={projection === 'globe' ? 'Switch to flat map' : 'Switch to globe'}
        title={projection === 'globe' ? 'Flat map (Mercator)' : 'Globe'}
      >
        {projection === 'globe' ? <MapIcon className="h-[18px] w-[18px]" /> : <Globe2 className="h-[18px] w-[18px]" />}
      </button>
      <div className="mx-2 h-px bg-line" />
      <button
        type="button"
        onClick={() => onBasemap(basemap === 'chart' ? 'imagery' : 'chart')}
        className={`${btn} ${basemap === 'imagery' ? 'text-accent' : ''}`}
        aria-pressed={basemap === 'imagery'}
        aria-label={basemap === 'chart' ? 'Show relief and bathymetry imagery' : 'Show chart base map'}
        title={basemap === 'chart' ? 'Relief & bathymetry (NASA Blue Marble)' : 'Chart'}
      >
        <Layers className="h-[18px] w-[18px]" />
      </button>
    </div>
  </div>
);
