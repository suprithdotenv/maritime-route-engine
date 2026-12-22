// Wikimedia Commons geosearch (public API, no key; CORS via origin=*). Only the port's
// coordinates are sent — no user data.
export interface CommonsPhoto {
  pageId: number;
  title: string;
  thumbUrl: string;
  width: number;
  height: number;
  pageUrl: string;
  artist: string;
  license: string;
  licenseUrl?: string;
  description: string;
  lat: number | null;
  lon: number | null;
}

const stripHtml = (html: string | undefined): string => {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
};

interface ExtValue { value?: string }
interface CommonsPage {
  pageid: number;
  title: string;
  index?: number;
  coordinates?: { lat: number; lon: number }[];
  imageinfo?: {
    thumburl?: string;
    thumbwidth?: number;
    thumbheight?: number;
    descriptionurl?: string;
    extmetadata?: Record<string, ExtValue>;
  }[];
}

export async function fetchCommonsPhotos(lat: number, lon: number, radiusM = 10000, signal?: AbortSignal): Promise<CommonsPhoto[]> {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'geosearch',
    ggscoord: `${lat}|${lon}`,
    ggsradius: String(radiusM),
    ggslimit: '30',
    ggsnamespace: '6',
    prop: 'imageinfo|coordinates',
    iiprop: 'url|extmetadata|size',
    iiurlwidth: '640',
  });
  const res = await fetch(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, { signal });
  if (!res.ok) throw new Error(`Wikimedia Commons returned HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Wikimedia Commons: ${data.error.info ?? data.error.code}`);
  const pages: CommonsPage[] = Object.values(data?.query?.pages ?? {});
  return pages
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .flatMap((p) => {
      const ii = p.imageinfo?.[0];
      if (!ii?.thumburl) return [];
      const m = ii.extmetadata ?? {};
      const gLat = Number(m.GPSLatitude?.value);
      const gLon = Number(m.GPSLongitude?.value);
      const c = p.coordinates?.[0];
      return [{
        pageId: p.pageid,
        title: stripHtml(m.ObjectName?.value) || p.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
        thumbUrl: ii.thumburl,
        width: ii.thumbwidth ?? 640,
        height: ii.thumbheight ?? 480,
        pageUrl: ii.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
        artist: stripHtml(m.Artist?.value) || 'Unknown author',
        license: stripHtml(m.LicenseShortName?.value) || 'See file page',
        licenseUrl: m.LicenseUrl?.value,
        description: stripHtml(m.ImageDescription?.value),
        lat: c ? c.lat : Number.isFinite(gLat) ? gLat : null,
        lon: c ? c.lon : Number.isFinite(gLon) ? gLon : null,
      }];
    });
}
