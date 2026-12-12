// Air quality at a point from the OpenWeatherMap Air Pollution API, through our
// /api/air proxy (key stays server-side). We show the US EPA AQI computed from PM2.5,
// the pollutant that matters for smoke, plus the raw PM2.5 and PM10 concentrations.

export interface AirQuality {
  /** US EPA AQI (0–500) from PM2.5. */
  aqi: number;
  category: AqiCategory;
  pm25: number;
  pm10: number;
  observedAt: number;
}

export interface AqiCategory {
  label: string;
  /** Short advice for the general public. */
  advice: string;
  color: string;
  /** Readable text colour on top of `color`. */
  ink: string;
  index: number;
}

/** Yellow → red → purple ramp, so the order reads without relying on hue alone. */
export const AQI_CATEGORIES: AqiCategory[] = [
  { index: 0, label: 'Good', advice: 'Air quality is satisfactory.', color: '#ffffb2', ink: '#1a1a1a' },
  { index: 1, label: 'Moderate', advice: 'Unusually sensitive people should limit long outdoor exertion.', color: '#fed976', ink: '#1a1a1a' },
  { index: 2, label: 'Unhealthy for sensitive groups', advice: 'Children, older adults and people with lung or heart disease should limit outdoor activity.', color: '#fd8d3c', ink: '#1a1a1a' },
  { index: 3, label: 'Unhealthy', advice: 'Everyone should reduce outdoor exertion; wear an N95 mask outside.', color: '#e31a1c', ink: '#ffffff' },
  { index: 4, label: 'Very unhealthy', advice: 'Stay indoors with windows closed; wear an N95 mask if you must go out.', color: '#800026', ink: '#ffffff' },
  { index: 5, label: 'Hazardous', advice: 'Health emergency: avoid all outdoor activity.', color: '#4d004b', ink: '#ffffff' },
];

// US EPA PM2.5 breakpoints (24 h, 2024 revision): [pm low, pm high, aqi low, aqi high].
const PM25_BREAKPOINTS: [number, number, number, number][] = [
  [0, 9.0, 0, 50],
  [9.1, 35.4, 51, 100],
  [35.5, 55.4, 101, 150],
  [55.5, 125.4, 151, 200],
  [125.5, 225.4, 201, 300],
  [225.5, 500, 301, 500],
];

export function usAqiFromPm25(pm25: number): number {
  const c = Math.floor(Math.max(0, pm25) * 10) / 10;
  const bp = PM25_BREAKPOINTS.find(([, hi]) => c <= hi) ?? PM25_BREAKPOINTS[PM25_BREAKPOINTS.length - 1];
  const [cLo, cHi, aLo, aHi] = bp;
  return Math.round(Math.min(500, ((aHi - aLo) / (cHi - cLo)) * (Math.min(c, cHi) - cLo) + aLo));
}

export function aqiCategory(aqi: number): AqiCategory {
  const i = aqi <= 50 ? 0 : aqi <= 100 ? 1 : aqi <= 150 ? 2 : aqi <= 200 ? 3 : aqi <= 300 ? 4 : 5;
  return AQI_CATEGORIES[i];
}

interface AirResponse {
  list?: { dt?: unknown; components?: { pm2_5?: unknown; pm10?: unknown } }[];
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export async function fetchAirQuality(lat: number, lng: number, signal?: AbortSignal): Promise<AirQuality> {
  if (!isNum(lat) || !isNum(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error('Invalid coordinates for the air quality lookup.');
  const response = await fetch(`/api/air?${new URLSearchParams({ lat: String(lat), lon: String(lng) })}`, { signal });
  if (!response.ok) throw new Error(`Air quality request failed (${response.status}).`);
  const item = ((await response.json()) as AirResponse).list?.[0];
  const pm25 = item?.components?.pm2_5;
  const pm10 = item?.components?.pm10;
  if (!isNum(pm25) || !isNum(pm10)) throw new Error('Air quality data is unavailable for this location.');
  const aqi = usAqiFromPm25(pm25);
  return { aqi, category: aqiCategory(aqi), pm25, pm10, observedAt: isNum(item?.dt) ? item.dt * 1000 : Date.now() };
}
