// Live NASA FIRMS detections, daily summaries and the early-warning signal.
// Owner: area 2 (API and services). See AGENTS.md section 5.

export type SatelliteSource = 'MODIS' | 'VIIRS';

export type FireIntensityLevel =
  | 'low'
  | 'moderate'
  | 'high'
  | 'very-high'
  | 'extreme';

// A single raw fire hotspot as received from NASA FIRMS
export interface FireHotspot {
  id: string;
  source: SatelliteSource;
  // Platform that made the detection, e.g. 'Terra', 'Aqua', 'NOAA-20', 'NOAA-21'
  satellite?: string;
  // 'D' day or 'N' night overpass
  dayNight?: 'D' | 'N';
  date: string; // ISO yyyy-mm-dd
  lat: number;
  lng: number;
  brightness: number; // Kelvin — MODIS uses 310-500K, VIIRS 300-450K
  confidence: number; // 0-100
  frp: number; // Fire Radiative Power (MW)
  scan: number; // pixel size
  track: number; // pixel size
  acqTime: string; // HH:mm UTC
}

// Harmonized daily aggregate for a region
export interface DailyFireSummary {
  date: string; // yyyy-mm-dd
  dayOfYear: number;
  month: number; // 1-12
  day: number; // 1-31
  year: number;

  // Raw counts per satellite
  modisCount: number;
  viirsCount: number;

  // Harmonized metrics
  harmonizedCount: number; // deduplicated / scaled composite
  totalFRP: number; // total fire radiative power (MW)
  meanBrightness: number; // mean brightness temp (K)
  meanConfidence: number;

  // Intensity classification
  intensity: FireIntensityLevel;
  intensityScore: number; // 0-100

  // High-confidence hotspot ratio
  highConfidenceRatio: number;
}

// ─── Early Warning ────────────────────────────────────────────────────────────

export type WarningLevel = 'normal' | 'advisory' | 'watch' | 'warning' | 'extreme';

export interface EarlyWarning {
  level: WarningLevel;
  title: string;
  message: string;
  region: string;
  date: string;
  metrics: {
    recentAvg: number;
    historicalAvg: number;
    deviation: number;
    trend: 'rising' | 'declining' | 'stable';
  };
  recommendations: string[];
}

// ─── /api/firms compact response (phase 0 contract) ───────────────────────────

/** Column names of a compact FIRMS response, in row order. */
export type FirmsCompactField =
  | 'lat' | 'lng' | 'frp' | 'conf' | 'date' | 'time' | 'dn' | 'sat' | 'bright' | 'scan' | 'track';

/**
 * One detection, values in the order of `fields`:
 * lat, lng (degrees) · frp (MW) · conf (MODIS '0'–'100', VIIRS 'l' | 'n' | 'h') ·
 * date (YYYY-MM-DD, UTC) · time (HHMM, UTC) · dn ('D' | 'N') · sat (FIRMS satellite code,
 * e.g. 'T', 'A', 'N20', 'N21') · bright (K: MODIS brightness, VIIRS bright_ti4) ·
 * scan, track (pixel size, km). These are exactly the CSV columns the app reads today.
 */
export type FirmsCompactRow = [number, number, number, string, string, string, string, string, number, number, number];

/**
 * What `/api/firms` returns once area 2 moves it off raw CSV.
 * `area` echoes the request: 'world' or 'west,south,east,north'.
 */
export interface FirmsCompactResponse {
  product: string;
  area: string;
  fields: FirmsCompactField[];
  rows: FirmsCompactRow[];
}
