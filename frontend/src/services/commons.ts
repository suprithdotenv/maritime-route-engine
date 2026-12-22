// Wikimedia Commons photos of a port (public API, no key; CORS via origin=*).
//
// Photos are tied to the port's Wikidata entity, never to its surroundings: the entity's image (P18) and the files
// in the entity's Commons category (P373), both stored in the port catalogue. A radius search around the port's
// coordinates is deliberately not used: in Mumbai it returned the Chhatrapati Shivaji Terminus railway station,
// ~1 km from the docks. Only the file or category name is sent, no user data.
import type { Port } from '../types';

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
  date: string | null;
  /** 'entity-image': the Wikidata item's own image; 'category': a file in the port's Commons category. */
  source: 'entity-image' | 'category';
  /** Checked by hand to show this port (only ever true for the entity image of reviewed ports). */
  reviewed: boolean;
}

const stripHtml = (html: string | undefined): string => {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // Some Commons metadata carries JavaScript-escaped characters (%u9648); decode them.
  return (doc.body.textContent ?? '').replace(/%u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\s+/g, ' ').trim();
};

interface ExtValue { value?: string }
interface CommonsPage {
  pageid: number;
  title: string;
  imageinfo?: {
    thumburl?: string;
    thumbwidth?: number;
    thumbheight?: number;
    descriptionurl?: string;
    mime?: string;
    extmetadata?: Record<string, ExtValue>;
  }[];
}

async function queryFiles(params: Record<string, string>, signal?: AbortSignal): Promise<CommonsPage[]> {
  const sp = new URLSearchParams({
    action: 'query', format: 'json', origin: '*', prop: 'imageinfo', iiprop: 'url|extmetadata|size|mime', iiurlwidth: '960', ...params,
  });
  const res = await fetch(`https://commons.wikimedia.org/w/api.php?${sp.toString()}`, { signal });
  if (!res.ok) throw new Error(`Wikimedia Commons returned HTTP ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(`Wikimedia Commons: ${data.error.info ?? data.error.code}`);
  return Object.values(data?.query?.pages ?? {}) as CommonsPage[];
}

function toPhoto(p: CommonsPage, source: CommonsPhoto['source'], reviewed: boolean): CommonsPhoto | null {
  const ii = p.imageinfo?.[0];
  if (!ii?.thumburl || (ii.mime && !ii.mime.startsWith('image/'))) return null;
  const m = ii.extmetadata ?? {};
  return {
    pageId: p.pageid,
    title: stripHtml(m.ObjectName?.value) || p.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, ''),
    thumbUrl: ii.thumburl,
    width: ii.thumbwidth ?? 960,
    height: ii.thumbheight ?? 640,
    pageUrl: ii.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title)}`,
    artist: stripHtml(m.Artist?.value) || 'Unknown author',
    license: stripHtml(m.LicenseShortName?.value) || 'See file page',
    licenseUrl: m.LicenseUrl?.value,
    description: stripHtml(m.ImageDescription?.value),
    date: stripHtml(m.DateTimeOriginal?.value) || null,
    source,
    reviewed,
  };
}

/** The port entity's own image first, then up to `limit` files from its Commons category. */
export async function fetchPortPhotos(port: Port, limit = 24, signal?: AbortSignal): Promise<CommonsPhoto[]> {
  const out: CommonsPhoto[] = [];
  const seen = new Set<number>();
  const jobs: Promise<void>[] = [];
  if (port.image) {
    jobs.push(queryFiles({ titles: `File:${port.image}` }, signal).then((pages) => {
      for (const p of pages) {
        const ph = toPhoto(p, 'entity-image', !!port.image_reviewed);
        if (ph) out.unshift(ph);
      }
    }));
  }
  if (port.commons_category) {
    jobs.push(queryFiles({
      generator: 'categorymembers', gcmtitle: `Category:${port.commons_category}`, gcmtype: 'file', gcmlimit: String(limit),
    }, signal).then((pages) => {
      for (const p of pages) {
        const ph = toPhoto(p, 'category', false);
        if (ph) out.push(ph);
      }
    }));
  }
  await Promise.all(jobs);
  return out.filter((p) => (seen.has(p.pageId) ? false : (seen.add(p.pageId), true)));
}
