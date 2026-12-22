import type { PortCategory } from '../types';

/** Display names for the catalogue's port categories (derived from World Port Index harbour use and facilities). */
export const CATEGORY_LABEL: Record<PortCategory, string> = {
  container: 'Container port',
  cargo: 'Cargo port',
  'energy-terminal': 'Oil / LNG terminal',
  naval: 'Naval facility',
  fishing: 'Fishing harbour',
  ferry: 'Ferry port',
  'river-port': 'River port',
  seaport: 'Seaport',
};

export const CATEGORY_HINT: Record<PortCategory, string> = {
  container: 'WPI lists container facilities',
  cargo: 'WPI lists cargo use or cargo wharves',
  'energy-terminal': 'Terminal with oil or LNG facilities in the WPI',
  naval: 'Military harbour use in the WPI, or a naval base on Wikidata',
  fishing: 'Fishing harbour use in the WPI',
  ferry: 'Ferry harbour use in the WPI',
  'river-port': 'River or canal harbour in the WPI, use not recorded',
  seaport: 'Seaport whose use the WPI does not record',
};

export const CATEGORY_COLOR: Record<PortCategory, string> = {
  container: '#2587B8',
  cargo: '#2E9C8A',
  'energy-terminal': '#C77A1E',
  naval: '#5B6B8C',
  fishing: '#3FA3C4',
  ferry: '#7A6FB5',
  'river-port': '#4B8F5A',
  seaport: '#7F93A0',
};

export const CATEGORIES = Object.keys(CATEGORY_LABEL) as PortCategory[];

export const categoryLabel = (c: string | null | undefined) => (c && c in CATEGORY_LABEL ? CATEGORY_LABEL[c as PortCategory] : 'Port');

/** Commons thumbnail for a file name (Special:FilePath redirects to the scaled file). */
export const commonsThumb = (file: string, width = 640) =>
  `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}?width=${width}`;
