// Optional Mapillary street-level imagery adapter. Enabled only when VITE_MAPILLARY_TOKEN is set at
// build time; no token is ever hardcoded.
export const MAPILLARY_TOKEN: string = (import.meta.env.VITE_MAPILLARY_TOKEN as string | undefined)?.trim() ?? '';
export const mapillaryEnabled = MAPILLARY_TOKEN.length > 0;

export interface MapillaryImage {
  id: string;
  thumbUrl: string;
  lon: number;
  lat: number;
  capturedAt: string | null;
  isPano: boolean;
  viewerUrl: string;
}

interface Raw {
  id: string;
  thumb_1024_url?: string;
  computed_geometry?: { coordinates: [number, number] };
  captured_at?: number;
  is_pano?: boolean;
}

export async function fetchMapillaryImages(lat: number, lon: number, halfSizeDeg = 0.02, signal?: AbortSignal): Promise<MapillaryImage[]> {
  if (!mapillaryEnabled) return [];
  const bbox = [lon - halfSizeDeg, lat - halfSizeDeg, lon + halfSizeDeg, lat + halfSizeDeg].map((v) => v.toFixed(5)).join(',');
  const params = new URLSearchParams({
    access_token: MAPILLARY_TOKEN,
    fields: 'id,thumb_1024_url,computed_geometry,captured_at,is_pano',
    bbox,
    limit: '50',
  });
  const res = await fetch(`https://graph.mapillary.com/images?${params.toString()}`, { signal });
  if (!res.ok) throw new Error(`Mapillary returned HTTP ${res.status}`);
  const data = (await res.json()) as { data?: Raw[] };
  return (data.data ?? []).flatMap((r) =>
    r.thumb_1024_url && r.computed_geometry
      ? [{
          id: r.id,
          thumbUrl: r.thumb_1024_url,
          lon: r.computed_geometry.coordinates[0],
          lat: r.computed_geometry.coordinates[1],
          capturedAt: r.captured_at ? new Date(r.captured_at).toISOString() : null,
          isPano: !!r.is_pano,
          viewerUrl: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(r.id)}`,
        }]
      : [],
  );
}
