import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { AlertTriangle, Copy, Droplets, GraduationCap, LoaderCircle, Map as MapIcon, Navigation, RotateCw, Send, Stethoscope, Thermometer, Wind, X } from 'lucide-react';

import { AirQualityBlock } from '@/components/AirQualityBlock';
import { addCartoBasemap } from '@/lib/basemap';
import { fetchCurrentWeather, type CurrentWeather } from '@/data/weatherApi';
import { fetchFacilitiesInCone, FACILITY_LIMIT, FACILITY_REACH_KM, type Facility } from '@/data/facilitiesApi';
import { haversineKm } from '@/lib/aoi';
import { BAND_COLORS, bandFor, bearingBetween, buildHazeCone, CONE_HALF_ANGLE_DEG, destination, hazeLocationKey, type HazeConeGeometry } from '@/lib/hazeCone';
import { cn } from '@/lib/utils';
import type { HubContext } from './hubContext';
import { btnGhost, btnPrimary, Hint, LiveTag, Panel, SimTag, SubHead } from './shared';

export type HazeCone = HazeConeGeometry;

const KIND_COLORS = { school: '#7dd3fc', health: '#c4b5fd' } as const;
const WEATHER_TIMEOUT_MS = 9_000;
const FACILITY_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 50;
const PILL_LIMIT = 12;
const km = (d: number) => (d < 1 ? '<1 km' : `${Math.round(d)} km`);

interface Located extends Facility {
  distKm: number;
  hours: number;
}

interface HazeLocationCache {
  weather?: CurrentWeather;
  weatherAt?: number;
  cone?: HazeConeGeometry;
  facilities?: Facility[];
  facilitiesAt?: number;
}

const locationCache = new Map<string, HazeLocationCache>();

function getCachedWeather(key: string): CurrentWeather | null {
  const entry = locationCache.get(key);
  if (!entry?.weather || entry.weatherAt === undefined) return null;
  if (Date.now() - entry.weatherAt >= CACHE_TTL_MS) return null;
  return entry.weather;
}

function getCachedFacilities(key: string): Facility[] | null {
  const entry = locationCache.get(key);
  if (!entry?.facilities || entry.facilitiesAt === undefined) return null;
  if (Date.now() - entry.facilitiesAt >= CACHE_TTL_MS) return null;
  return entry.facilities;
}

function updateLocationCache(key: string, patch: Partial<HazeLocationCache>): void {
  if (!locationCache.has(key) && locationCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = locationCache.keys().next().value;
    if (oldest !== undefined) locationCache.delete(oldest);
  }
  const prev = locationCache.get(key) ?? {};
  locationCache.set(key, { ...prev, ...patch });
}

function invalidateCachedWeather(key: string): void {
  const prev = locationCache.get(key);
  if (!prev) return;
  locationCache.set(key, { ...prev, weather: undefined, weatherAt: undefined, cone: undefined });
}

function invalidateCachedFacilities(key: string): void {
  const prev = locationCache.get(key);
  if (!prev) return;
  locationCache.set(key, { ...prev, facilities: undefined, facilitiesAt: undefined });
}

/** Placeholder facilities spread through the cone so the alert flow can be tried when OSM fails. */
function demoFacilities(cone: HazeConeGeometry): Facility[] {
  const spots: [number, number, Facility['kind']][] = [
    [0.35, -8, 'school'],
    [0.55, 6, 'health'],
    [0.7, -12, 'school'],
    [0.85, 10, 'school'],
    [0.92, -4, 'health'],
  ];
  const reach = cone.bands[cone.bands.length - 1]?.toKm ?? 50;
  return spots.map(([f, off, kind], i) => {
    const [la, ln] = destination(cone.origin, cone.bearingDeg + off, reach * f);
    return { id: `demo-${i}`, name: `Sample ${kind === 'school' ? 'school' : 'clinic'} ${String.fromCharCode(65 + i)}`, kind, type: 'demo', lat: la, lng: ln };
  });
}

