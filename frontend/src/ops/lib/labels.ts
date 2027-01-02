import type { Alert, DataSource, FuelType, PriorityKey, ServiceState, VesselType, VoyageStatus } from '../api/types';

export const STATUS_LABEL: Record<VoyageStatus, string> = {
  DRAFT: 'Draft', PLANNED: 'Planned', ROUTE_SELECTED: 'Route selected', ACTIVE: 'Active', COMPLETED: 'Completed', CANCELLED: 'Cancelled',
};
export const VESSEL_LABEL: Record<VesselType, string> = {
  container: 'Container', bulk_carrier: 'Bulk carrier', tanker: 'Tanker', lng_carrier: 'LNG carrier', general_cargo: 'General cargo',
  ro_ro: 'Ro-ro', passenger: 'Passenger', other: 'Other',
};
export const FUELS: FuelType[] = ['HFO', 'LFO', 'VLSFO', 'MDO', 'MGO', 'LNG'];
export const SOURCE_LABEL: Record<DataSource['kind'], string> = {
  ROUTING: 'Routes', WEATHER_OCEAN: 'Weather and sea', SECURITY: 'Security areas', RISK_MODEL: 'Risk model', FUEL_MODEL: 'Fuel model',
};
export const SERVICE_LABEL: Record<ServiceState['name'], string> = {
  'route-engine': 'Route engine', 'ml-service': 'Prediction service', database: 'Database', weather: 'Weather', 'security-feed': 'Security feed',
};
export const ALERT_LABEL: Record<Alert['type'], string> = {
  WEATHER: 'Weather', RISK: 'Risk', SECURITY: 'Security', ETA: 'Arrival time', OFF_ROUTE: 'Off route', DATA: 'Data',
};
export const PRIORITY_KEYS: PriorityKey[] = ['safety', 'fuel', 'time', 'cost'];
export const PRIORITY: Record<PriorityKey, { label: string; hint: string; color: string }> = {
  safety: { label: 'Safety', hint: 'Prefer lower predicted risk', color: '#338CED' },
  fuel: { label: 'Fuel', hint: 'Prefer lower consumption', color: '#E76624' },
  time: { label: 'Time', hint: 'Prefer an earlier arrival', color: '#00A888' },
  cost: { label: 'Cost', hint: 'Prefer lower fuel and operating cost', color: '#D28E05' },
};
export const DEFAULT_PRIORITIES = { safety: 50, fuel: 20, time: 15, cost: 15 };
export const FUEL_METHOD: Record<string, string> = { cube_law_baseline: 'Speed-cubed estimate from the vessel reference point, without weather' };
