import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import { cellToBoundary, cellToLatLng } from 'h3-js';
import { Radio, ScanLine } from 'lucide-react';

import {
  MONTH_LABELS,
  fetchArchiveHotspots,
  fetchHexYear,
  fetchHistoryMeta,
  fetchStaticSources,
  type HexYear,
  type StaticSource,
} from '@/data/historyApi';
import {
  BASEMAP_LABELS_LAYER_ID,
  onStyleReady,
  safeRemoveLayer,
  safeRemoveSource,
} from '@/lib/basemap';
import { rampColor, RAMPS } from '@/lib/colorRamps';
import { cn } from '@/lib/utils';
import { useFilters } from '@/state/filters';
import { currentYearMonth, ymKey } from '@/state/yearMonth';
import type { FireHotspot } from '@/types';
import type { InspectTarget } from '@/components/HotspotInspector';

const MAX_ELLIPSES = 2500;
const ELLIPSE_ZOOM = 9;

type EmptyFC = GeoJSON.FeatureCollection<GeoJSON.Geometry>;
const EMPTY_FC: EmptyFC = { type: 'FeatureCollection', features: [] };

interface Footprint {
  lat: number;
  lng: number;
  scan: number;
  track: number;
  frp: number;
  label: string;
}

/** Approximate a FIRMS pixel footprint as a closed GeoJSON [lng, lat] polygon ring. */
function ellipseRing(lat: number, lng: number, scanKm: number, trackKm: number, steps = 20): [number, number][] {
  const a = Math.max(scanKm, 0.2) / 2 / (111.32 * Math.cos((lat * Math.PI) / 180));
  const b = Math.max(trackKm, 0.2) / 2 / 110.57;
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = ((i % steps) / steps) * Math.PI * 2;
    ring.push([lng + a * Math.cos(t), lat + b * Math.sin(t)]);
  }
  return ring;
}

function padBounds(b: maplibregl.LngLatBounds, ratio = 0.15): maplibregl.LngLatBounds {
  const sw = b.getSouthWest();
  const ne = b.getNorthEast();
  const dLng = (ne.lng - sw.lng) * ratio;
  const dLat = (ne.lat - sw.lat) * ratio;
  return new maplibregl.LngLatBounds(
    [Math.max(-180, sw.lng - dLng), Math.max(-89.9, sw.lat - dLat)],
    [Math.min(180, ne.lng + dLng), Math.min(89.9, ne.lat + dLat)],
  );
}

function boundsIntersectsBbox(b: maplibregl.LngLatBounds, bbox: [number, number, number, number]): boolean {
  const [minLat, minLng, maxLat, maxLng] = bbox;
  const sw = b.getSouthWest();
  const ne = b.getNorthEast();
  return !(maxLng < sw.lng || minLng > ne.lng || maxLat < sw.lat || minLat > ne.lat);
}

function useMapView(map: maplibregl.Map | null) {
  const [view, setView] = useState<{ bounds: maplibregl.LngLatBounds; zoom: number } | null>(null);
  useEffect(() => {
    if (!map) return;
    const update = () => setView({ bounds: padBounds(map.getBounds(), 0.15), zoom: map.getZoom() });
    update();
    map.on('moveend', update);
    return () => {
      map.off('moveend', update);
    };
  }, [map]);
  return view;
}