function ConeMap({ cone, facilities, loadingFacilities = false }: { cone: HazeConeGeometry; facilities: Located[]; loadingFacilities?: boolean }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const coneLayerRef = useRef<L.LayerGroup | null>(null);
  const facilityLayerRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const map = L.map(el, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    addCartoBasemap(map, { labels: true, maxZoom: 16 });
    const coneLayer = L.layerGroup().addTo(map);
    const facilityLayer = L.layerGroup().addTo(map);
    mapRef.current = map;
    coneLayerRef.current = coneLayer;
    facilityLayerRef.current = facilityLayer;

    const rafId = requestAnimationFrame(() => map.invalidateSize());
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => map.invalidateSize()) : null;
    observer?.observe(el);

    return () => {
      cancelAnimationFrame(rafId);
      observer?.disconnect();
      map.remove();
      mapRef.current = null;
      coneLayerRef.current = null;
      facilityLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const coneLayer = coneLayerRef.current;
    if (!map || !coneLayer) return;
    coneLayer.clearLayers();
    [...cone.bands].reverse().forEach((b) =>
      L.polygon(b.polygon, { color: BAND_COLORS[b.hours], weight: 1, fillColor: BAND_COLORS[b.hours], fillOpacity: 0.22 })
        .bindTooltip(`${b.hours} h · up to ${Math.round(b.toKm)} km`)
        .addTo(coneLayer),
    );
    L.circleMarker(cone.origin, { radius: 6, color: '#fff', weight: 2, fillColor: '#d9831c', fillOpacity: 1 })
      .bindTooltip('Hotspot')
      .addTo(coneLayer);
    map.fitBounds(L.latLngBounds(cone.outline), { padding: [16, 16] });
    map.invalidateSize();
  }, [cone]);

  useEffect(() => {
    const facilityLayer = facilityLayerRef.current;
    if (!facilityLayer) return;
    facilityLayer.clearLayers();
    facilities.forEach((f) =>
      L.circleMarker([f.lat, f.lng], { radius: 4, color: '#000', weight: 1, fillColor: KIND_COLORS[f.kind], fillOpacity: 0.95 })
        .bindTooltip(`${f.name} · ${Math.round(f.distKm)} km`)
        .addTo(facilityLayer),
    );
  }, [facilities]);

  return (
    <div className="relative">
      <div
        ref={containerRef}
        className="h-64 w-full rounded-[6px] border border-white/[0.12] bg-[#0a0a0a]"
        role="img"
        aria-label="Map of the downwind smoke cone and facilities inside it"
      />
      {loadingFacilities && (
        <div className="pointer-events-none absolute right-2.5 top-2.5 z-[500] flex items-center gap-1.5 rounded-[4px] border border-white/[0.14] bg-[#0b0d0b]/90 px-2.5 py-1 font-mono text-[10px] text-white/75 backdrop-blur-sm">
          <LoaderCircle className="h-3 w-3 animate-spin text-accent-300 motion-reduce:animate-none" />
          Loading facilities…
        </div>
      )}
    </div>
  );
}

function alertMessage(ctx: HubContext, weather: CurrentWeather, targets: Located[]): string {
  const where = ctx.place ? ctx.place.split(',').slice(0, 2).join(',') : ctx.calendarRegion.name;
  const first = targets[0];
  const schools = targets.filter((t) => t.kind === 'school').length;
  const health = targets.length - schools;
  const group = [schools && `${schools} school${schools === 1 ? '' : 's'}`, health && `${health} health facilit${health === 1 ? 'y' : 'ies'}`].filter(Boolean).join(' and ');
  return [
    'PERINGATAN ASAP · HAZE ALERT (ARTEMIS)',
    `Satellite fire activity at ${ctx.target.lat.toFixed(4)}, ${ctx.target.lng.toFixed(4)} (${where}).`,
    `Wind from ${weather.windDirectionLabel} at ${weather.windSpeedMetersPerSecond.toFixed(1)} m/s is carrying smoke toward ${
      targets.length === 1 ? `${first.name} (~${Math.round(first.distKm)} km, within ${first.hours} h)` : `${group} within 24 h`
    }.`,
    'Keep children indoors, close windows and doors, and use N95 masks outdoors. Check with BPBD before any closure.',
    'Source: NASA FIRMS + OpenWeatherMap. Screening estimate, not a forecast.',
  ].join('\n');
}

