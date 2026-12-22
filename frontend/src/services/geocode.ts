/**
 * Optional place search (OpenStreetMap data via a Photon geocoder; https://photon.komoot.io by default).
 * Typed queries are sent to that service, so it can be switched off or self-hosted:
 *   VITE_GEOCODER_URL=""                       -> disabled (catalogue ports and coordinates only)
 *   VITE_GEOCODER_URL="https://photon.example" -> self-hosted Photon
 */
const RAW = import.meta.env.VITE_GEOCODER_URL as string | undefined;
export const GEOCODER_URL = (RAW === undefined ? 'https://photon.komoot.io' : RAW).replace(/\/$/, '');
export const geocoderEnabled = GEOCODER_URL !== '';

export interface Place {
  id: string;
  name: string;
  detail: string;
  lon: number;
  lat: number;
}

const SKIP_KEYS = new Set(['highway', 'building', 'amenity', 'shop', 'office', 'railway', 'tourism', 'leisure', 'craft', 'healthcare']);

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: { osm_id?: number; osm_type?: string; osm_key?: string; osm_value?: string; name?: string; country?: string; state?: string; type?: string };
}

export async function searchPlaces(q: string, signal?: AbortSignal): Promise<Place[]> {
  if (!geocoderEnabled || q.trim().length < 3) return [];
  const url = `${GEOCODER_URL}/api/?q=${encodeURIComponent(q.trim())}&limit=10&lang=en`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Place search failed (HTTP ${res.status})`);
  const body = (await res.json()) as { features?: PhotonFeature[] };
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const f of body.features ?? []) {
    const p = f.properties;
    if (!p.name || (p.osm_key && SKIP_KEYS.has(p.osm_key))) continue;
    const [lon, lat] = f.geometry.coordinates;
    const key = `${p.name}|${lon.toFixed(2)}|${lat.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const kind = (p.osm_value ?? p.type ?? '').replace(/_/g, ' ');
    out.push({
      id: `${p.osm_type ?? ''}${p.osm_id ?? key}`,
      name: p.name,
      detail: [kind && kind[0].toUpperCase() + kind.slice(1), p.state, p.country].filter(Boolean).join(' · '),
      lon,
      lat,
    });
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Parse typed coordinates: "51.95, 4.05" (lat, lon), "51.95N 4.05E", "4.05E 51.95N", "-33.9 18.44".
 * Plain numbers are read as latitude, longitude (the common order). Returns null if not coordinates.
 */
export function parseCoordinates(text: string): { lon: number; lat: number } | null {
  const t = text.trim().toUpperCase().replace(/°/g, ' ');
  const re = /(-?\d+(?:\.\d+)?)\s*([NSEW])?/g;
  const parts: { v: number; h?: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) parts.push({ v: Number(m[1]), h: m[2] });
  if (parts.length !== 2 || /[^-\d.\sNSEW,;]/.test(t)) return null;
  let lat: number | null = null;
  let lon: number | null = null;
  for (const p of parts) {
    if (p.h === 'N' || p.h === 'S') lat = p.h === 'S' ? -Math.abs(p.v) : Math.abs(p.v);
    else if (p.h === 'E' || p.h === 'W') lon = p.h === 'W' ? -Math.abs(p.v) : Math.abs(p.v);
  }
  if (lat === null && lon === null) [lat, lon] = [parts[0].v, parts[1].v];
  else if (lat === null) lat = parts.find((p) => !p.h)?.v ?? null;
  else if (lon === null) lon = parts.find((p) => !p.h)?.v ?? null;
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lon: Math.round(lon * 1e5) / 1e5, lat: Math.round(lat * 1e5) / 1e5 };
}
