// Optional Mapillary street-level imagery adapter. Enabled only when VITE_MAPILLARY_TOKEN is set at build time
// (a free client token from https://www.mapillary.com/dashboard/developers); no token is ever hardcoded.
// Coverage is checked with the Graph API around the port position; the interactive viewer is Mapillary's own
// embed, so panning, zooming and moving between connected images work as on mapillary.com.
export const MAPILLARY_TOKEN: string = (import.meta.env.VITE_MAPILLARY_TOKEN as string | undefined)?.trim() ?? '';
export const mapillaryEnabled = MAPILLARY_TOKEN.length > 0;

export interface MapillaryImage {
  id: string;
  thumbUrl: string;
  lon: number;
  lat: number;
  capturedAt: string | null;
  isPano: boolean;
  creator: string | null;
  distanceM: number;
  viewerUrl: string;
  embedUrl: string;
}

interface Raw {
  id: string;
  thumb_1024_url?: string;
  computed_geometry?: { coordinates: [number, number] };
  captured_at?: number;
  is_pano?: boolean;
  creator?: { username?: string };
}

const distM = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const k = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * k) / 2) ** 2 + Math.cos(lat1 * k) * Math.cos(lat2 * k) * Math.sin(((lon2 - lon1) * k) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(a));
};

/** Street-level images within ~halfSizeDeg of the point, nearest first (360° panoramas preferred at equal distance). */
export async function fetchMapillaryImages(lat: number, lon: number, halfSizeDeg = 0.015, signal?: AbortSignal): Promise<MapillaryImage[]> {
  if (!mapillaryEnabled) return [];
  const bbox = [lon - halfSizeDeg, lat - halfSizeDeg, lon + halfSizeDeg, lat + halfSizeDeg].map((v) => v.toFixed(5)).join(',');
  const params = new URLSearchParams({
    access_token: MAPILLARY_TOKEN,
    fields: 'id,thumb_1024_url,computed_geometry,captured_at,is_pano,creator',
    bbox,
    limit: '100',
  });
  const res = await fetch(`https://graph.mapillary.com/images?${params.toString()}`, { signal });
  if (!res.ok) throw new Error(`Mapillary returned HTTP ${res.status}`);
  const data = (await res.json()) as { data?: Raw[] };
  return (data.data ?? [])
    .flatMap((r) => {
      if (!r.thumb_1024_url || !r.computed_geometry) return [];
      const [ilon, ilat] = r.computed_geometry.coordinates;
      return [{
        id: r.id,
        thumbUrl: r.thumb_1024_url,
        lon: ilon,
        lat: ilat,
        capturedAt: r.captured_at ? new Date(r.captured_at).toISOString() : null,
        isPano: !!r.is_pano,
        creator: r.creator?.username ?? null,
        distanceM: distM(lat, lon, ilat, ilon),
        viewerUrl: `https://www.mapillary.com/app/?pKey=${encodeURIComponent(r.id)}`,
        embedUrl: `https://www.mapillary.com/embed?image_key=${encodeURIComponent(r.id)}&style=photo`,
      }];
    })
    .sort((a, b) => a.distanceM - b.distanceM || Number(b.isPano) - Number(a.isPano));
}