function Metric({ icon, label, value, children }: { icon: React.ReactNode; label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-[4px] bg-white/[0.04] px-2.5 py-2">
      <p className="flex items-center gap-1 font-mono text-[9px] uppercase tracking-[0.12em] text-white/50">
        {icon} {label}
      </p>
      <p className="mt-1 flex items-center gap-1.5 font-sans text-[17px] font-semibold leading-none tabular-nums text-white/95">
        {value}
        {children}
      </p>
    </div>
  );
}

function ConditionsPanel({
  lat,
  lng,
  weather,
  loading,
  error,
  onRetry,
  cone,
  onShowCone,
}: {
  lat: number;
  lng: number;
  weather: CurrentWeather | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  cone: HazeConeGeometry | null;
  onShowCone?: (cone: HazeConeGeometry) => void;
}) {
  // Swing the wind arrow in from north once the reading arrives.
  const [spun, setSpun] = useState(false);
  useEffect(() => {
    if (!weather) return;
    const id = requestAnimationFrame(() => setSpun(true));
    return () => cancelAnimationFrame(id);
  }, [weather]);
  const reach = cone ? cone.bands[cone.bands.length - 1].toKm : 1;

  return (
    <Panel
      title="Current conditions"
      tag={
        <LiveTag
          info={
            cone ? (
              <>
                Smoke heads {Math.round(cone.bearingDeg)}° with the current surface wind, ±{CONE_HALF_ANGLE_DEG}° for uncertainty. It assumes the wind holds; it is a quick screening aid, not a smoke dispersion model.
              </>
            ) : (
              'Current weather from OpenWeatherMap.'
            )
          }
        >
          Live wind
        </LiveTag>
      }
      className="lg:sticky lg:top-0"
      bodyClassName="flex flex-col"
    >
      {loading && !weather && (
        <div className="space-y-2.5" aria-label="Loading weather">
          <div className="grid grid-cols-2 gap-1.5">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="h-[52px] animate-pulse rounded-[4px] bg-white/[0.05] motion-reduce:animate-none" />
            ))}
          </div>
          <p className="flex items-center gap-2 text-[11px] text-white/55">
            <LoaderCircle className="h-3.5 w-3.5 animate-spin text-accent-300 motion-reduce:animate-none" />
            Loading live wind data…
          </p>
        </div>
      )}
      {error && !weather && (
        <div className="rounded-[6px] border border-[#fca5a5]/30 bg-[#fca5a5]/[0.06] p-3 text-[12px] text-white/75" role="alert">
          <p className="flex items-start gap-2 text-[#fca5a5]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>Weather unavailable: {error}</span>
          </p>
          <button type="button" onClick={onRetry} className={cn(btnGhost, 'mt-2.5')}>
            <RotateCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      )}
      {weather && (
        <>
          <div className="grid grid-cols-2 gap-1.5">
            <Metric icon={<Thermometer className="h-3 w-3" />} label="Temp" value={`${weather.temperatureCelsius.toFixed(1)}°C`} />
            <Metric icon={<Droplets className="h-3 w-3" />} label="Humidity" value={`${Math.round(weather.humidityPercent)}%`} />
            <Metric icon={<Wind className="h-3 w-3" />} label="Wind" value={`${weather.windSpeedMetersPerSecond.toFixed(1)} m/s`} />
            <Metric icon={<Navigation className="h-3 w-3" />} label="From" value={`${weather.windDirectionLabel} ${Math.round(weather.windDirectionDegrees)}°`}>
              <Navigation
                className="h-3.5 w-3.5 text-accent-300 transition-transform duration-1000 ease-out motion-reduce:transition-none"
                style={{ transform: `rotate(${spun ? weather.windDirectionDegrees + 180 - 45 : -45}deg)` }}
                aria-hidden
              />
            </Metric>
          </div>
          {weather.condition && <p className="mt-2 text-[11px] capitalize text-white/50">{weather.condition}</p>}
          <AirQualityBlock lat={lat} lng={lng} />
        </>
      )}

      {cone && (
        <div className="mt-3 border-t border-white/[0.08] pt-3">
          <SubHead>Smoke reach</SubHead>
          <ul className="mt-2 space-y-2">
            {cone.bands.map((b, i) => (
              <li key={b.hours} className="text-[12px] text-white/75">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-[2px]" style={{ backgroundColor: BAND_COLORS[b.hours] }} /> within {b.hours} h
                  </span>
                  <span className="font-mono tabular-nums text-white/60">{Math.round(b.toKm)} km</span>
                </div>
                <span className="mt-1 block h-[3px] overflow-hidden rounded-full bg-white/[0.06]" aria-hidden>
                  <span className="meter-fill block h-full rounded-full" style={{ width: `${(b.toKm / reach) * 100}%`, backgroundColor: BAND_COLORS[b.hours], animationDelay: `${i * 120}ms` }} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {cone && onShowCone && (
        <button type="button" onClick={() => onShowCone(cone)} className={cn(btnGhost, 'mt-4 w-full')}>
          <MapIcon className="h-3.5 w-3.5" /> Show on main map
        </button>
      )}
    </Panel>
  );
}

export function HazeShieldTab({ ctx, onShowCone }: { ctx: HubContext; onShowCone?: (cone: HazeConeGeometry) => void }) {
  const { lat, lng } = ctx.target;
  const locKey = hazeLocationKey(lat, lng);
  const prevLocKeyRef = useRef(locKey);

  const [weather, setWeather] = useState<CurrentWeather | null>(() => getCachedWeather(locKey));
  const [weatherError, setWeatherError] = useState<string | null>(null);
  const [weatherLoading, setWeatherLoading] = useState<boolean>(() => !getCachedWeather(locKey));
  const [facilities, setFacilities] = useState<{ status: 'idle' | 'loading' | 'ready' | 'error'; items: Facility[]; error?: string }>(() => {
    const cached = getCachedFacilities(locKey);
    return cached ? { status: 'ready', items: cached } : { status: 'idle', items: [] };
  });
  const [preview, setPreview] = useState<Located[] | null>(null);
  const [copied, setCopied] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [weatherTry, setWeatherTry] = useState(0);
  const [facilityTry, setFacilityTry] = useState(0);

  useEffect(() => {
    if (prevLocKeyRef.current === locKey) return;
    prevLocKeyRef.current = locKey;
    const cachedWeather = getCachedWeather(locKey);
    const cachedFacilities = getCachedFacilities(locKey);
    setWeather(cachedWeather);
    setWeatherError(null);
    setWeatherLoading(!cachedWeather);
    setFacilities(cachedFacilities ? { status: 'ready', items: cachedFacilities } : { status: 'idle', items: [] });
    setWeatherTry(0);
    setFacilityTry(0);
    setPreview(null);
    setShowAll(false);
  }, [locKey]);

  useEffect(() => {
    if (weatherTry === 0) {
      const cached = getCachedWeather(locKey);
      if (cached) {
        setWeather(cached);
        setWeatherError(null);
        setWeatherLoading(false);
        return;
      }
    }

    let unmounted = false;
    let timedOut = false;
    const controller = new AbortController();
    setWeatherLoading(true);
    setWeatherError(null);

    const timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, WEATHER_TIMEOUT_MS);

    fetchCurrentWeather(lat, lng, controller.signal)
      .then((w) => {
        if (unmounted) return;
        window.clearTimeout(timer);
        const builtCone = buildHazeCone([lat, lng], w.windDirectionDegrees, w.windSpeedMetersPerSecond);
        updateLocationCache(locKey, { weather: w, weatherAt: Date.now(), cone: builtCone });
        setWeather(w);
        setWeatherError(null);
        setWeatherLoading(false);
      })
      .catch((e: unknown) => {
        if (unmounted) return;
        window.clearTimeout(timer);
        setWeatherError(
          timedOut
            ? 'Wind data timed out after 9 s. OpenWeatherMap may be slow or unreachable.'
            : e instanceof Error
              ? e.message
              : 'Weather data unavailable.',
        );
        setWeatherLoading(false);
      });

    return () => {
      unmounted = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [lat, lng, locKey, weatherTry]);

  const cone = useMemo(() => (weather ? buildHazeCone([lat, lng], weather.windDirectionDegrees, weather.windSpeedMetersPerSecond) : null), [weather, lat, lng]);

  useEffect(() => {
    if (!cone) return;
    if (facilityTry === 0) {
      const cached = getCachedFacilities(locKey);
      if (cached) {
        setFacilities({ status: 'ready', items: cached });
        return;
      }
    }

    let cancelled = false;
    let timedOut = false;
    setFacilities({ status: 'loading', items: [] });

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      timedOut = true;
      setFacilities({
        status: 'error',
        items: [],
        error: 'Facility lookup timed out after 10 s. OpenStreetMap may be busy.',
      });
    }, FACILITY_TIMEOUT_MS);

    fetchFacilitiesInCone(cone)
      .then((items) => {
        updateLocationCache(locKey, { facilities: items, facilitiesAt: Date.now() });
        if (cancelled) return;
        window.clearTimeout(timer);
        setFacilities({ status: 'ready', items });
      })
      .catch((e: unknown) => {
        if (cancelled || timedOut) return;
        window.clearTimeout(timer);
        setFacilities({
          status: 'error',
          items: [],
          error: e instanceof Error ? e.message : 'Facility lookup failed.',
        });
      });

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cone, locKey, facilityTry]);

  const handleRetryWeather = useCallback(() => {
    invalidateCachedWeather(locKey);
    setWeather(null);
    setWeatherError(null);
    setWeatherLoading(true);
    setWeatherTry((n) => n + 1);
  }, [locKey]);

  const handleRetryFacilities = useCallback(() => {
    invalidateCachedFacilities(locKey);
    setFacilityTry((n) => n + 1);
  }, [locKey]);

  // Real OSM results always win; sample points only fill in when OSM fails or times out.
  const demo = !!cone && facilities.status === 'error';
  const items = useMemo(() => (demo && cone ? demoFacilities(cone) : facilities.items), [demo, cone, facilities.items]);

  const located = useMemo<Located[]>(() => {
    if (!cone) return [];
    return items
      .flatMap((f) => {
        const distKm = haversineKm(lat, lng, f.lat, f.lng);
        if (!demo && distKm > FACILITY_REACH_KM) return [];
        const band = bandFor(cone, distKm, bearingBetween([lat, lng], [f.lat, f.lng]));
        return band ? [{ ...f, distKm, hours: band.hours }] : [];
      })
      .sort((a, b) => a.distKm - b.distKm);
  }, [items, cone, lat, lng, demo]);

  useEffect(() => setPreview(null), [demo]);

  const counts = useMemo(() => ({ school: located.filter((f) => f.kind === 'school').length, health: located.filter((f) => f.kind === 'health').length }), [located]);
  const shown = showAll ? located : located.slice(0, PILL_LIMIT);
  const message = weather && preview?.length ? alertMessage(ctx, weather, preview) : '';

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <ConditionsPanel lat={lat} lng={lng} weather={weather} loading={weatherLoading} error={weatherError} onRetry={handleRetryWeather} cone={cone} onShowCone={onShowCone} />

      <div className="space-y-4">
        {cone ? (
          <ConeMap cone={cone} facilities={located} loadingFacilities={facilities.status === 'loading'} />
        ) : weatherLoading ? (
          <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-[6px] border border-white/[0.12] bg-[#0a0a0a] px-4 text-center" aria-live="polite">
            <LoaderCircle className="h-5 w-5 animate-spin text-accent-300 motion-reduce:animate-none" />
            <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-white/75">Loading live wind</p>
            <p className="max-w-xs text-[12px] text-white/55">Computing downwind smoke cone for this hotspot…</p>
          </div>
        ) : (
          <div className="flex h-64 flex-col items-center justify-center gap-2.5 rounded-[6px] border border-[#fca5a5]/30 bg-[#fca5a5]/[0.05] px-4 text-center" role="alert">
            <AlertTriangle className="h-5 w-5 text-[#fca5a5]" />
            <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#fca5a5]">Downwind smoke cone unavailable</p>
            <p className="max-w-sm text-[12px] text-white/70">{weatherError ?? 'Wind data could not be loaded.'}</p>
            <button type="button" onClick={handleRetryWeather} className={btnGhost}>
              <RotateCw className="h-3.5 w-3.5" /> Retry
            </button>
          </div>
        )}

        <Panel
          title="Facilities in the cone"
          bodyClassName="space-y-3"
          tag={
            demo ? (
              <SimTag
                kind="Demo"
                info="OpenStreetMap did not answer in time, so these are made-up sample points placed inside the cone to let you try the alert. They are not real facilities."
              />
            ) : (
              <LiveTag info={`Schools, clinics and hospitals mapped in OpenStreetMap. Coverage in rural areas is incomplete. Lookup covers the first ${FACILITY_REACH_KM} km downwind.${facilities.items.length >= FACILITY_LIMIT ? ` Only the first ${FACILITY_LIMIT} results are used.` : ''}`}>
                OpenStreetMap
              </LiveTag>
            )
          }
        >
          <div aria-live="polite" className="space-y-3">
            {!cone && weatherLoading && (
              <p className="flex items-center gap-2 text-[12px] text-white/60">
                <LoaderCircle className="h-3.5 w-3.5 animate-spin text-accent-300 motion-reduce:animate-none" />
                Waiting for live wind data to locate downwind schools and clinics…
              </p>
            )}
            {!cone && !weatherLoading && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-[#fca5a5]/30 bg-[#fca5a5]/[0.06] px-3 py-2.5 text-[12px] text-white/75" role="alert">
                <span className="flex items-center gap-2 text-[#fca5a5]">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  Wind data is required to map the downwind cone and look up nearby facilities.
                </span>
                <button type="button" onClick={handleRetryWeather} className={btnGhost}>
                  <RotateCw className="h-3.5 w-3.5" /> Retry
                </button>
              </div>
            )}
            {cone && facilities.status === 'loading' && (
              <div className="space-y-2.5">
                <p className="flex items-center gap-2 text-[12px] text-white/65">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin text-accent-300 motion-reduce:animate-none" />
                  Looking up schools and health facilities within {FACILITY_REACH_KM} km downwind…
                </p>
                <div className="flex flex-wrap gap-1.5" aria-hidden>
                  {Array.from({ length: 4 }, (_, i) => (
                    <span key={i} className="h-7 w-32 animate-pulse rounded-full bg-white/[0.06] motion-reduce:animate-none" />
                  ))}
                </div>
              </div>
            )}
            {cone && facilities.status === 'error' && (
              <div className="rounded-[6px] border border-[#fca5a5]/30 bg-[#fca5a5]/[0.06] px-3 py-2.5 text-[12px]" role="alert">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-[#fca5a5]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    {facilities.error}
                  </span>
                  <button type="button" onClick={handleRetryFacilities} className={btnGhost}>
                    <RotateCw className="h-3.5 w-3.5" /> Retry
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] text-white/60">
                  Showing clearly-labelled demo sample points below so you can still test the alert preview.
                </p>
              </div>
            )}
            {cone && facilities.status === 'ready' && located.length === 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Hint>No mapped schools or health facilities in the first {FACILITY_REACH_KM} km of the cone.</Hint>
                <button type="button" onClick={handleRetryFacilities} className={btnGhost}>
                  <RotateCw className="h-3.5 w-3.5" /> Retry
                </button>
              </div>
            )}
            {located.length > 0 && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[12px] text-white/70">
                    <span className="font-semibold text-white">{counts.school}</span> school{counts.school === 1 ? '' : 's'} ·{' '}
                    <span className="font-semibold text-white">{counts.health}</span> health · nearest {km(located[0].distKm)}
                  </p>
                  <button type="button" className={cn(btnPrimary, 'px-3.5 py-2.5')} onClick={() => { setPreview(located); setCopied(false); }}>
                    <Send className="h-3.5 w-3.5" /> Broadcast haze alert (WA/SMS)
                  </button>
                </div>
                <ul className="flex flex-wrap gap-1.5" aria-label="Facilities, nearest first. Select one to alert only that facility.">
                  {shown.map((f, i) => (
                    <li key={f.id} className="msg-in" style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}>
                      <button
                        type="button"
                        onClick={() => { setPreview([f]); setCopied(false); }}
                        title={`${f.type} · within ${f.hours} h · alert only this one`}
                        className="flex max-w-[15rem] items-center gap-1.5 rounded-full border border-white/[0.12] bg-white/[0.03] py-1 pl-2 pr-2.5 text-[12px] text-white/80 transition-colors hover:border-white/30 hover:bg-white/[0.07] hover:text-white"
                      >
                        {f.kind === 'school' ? <GraduationCap className="h-3.5 w-3.5 shrink-0" style={{ color: KIND_COLORS.school }} /> : <Stethoscope className="h-3.5 w-3.5 shrink-0" style={{ color: KIND_COLORS.health }} />}
                        <span className="truncate">{f.name}</span>
                        <span className="shrink-0 font-mono text-[10px] tabular-nums" style={{ color: BAND_COLORS[f.hours] }}>{km(f.distKm)}</span>
                      </button>
                    </li>
                  ))}
                  {located.length > PILL_LIMIT && (
                    <li>
                      <button type="button" onClick={() => setShowAll((s) => !s)} className="rounded-full border border-dashed border-white/[0.2] px-2.5 py-1 font-mono text-[11px] text-white/60 hover:border-white/40 hover:text-white">
                        {showAll ? 'Show fewer' : `+${located.length - PILL_LIMIT} more`}
                      </button>
                    </li>
                  )}
                </ul>
              </>
            )}
          </div>
        </Panel>

        {preview && weather && (
          <Panel
            title="Haze alert preview"
            className="msg-in"
            tag={
              <span className="flex items-center gap-1">
                <SimTag info="Nothing is sent: there is no WhatsApp Business or SMS account behind this demo. Copy the text to share it yourself." />
                <button type="button" onClick={() => setPreview(null)} aria-label="Close preview" className="rounded-[4px] p-1 text-white/55 hover:bg-white/[0.06] hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </span>
            }
          >
            <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-white/50">
              To: {preview.length === 1 ? preview[0].name : `${preview.length} principals and facility heads`}
            </p>
            <pre className="mt-2 whitespace-pre-wrap rounded-[6px] border border-[#6ee7b7]/20 bg-[#0c1a14] p-3 font-mono text-[12px] leading-5 text-white/85">{message}</pre>
            <button
              type="button"
              className={cn(btnGhost, 'mt-3')}
              onClick={() => navigator.clipboard?.writeText(message).then(() => setCopied(true)).catch(() => setCopied(false))}
            >
              <Copy className="h-3.5 w-3.5" /> {copied ? 'Copied' : 'Copy text'}
            </button>
          </Panel>
        )}
      </div>
    </div>
  );
}
