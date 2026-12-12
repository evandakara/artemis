import { useEffect, useState } from 'react';
import { Factory, LoaderCircle, RefreshCw } from 'lucide-react';

import { AQI_CATEGORIES, fetchAirQuality, type AirQuality } from '@/data/airApi';

/**
 * Air quality at a point: US AQI from PM2.5 with a six-step scale. The category is always
 * written out, so the colour is never the only cue.
 */
export function AirQualityBlock({ lat, lng }: { lat: number; lng: number }) {
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; data?: AirQuality; error?: string }>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    fetchAirQuality(lat, lng, controller.signal)
      .then((data) => setState({ status: 'ready', data }))
      .catch((e: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: 'error', error: e instanceof Error ? e.message : 'Air quality unavailable.' });
      });
    return () => controller.abort();
  }, [lat, lng, attempt]);

  const { status, data } = state;
  return (
    <div className="mt-3 rounded-lg border border-white/[0.08] bg-white/[0.03] p-2.5" aria-live="polite">
      <div className="flex items-center gap-1.5 text-[10px] text-white/55">
        <Factory className="h-3.5 w-3.5" /> Air quality (US AQI)
      </div>
      {status === 'loading' && (
        <p className="mt-2 flex items-center gap-2 text-[11px] text-white/55">
          <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> Loading air quality…
        </p>
      )}
      {status === 'error' && (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#fca5a5]">
          {state.error}
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="inline-flex items-center gap-1 rounded-md border border-white/[0.12] px-2 py-1 text-white/70 hover:bg-white/[0.08] hover:text-white">
            <RefreshCw className="h-3 w-3" /> Try again
          </button>
        </p>
      )}
      {status === 'ready' && data && (
        <>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="rounded-md px-2 py-1 font-mono text-sm font-semibold tabular-nums" style={{ backgroundColor: data.category.color, color: data.category.ink }}>
              {data.aqi}
            </span>
            <span className="text-xs font-medium text-white/90">{data.category.label}</span>
          </div>
          <div className="mt-2 flex gap-0.5" role="img" aria-label={`AQI scale, currently ${data.category.label}`}>
            {AQI_CATEGORIES.map((c) => (
              <span
                key={c.index}
                className="h-1.5 flex-1 rounded-full"
                style={{ backgroundColor: c.color, opacity: c.index === data.category.index ? 1 : 0.28, outline: c.index === data.category.index ? '1px solid #fff' : undefined, outlineOffset: 1 }}
              />
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-4 text-white/65">{data.category.advice}</p>
          <p className="mt-1.5 font-mono text-[9px] text-white/50">
            PM2.5 {data.pm25.toFixed(1)} µg/m³ · PM10 {data.pm10.toFixed(1)} µg/m³ · model estimate (OpenWeatherMap), not a ground station
          </p>
        </>
      )}
    </div>
  );
}