export function ArchiveMapLayers({
  map,
  liveHotspots,
  onInspect,
}: {
  map: maplibregl.Map | null;
  liveHotspots: FireHotspot[];
  onInspect?: (target: InspectTarget) => void;
}) {
  const { focus, ramp, maskStatic, setFilters } = useFilters();
  const view = useMapView(map);
  const [hex, setHex] = useState<HexYear | null>(null);
  const [hexError, setHexError] = useState<string | null>(null);
  const [showStatic, setShowStatic] = useState(false);
  const [staticSources, setStaticSources] = useState<StaticSource[] | null>(null);
  const [footprints, setFootprints] = useState<Footprint[]>([]);

  const onInspectRef = useRef(onInspect);
  onInspectRef.current = onInspect;
  const focusRef = useRef(focus);
  focusRef.current = focus;

  const isCurrent = focus ? ymKey(focus) === ymKey(currentYearMonth()) : false;

  // Create MapLibre GeoJSON sources + WebGL layers once per map.
  useEffect(() => {
    if (!map) return;
    const tooltip = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
    let attached = false;

    const onHexClick = (e: maplibregl.MapMouseEvent & { features?: maplibregl.MapGeoJSONFeature[] }) => {
      const f = e.features?.[0];
      const cellId = f?.properties?.id as string | undefined;
      const v = Number(f?.properties?.v);
      const curFocus = focusRef.current;
      if (!cellId || !curFocus || !Number.isFinite(v)) return;
      const [lat, lng] = cellToLatLng(cellId);
      onInspectRef.current?.({
        lat,
        lng,
        cell: cellId,
        archive: { year: curFocus.year, month: curFocus.month, value: v },
      });
    };

    const onMouseMove = (e: maplibregl.MapMouseEvent) => {
      const targetLayers = ['archive-ellipses-fill', 'archive-statics-layer', 'archive-hex-fill'].filter((id) =>
        map.getLayer(id),
      );
      if (targetLayers.length === 0) return;
      const features = map.queryRenderedFeatures(e.point, { layers: targetLayers });
      const top = features[0];
      if (!top) {
        tooltip.remove();
        return;
      }
      if (top.layer.id === 'archive-hex-fill') {
        map.getCanvas().style.cursor = 'pointer';
      }
      const tipHtml = top.properties?.tipHtml as string | undefined;
      if (tipHtml) {
        tooltip.setLngLat(e.lngLat).setHTML(tipHtml).addTo(map);
      }
    };

    const onMouseLeave = () => {
      tooltip.remove();
      map.getCanvas().style.cursor = '';
    };

    const cancel = onStyleReady(map, () => {
      const beforeId = map.getLayer('live-modis-layer')
        ? 'live-modis-layer'
        : map.getLayer(BASEMAP_LABELS_LAYER_ID)
          ? BASEMAP_LABELS_LAYER_ID
          : undefined;

      if (!map.getSource('archive-hex')) {
        map.addSource('archive-hex', { type: 'geojson', data: EMPTY_FC });
      }
      if (!map.getLayer('archive-hex-fill')) {
        map.addLayer(
          {
            id: 'archive-hex-fill',
            type: 'fill',
            source: 'archive-hex',
            paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.85 },
          },
          beforeId,
        );
      }
      if (!map.getLayer('archive-hex-line')) {
        map.addLayer(
          {
            id: 'archive-hex-line',
            type: 'line',
            source: 'archive-hex',
            minzoom: 8,
            paint: { 'line-color': '#050505', 'line-width': 0.5 },
          },
          beforeId,
        );
      }

      if (!map.getSource('archive-ellipses')) {
        map.addSource('archive-ellipses', { type: 'geojson', data: EMPTY_FC });
      }
      if (!map.getLayer('archive-ellipses-fill')) {
        map.addLayer(
          {
            id: 'archive-ellipses-fill',
            type: 'fill',
            source: 'archive-ellipses',
            paint: { 'fill-color': '#ecb067', 'fill-opacity': 0.08 },
          },
          beforeId,
        );
      }
      if (!map.getLayer('archive-ellipses-line')) {
        map.addLayer(
          {
            id: 'archive-ellipses-line',
            type: 'line',
            source: 'archive-ellipses',
            paint: { 'line-color': '#ecb067', 'line-width': 1, 'line-opacity': 0.9 },
          },
          beforeId,
        );
      }

      if (!map.getSource('archive-statics')) {
        map.addSource('archive-statics', { type: 'geojson', data: EMPTY_FC });
      }
      if (!map.getLayer('archive-statics-layer')) {
        map.addLayer(
          {
            id: 'archive-statics-layer',
            type: 'circle',
            source: 'archive-statics',
            layout: { visibility: 'none' },
            paint: {
              'circle-radius': 3,
              'circle-color': '#050505',
              'circle-stroke-color': '#a1a1a1',
              'circle-stroke-width': 1,
            },
          },
          beforeId,
        );
      }

      map.on('click', 'archive-hex-fill', onHexClick);
      map.on('mousemove', onMouseMove);
      map.on('mouseleave', 'archive-hex-fill', onMouseLeave);
      map.on('mouseleave', 'archive-ellipses-fill', onMouseLeave);
      map.on('mouseleave', 'archive-statics-layer', onMouseLeave);
      attached = true;
    });

    return () => {
      cancel();
      tooltip.remove();
      if (attached) {
        map.off('click', 'archive-hex-fill', onHexClick);
        map.off('mousemove', onMouseMove);
        map.off('mouseleave', 'archive-hex-fill', onMouseLeave);
        map.off('mouseleave', 'archive-ellipses-fill', onMouseLeave);
        map.off('mouseleave', 'archive-statics-layer', onMouseLeave);
      }
      safeRemoveLayer(map, 'archive-statics-layer');
      safeRemoveSource(map, 'archive-statics');
      safeRemoveLayer(map, 'archive-ellipses-line');
      safeRemoveLayer(map, 'archive-ellipses-fill');
      safeRemoveSource(map, 'archive-ellipses');
      safeRemoveLayer(map, 'archive-hex-line');
      safeRemoveLayer(map, 'archive-hex-fill');
      safeRemoveSource(map, 'archive-hex');
    };
  }, [map]);

  // Load the hex grid for the focused year.
  useEffect(() => {
    setHex(null);
    setHexError(null);
    if (!focus) return;
    let cancelled = false;
    fetchHexYear(focus.year)
      .then((h) => !cancelled && setHex(h))
      .catch((e: unknown) => !cancelled && setHexError(e instanceof Error ? e.message : 'Hex grid unavailable.'));
    return () => {
      cancelled = true;
    };
  }, [focus?.year]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cells for the focused month + a robust colour ceiling (99th percentile).
  const monthCells = useMemo(() => {
    if (!hex || !focus) return null;
    const ids: string[] = [];
    const values: number[] = [];
    for (let i = 0; i < hex.value.length; i++) {
      if (hex.month[i] === focus.month) {
        ids.push(hex.cells[hex.cell[i]]);
        values.push(hex.value[i]);
      }
    }
    const sorted = [...values].sort((a, b) => a - b);
    const ceiling = sorted.length ? sorted[Math.floor(sorted.length * 0.99)] || sorted[sorted.length - 1] : 1;
    const total = values.reduce((s, v) => s + v, 0);
    return { ids, values, ceiling: Math.max(ceiling, 1), total };
  }, [hex, focus]);

  // Push all month hexes once to the GPU GeoJSON source (no pan/zoom rebuilds).
  useEffect(() => {
    if (!map) return;

    return onStyleReady(map, () => {
      const src = map.getSource('archive-hex') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      if (!monthCells || !focus) {
        src.setData(EMPTY_FC);
        return;
      }
      const top = Math.log1p(monthCells.ceiling);
      const label = `${MONTH_LABELS[focus.month - 1]} ${focus.year}`;
      const features: GeoJSON.Feature[] = monthCells.ids.map((id, i) => {
        const v = monthCells.values[i];
        const t = Math.min(Math.log1p(v) / top, 1);
        const color = rampColor(ramp, 0.08 + 0.92 * t);
        const ring = cellToBoundary(id, true) as [number, number][];
        if (ring.length > 0) ring.push(ring[0]);
        return {
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [ring] },
          properties: {
            id,
            v,
            color,
            tipHtml: `${label} · ${v.toFixed(1)} MODIS-equivalent fire cell-days`,
          },
        };
      });
      src.setData({ type: 'FeatureCollection', features });
    });
  }, [map, monthCells, ramp, focus]);

  // Detection footprints at high zoom: archive detections for the focused month, or live ones.
  useEffect(() => {
    let cancelled = false;
    if (!view || view.zoom < ELLIPSE_ZOOM) {
      setFootprints([]);
      return;
    }
    if (!focus || isCurrent) {
      setFootprints(
        liveHotspots
          .filter((h) => view.bounds.contains([h.lng, h.lat]) && h.scan > 0)
          .slice(0, MAX_ELLIPSES)
          .map((h) => ({
            lat: h.lat,
            lng: h.lng,
            scan: h.scan,
            track: h.track,
            frp: h.frp,
            label: `${h.source}${h.satellite ? ` · ${h.satellite}` : ''} · ${h.acqTime} UTC`,
          })),
      );
      return;
    }
    fetchHistoryMeta()
      .then(async (meta) => {
        const regions = Object.entries(meta.regions).filter(([, r]) => {
          if (!r.points || !r.bounds) return false;
          return boundsIntersectsBbox(view.bounds, r.bounds);
        });
        const rows = (await Promise.all(regions.map(([id]) => fetchArchiveHotspots(id, focus.year)))).flat();
        const prefix = `${focus.year}-${String(focus.month).padStart(2, '0')}`;
        const out = rows
          .filter((h) => h.date.startsWith(prefix) && (!maskStatic || !h.static) && view.bounds.contains([h.lon, h.lat]))
          .slice(0, MAX_ELLIPSES)
          .map((h) => ({
            lat: h.lat,
            lng: h.lon,
            scan: h.scan,
            track: h.track,
            frp: h.frp,
            label: `${h.sensor} · ${h.date} ${h.time.slice(0, 2)}:${h.time.slice(2)} UTC`,
          }));
        if (!cancelled) setFootprints(out);
      })
      .catch(() => !cancelled && setFootprints([]));
    return () => {
      cancelled = true;
    };
  }, [view, focus, isCurrent, liveHotspots, maskStatic]);

  useEffect(() => {
    if (!map) return;

    return onStyleReady(map, () => {
      const src = map.getSource('archive-ellipses') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData({
        type: 'FeatureCollection',
        features: footprints.map((f) => ({
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [ellipseRing(f.lat, f.lng, f.scan, f.track)] },
          properties: {
            tipHtml: `${f.label}<br/>FRP ${f.frp.toFixed(1)} MW · pixel ≈ ${f.scan.toFixed(2)} × ${f.track.toFixed(2)} km`,
          },
        })),
      });
    });
  }, [map, footprints]);

  // Static heat sources removed by the mask (optional overlay, loaded once and rendered in WebGL).
  useEffect(() => {
    if (!showStatic || staticSources) return;
    fetchStaticSources().then((s) => setStaticSources(s.sources)).catch(() => setStaticSources([]));
  }, [showStatic, staticSources]);

  useEffect(() => {
    if (!map || !staticSources) return;

    return onStyleReady(map, () => {
      const src = map.getSource('archive-statics') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData({
        type: 'FeatureCollection',
        features: staticSources.map((s) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
          properties: {
            tipHtml: `Masked static heat · ${s.reason === 'persistent' ? `burns year-round (max ${s.maxDays} days/yr)` : s.reason}`,
          },
        })),
      });
    });
  }, [map, staticSources]);

  useEffect(() => {
    if (!map) return;
    return onStyleReady(map, () => {
      if (map.getLayer('archive-statics-layer')) {
        map.setLayoutProperty('archive-statics-layer', 'visibility', showStatic ? 'visible' : 'none');
      }
    });
  }, [map, showStatic]);

  const zoomedIn = (view?.zoom ?? 0) >= ELLIPSE_ZOOM;
  const top = monthCells ? monthCells.ceiling : 1;

  return (
    <div className="pointer-events-none absolute left-3 top-[5rem] z-[1000] flex max-w-[calc(100%-1.5rem)] flex-col gap-2 sm:left-5 sm:top-[5.75rem]">
      {focus && (
        <div className="pointer-events-auto w-64 rounded-[6px] border border-white/[0.1] bg-[#0e0e0e]/90 p-3 backdrop-blur-md">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-white/70">
              {MONTH_LABELS[focus.month - 1]} {focus.year} · ~5 km² hexes
            </span>
            <button
              type="button"
              onClick={() => setFilters({ focus: null })}
              className="flex items-center gap-1 rounded-[4px] border border-white/[0.14] px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] text-white/60 hover:border-white/30 hover:text-white"
            >
              <Radio className="h-3 w-3" /> Live
            </button>
          </div>
          {hexError ? (
            <p className="mt-2 text-[11px] text-[#fca5a5]">{hexError}</p>
          ) : !monthCells ? (
            <p className="mt-2 text-[11px] text-white/50">Loading hex grid…</p>
          ) : (
            <>
              <div className="mt-2 h-2 rounded-[2px]" style={{ background: `linear-gradient(to right, ${Array.from({ length: 10 }, (_, i) => rampColor(ramp, 0.08 + 0.92 * (i / 9))).join(', ')})` }} />
              <div className="mt-1 flex justify-between font-mono text-[9px] tabular-nums text-white/45">
                <span>&lt;1</span>
                <span>{Math.round(Math.expm1(Math.log1p(top) / 2))}</span>
                <span>{Math.round(top)}+ cell-days</span>
              </div>
              <p className="mt-2 text-[11px] leading-4 text-white/55">
                {monthCells.ids.length.toLocaleString('en-US')} active hexes in Indonesia · {RAMPS[ramp].label}, log scale.
                {!maskStatic && ' The hex grid always excludes static heat.'}
              </p>
            </>
          )}
        </div>
      )}
      <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setShowStatic((v) => !v)}
          aria-pressed={showStatic}
          className={cn(
            'rounded-[4px] border px-2 py-1 font-mono text-[9px] font-semibold uppercase tracking-[0.1em] backdrop-blur-md transition-colors',
            showStatic ? 'border-white/40 bg-white/[0.12] text-white' : 'border-white/[0.14] bg-[#0e0e0e]/85 text-white/60 hover:text-white',
          )}
        >
          Masked heat sources
        </button>
        <span className="flex items-center gap-1 rounded-[4px] border border-white/[0.1] bg-[#0e0e0e]/85 px-2 py-1 font-mono text-[9px] uppercase tracking-[0.1em] text-white/50 backdrop-blur-md">
          <ScanLine className="h-3 w-3" />
          {zoomedIn ? `${footprints.length.toLocaleString('en-US')} pixel footprints` : 'Zoom in for pixel footprints'}
        </span>
      </div>
    </div>
  );
}
