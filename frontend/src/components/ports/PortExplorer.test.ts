import { describe, expect, it } from 'vitest';
import { applyPortFilter, NO_FILTER } from './PortExplorer';
import type { PortIndexEntry } from '../../services/api';

const p = (id: string, country: string, category: string, region: string): PortIndexEntry =>
  ({ id, name: id, country, lon: 0, lat: 0, category, harbor_size: 'Large', region }) as PortIndexEntry;
const ports = [p('mumbai-port', 'India', 'cargo', 'Indian Ocean'), p('jnpa', 'India', 'container', 'Indian Ocean'), p('rotterdam', 'Netherlands', 'river-port', 'North Atlantic Ocean')];

describe('applyPortFilter', () => {
  it('returns everything without filters', () => expect(applyPortFilter(ports, NO_FILTER)).toHaveLength(3));
  it('filters by country, category and region together', () => {
    expect(applyPortFilter(ports, { ...NO_FILTER, country: 'India' }).map((x) => x.id)).toEqual(['mumbai-port', 'jnpa']);
    expect(applyPortFilter(ports, { category: 'container', region: 'Indian Ocean', country: 'India' }).map((x) => x.id)).toEqual(['jnpa']);
    expect(applyPortFilter(ports, { ...NO_FILTER, region: 'North Atlantic Ocean' }).map((x) => x.id)).toEqual(['rotterdam']);
  });
});
