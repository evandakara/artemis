import React, { useEffect, useRef, useState, type ReactNode } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { Info } from 'lucide-react';

import {
  BASEMAP_LABELS_LAYER_ID,
  bboxToGeoJson,
  circleToGeoJson,
  createDarkMapStyle,
  onStyleReady,
  ringToGeoJson,
} from '@/lib/basemap';
import { cn } from '@/lib/utils';
import type { FireHotspot, Region } from '@/types';
import { REGIONS } from '@/data/regions';
import { fetchCurrentWeather, type CurrentWeather } from '@/data/weatherApi';
import { WeatherInfoCard } from '@/components/WeatherInfoCard';
import { reverseGeocode } from '@/data/locationApi';
import { aoiContains, type Aoi, type LatLng } from '@/lib/aoi';
import { useFilters, type DrawMode } from '@/state/filters';
import { FRP_TICKS, frpColor, frpGradient, frpT } from '@/lib/frpStyle';

interface FireMapProps {
  region: Region;
  aoi: Aoi;
  drawMode: DrawMode;
  onAoiDrawn: (aoi: Aoi) => void;
  onDrawModeChange: (mode: DrawMode) => void;
  /** Overrides the status line under the map title (e.g. archive month). */
  statusLabel?: string;
  /** Opens the hotspot inspector for a clicked live detection. */
  onInspect?: (hotspot: FireHotspot) => void;
  children?: ReactNode;
  selectedDate: string | null;
  liveModisHotspots: FireHotspot[];
  liveViirsHotspots: FireHotspot[];
  liveHarmonizedHotspots: FireHotspot[];
  liveDate: string | null;
  showAllRegions: boolean;
  onToggleAllRegions: () => void;
  onLocationChange: (location: string) => void;
  onMapReady: (map: maplibregl.Map) => void;
}

const MAX_LIVE_MAP_POINTS = 25000;
const LIVE_LAYER_IDS = ['live-harmonized-layer', 'live-viirs-layer', 'live-modis-layer'] as const;

type EmptyFC = GeoJSON.FeatureCollection<GeoJSON.Geometry>;
const EMPTY_FC: EmptyFC = { type: 'FeatureCollection', features: [] };

export function FireMap({
  region,
  aoi,
  drawMode,
  onAoiDrawn,
  onDrawModeChange,
  statusLabel,
  onInspect,
  children,
  selectedDate,
  liveModisHotspots,
  liveViirsHotspots,
  liveHarmonizedHotspots,
  liveDate,
  showAllRegions,
  onToggleAllRegions,
  onLocationChange,
  onMapReady,
}: FireMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstance = useRef<maplibregl.Map | null>(null);
  const initialView = useRef({ center: region.center, zoom: region.zoom });
  const hotspotByKey = useRef<Map<string, FireHotspot>>(new Map());
  const drawModeRef = useRef<DrawMode>(drawMode);
  drawModeRef.current = drawMode;
  const onInspectRef = useRef(onInspect);
  onInspectRef.current = onInspect;
  const onLocationChangeRef = useRef(onLocationChange);
  onLocationChangeRef.current = onLocationChange;

  const [showModis, setShowModis] = useState(false);
  const [showViirs, setShowViirs] = useState(false);
  const [showHarmonized, setShowHarmonized] = useState(true);
  const [showLayerInfo, setShowLayerInfo] = useState(false);
  const { ramp } = useFilters();
  const [selectedCoordinates, setSelectedCoordinates] = useState<{ lat: number; lng: number } | null>(null);
  const [weather, setWeather] = useState<CurrentWeather | null>(null);
  const [weatherError, setWeatherError] = useState<string | null>(null);
  const [isWeatherLoading, setIsWeatherLoading] = useState(false);

  // Initialize MapLibre WebGL map
  useEffect(() => {
    if (!mapRef.current || mapInstance.current) return;

    const map = new maplibregl.Map({
      container: mapRef.current,
      style: createDarkMapStyle({ labels: true }),
      center: [initialView.current.center[1], initialView.current.center[0]],
      zoom: initialView.current.zoom,
      minZoom: 2,
      maxZoom: 18,
      renderWorldCopies: false,
      attributionControl: { compact: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

    const popup = new maplibregl.Popup({ className: 'custom-popup', closeButton: false, maxWidth: '280px' });
    const regionTooltip = new maplibregl.Popup({ closeButton: false, closeOnClick: false });

    map.once('style.load', () => {
      const beforeLabels = map.getLayer(BASEMAP_LABELS_LAYER_ID) ? BASEMAP_LABELS_LAYER_ID : undefined;

      map.addSource('regions', { type: 'geojson', data: EMPTY_FC });
      map.addLayer(
        {
          id: 'regions-fill-layer',
          type: 'fill',
          source: 'regions',
          paint: { 'fill-color': '#ffffff', 'fill-opacity': 0.05 },
        },
        beforeLabels,
      );
      map.addLayer(
        {
          id: 'regions-line-layer',
          type: 'line',
          source: 'regions',
          paint: {
            'line-color': '#ffffff',
            'line-width': 1,
            'line-opacity': 0.3,
            'line-dasharray': [4, 4],
          },
        },
        beforeLabels,
      );

      map.addSource('aoi', { type: 'geojson', data: EMPTY_FC });
      map.addLayer(
        {
          id: 'aoi-fill-layer',
          type: 'fill',
          source: 'aoi',
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: {
            'fill-color': '#e4e7ec',
            'fill-opacity': ['coalesce', ['get', 'fillOpacity'], 0.03],
          },
        },
        beforeLabels,
      );
      map.addLayer(
        {
          id: 'aoi-line-layer',
          type: 'line',
          source: 'aoi',
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: {
            'line-color': '#e4e7ec',
            'line-width': 1.5,
            'line-opacity': 0.7,
            'line-dasharray': [6, 5],
          },
        },
        beforeLabels,
      );
      map.addLayer(
        {
          id: 'aoi-center-layer',
          type: 'circle',
          source: 'aoi',
          filter: ['==', ['geometry-type'], 'Point'],
          paint: {
            'circle-radius': 3,
            'circle-color': '#e4e7ec',
            'circle-stroke-color': '#e4e7ec',
            'circle-stroke-width': 1.5,
          },
        },
        beforeLabels,
      );

      map.addSource('live-modis', { type: 'geojson', data: EMPTY_FC });
      map.addLayer(
        {
          id: 'live-modis-layer',
          type: 'circle',
          source: 'live-modis',
          layout: { visibility: 'none' },
          paint: {
            'circle-radius': ['get', 'radius'],
            'circle-color': '#050505',
            'circle-opacity': 0.55,
            'circle-stroke-color': ['get', 'color'],
            'circle-stroke-width': 1.75,
            'circle-stroke-opacity': 1,
          },
        },
        beforeLabels,
      );

      map.addSource('live-viirs', { type: 'geojson', data: EMPTY_FC });
      map.addLayer(
        {
          id: 'live-viirs-layer',
          type: 'circle',
          source: 'live-viirs',
          layout: { visibility: 'none' },
          paint: {
            'circle-radius': ['get', 'radius'],
            'circle-color': ['get', 'color'],
            'circle-opacity': 0.95,
            'circle-stroke-color': '#050505',
            'circle-stroke-width': 1,
            'circle-stroke-opacity': 0.9,
          },
        },
        beforeLabels,
      );

      map.addSource('live-harmonized', { type: 'geojson', data: EMPTY_FC });
      map.addLayer(
        {
          id: 'live-harmonized-layer',
          type: 'circle',
          source: 'live-harmonized',
          layout: { visibility: 'visible' },
          paint: {
            'circle-radius': ['get', 'radius'],
            'circle-color': ['case', ['==', ['get', 'source'], 'MODIS'], '#050505', ['get', 'color']],
            'circle-opacity': ['case', ['==', ['get', 'source'], 'MODIS'], 0.55, 0.95],
            'circle-stroke-color': ['case', ['==', ['get', 'source'], 'MODIS'], ['get', 'color'], '#050505'],
            'circle-stroke-width': ['case', ['==', ['get', 'source'], 'MODIS'], 1.75, 1],
            'circle-stroke-opacity': ['case', ['==', ['get', 'source'], 'MODIS'], 1, 0.9],
          },
        },
        beforeLabels,
      );

      map.addSource('draft', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'draft-line-layer',
        type: 'line',
        source: 'draft',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: {
          'line-color': '#ecb067',
          'line-width': 1.5,
          'line-dasharray': [4, 4],
        },
      });
      map.addLayer({
        id: 'draft-points-layer',
        type: 'circle',
        source: 'draft',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': ['get', 'radius'],
          'circle-color': '#0b0b0b',
          'circle-stroke-color': '#ecb067',
          'circle-stroke-width': 1.5,
        },
      });

      onMapReady(map);
    });

    const visibleLiveLayers = () =>
      LIVE_LAYER_IDS.filter((id) => map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== 'none');

    map.on('click', (e) => {
      if (drawModeRef.current !== 'none') return;
      const layers = visibleLiveLayers();
      if (layers.length === 0) return;
      const features = map.queryRenderedFeatures(e.point, { layers });
      const top = features[0];
      const key = top?.properties?.key as string | undefined;
      if (!key) return;
      const point = hotspotByKey.current.get(key);
      if (!point) return;

      const color = (top.properties?.color as string | undefined) ?? '#e69430';
      const html = `
        <div style="background-color: #0f0f0f; border: 1px solid rgba(255,255,255,0.08); padding: 12px; border-radius: 8px; color: #fff; font-family: Inter, sans-serif; min-width: 200px;">
          <div style="display: flex; align-items: center; gap: 6px; font-weight: 600; margin-bottom: 8px; color: #e5e5e5; text-transform: uppercase; font-size: 12px; letter-spacing: 0.05em;"><span style="width: 8px; height: 8px; border-radius: 9999px; background: ${color}; flex-shrink: 0;"></span>${point.source}${point.satellite ? ` · ${point.satellite}` : ''} Detection</div>
          <div style="display: flex; justify-content: space-between; margin-bottom: 4px; font-size: 13px;">
            <span style="color: #888;">FRP</span>
            <span style="font-family: 'JetBrains Mono', monospace;">${point.frp.toFixed(1)} MW</span>
          </div>
          <div style="display: flex; justify-content: space-between; margin-bottom: 4px; font-size: 13px;">
            <span style="color: #888;">Confidence</span>
            <span style="font-family: 'JetBrains Mono', monospace;">${point.confidence}%</span>
          </div>
          <div style="display: flex; justify-content: space-between; font-size: 13px;">
            <span style="color: #888;">Brightness</span>
            <span style="font-family: 'JetBrains Mono', monospace;">${point.brightness.toFixed(1)} K</span>
          </div>
        </div>
      `;
      popup.setLngLat([point.lng, point.lat]).setHTML(html).addTo(map);
      onInspectRef.current?.(point);
      setSelectedCoordinates({ lat: point.lat, lng: point.lng });
      reverseGeocode(point.lat, point.lng)
        .then((location) => onLocationChangeRef.current(location.displayName))
        .catch(() => onLocationChangeRef.current('Selected disaster area'));
    });

    map.on('mousemove', (e) => {
      if (drawModeRef.current !== 'none') return;
      const liveLayers = visibleLiveLayers();
      if (liveLayers.length > 0 && map.queryRenderedFeatures(e.point, { layers: liveLayers }).length > 0) {
        map.getCanvas().style.cursor = 'pointer';
        regionTooltip.remove();
        return;
      }
      if (map.getLayer('regions-fill-layer')) {
        const reg = map.queryRenderedFeatures(e.point, { layers: ['regions-fill-layer'] });
        if (reg.length > 0 && reg[0].properties?.name) {
          map.getCanvas().style.cursor = '';
          regionTooltip
            .setLngLat(e.lngLat)
            .setText(String(reg[0].properties.name))
            .addTo(map);
          return;
        }
      }
      map.getCanvas().style.cursor = '';
      regionTooltip.remove();
    });

    map.getCanvas().addEventListener('mouseleave', () => {
      regionTooltip.remove();
    });

    mapInstance.current = map;

    return () => {
      popup.remove();
      regionTooltip.remove();
      map.remove();
      mapInstance.current = null;
    };
  }, [onMapReady]);

  // Update map view when region changes
  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;
    map.flyTo({ center: [region.center[1], region.center[0]], zoom: region.zoom, duration: 1500 });
  }, [region]);

  // Update live hotspot GeoJSON sources
  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;

    const cancel = onStyleReady(map, () => {
      const lookup = new Map<string, FireHotspot>();
      const isLiveDate = selectedDate !== null && liveDate === selectedDate;

      const buildFC = (prefix: string, points: FireHotspot[], scaleBump: number): EmptyFC => {
        if (!isLiveDate) return EMPTY_FC;
        const filtered = points
          .filter((point) => aoiContains(aoi, point.lat, point.lng))
          .sort((a, b) => b.frp - a.frp)
          .slice(0, MAX_LIVE_MAP_POINTS)
          .reverse();

        return {
          type: 'FeatureCollection',
          features: filtered.map((point, idx) => {
            const key = `${prefix}:${point.id}:${idx}`;
            lookup.set(key, point);
            const color = frpColor(ramp, point.frp);
            const baseR = 2.5 + 2 * frpT(point.frp) + scaleBump;
            const radius = point.source === 'MODIS' ? baseR + 0.5 : baseR;
            return {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [point.lng, point.lat] },
              properties: { key, color, radius, source: point.source },
            };
          }),
        };
      };

      const modisFC = buildFC('m', liveModisHotspots, 0);
      const viirsFC = buildFC('v', liveViirsHotspots, 0);
      const harmFC = buildFC('h', liveHarmonizedHotspots, 0.5);
      hotspotByKey.current = lookup;

      (map.getSource('live-modis') as maplibregl.GeoJSONSource | undefined)?.setData(modisFC);
      (map.getSource('live-viirs') as maplibregl.GeoJSONSource | undefined)?.setData(viirsFC);
      (map.getSource('live-harmonized') as maplibregl.GeoJSONSource | undefined)?.setData(harmFC);
    });

    return cancel;
  }, [aoi, selectedDate, liveDate, liveModisHotspots, liveViirsHotspots, liveHarmonizedHotspots, ramp]);

  // Outline the active area of interest
  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;

    return onStyleReady(map, () => {
      const src = map.getSource('aoi') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      const features: GeoJSON.Feature[] = [];
      if (aoi.kind === 'point') {
        features.push({
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [circleToGeoJson(aoi.lat, aoi.lng, aoi.radiusKm)] },
          properties: { fillOpacity: 0.03 },
        });
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [aoi.lng, aoi.lat] },
          properties: {},
        });
      } else if (aoi.kind === 'polygon') {
        features.push({
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [ringToGeoJson(aoi.points)] },
          properties: { fillOpacity: 0.03 },
        });
      } else if (aoi.regionId !== 'global') {
        features.push({
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [bboxToGeoJson(region.bounds)] },
          properties: { fillOpacity: 0 },
        });
      }
      src.setData({ type: 'FeatureCollection', features });
    });
  }, [aoi, region.bounds]);

  // Interactive drawing: polygon vertices or a point centre.
  useEffect(() => {
    const map = mapInstance.current;
    if (!map || drawMode === 'none') return;
    const canvas = map.getCanvas();
    const vertices: LatLng[] = [];
    canvas.style.cursor = 'crosshair';
    map.doubleClickZoom.disable();

    const redraw = () => {
      const src = map.getSource('draft') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      const features: GeoJSON.Feature[] = [];
      if (vertices.length > 1) {
        features.push({
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: vertices.map(([lat, lng]) => [lng, lat]),
          },
          properties: {},
        });
      }
      vertices.forEach(([lat, lng], i) => {
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lng, lat] },
          properties: { radius: i === 0 ? 5 : 3.5 },
        });
      });
      src.setData({ type: 'FeatureCollection', features });
    };

    const finish = () => {
      if (vertices.length >= 3) onAoiDrawn({ kind: 'polygon', points: [...vertices] });
      onDrawModeChange('none');
    };

    const onClick = (e: maplibregl.MapMouseEvent) => {
      const point: LatLng = [Number(e.lngLat.lat.toFixed(4)), Number(e.lngLat.lng.toFixed(4))];
      if (drawMode === 'point') {
        onAoiDrawn({ kind: 'point', lat: point[0], lng: point[1], radiusKm: aoi.kind === 'point' ? aoi.radiusKm : 25 });
        onDrawModeChange('none');
        return;
      }
      if (vertices.length >= 3) {
        const first = map.project([vertices[0][1], vertices[0][0]]);
        if (Math.hypot(first.x - e.point.x, first.y - e.point.y) < 12) {
          finish();
          return;
        }
      }
      const last = vertices[vertices.length - 1];
      if (last) {
        const lastPx = map.project([last[1], last[0]]);
        if (Math.hypot(lastPx.x - e.point.x, lastPx.y - e.point.y) < 6) return;
      }
      vertices.push(point);
      redraw();
    };

    const onDblClick = (e: maplibregl.MapMouseEvent) => {
      e.preventDefault();
      finish();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDrawModeChange('none');
    };

    map.on('click', onClick);
    map.on('dblclick', onDblClick);
    window.addEventListener('keydown', onKey);
    return () => {
      map.off('click', onClick);
      map.off('dblclick', onDblClick);
      window.removeEventListener('keydown', onKey);
      (map.getSource('draft') as maplibregl.GeoJSONSource | undefined)?.setData(EMPTY_FC);
      canvas.style.cursor = '';
      map.doubleClickZoom.enable();
    };
  }, [drawMode, aoi, onAoiDrawn, onDrawModeChange]);

  const loadWeather = React.useCallback(() => {
    if (!selectedCoordinates) return;

    const controller = new AbortController();
    setIsWeatherLoading(true);
    setWeatherError(null);
    setWeather(null);

    fetchCurrentWeather(selectedCoordinates.lat, selectedCoordinates.lng, controller.signal)
      .then(setWeather)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setWeatherError(error instanceof Error ? error.message : 'Unable to load weather data.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsWeatherLoading(false);
      });

    return () => controller.abort();
  }, [selectedCoordinates]);

  useEffect(() => loadWeather(), [loadWeather]);

  // Update regions overlay
  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;

    return onStyleReady(map, () => {
      const src = map.getSource('regions') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      if (!showAllRegions) {
        src.setData(EMPTY_FC);
        return;
      }
      src.setData({
        type: 'FeatureCollection',
        features: REGIONS.map((r) => ({
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [bboxToGeoJson(r.bounds)] },
          properties: { name: r.name },
        })),
      });
    });
  }, [showAllRegions]);

  // Handle layer visibility
  useEffect(() => {
    const map = mapInstance.current;
    if (!map) return;

    return onStyleReady(map, () => {
      if (map.getLayer('live-modis-layer')) {
        map.setLayoutProperty('live-modis-layer', 'visibility', showModis ? 'visible' : 'none');
      }
      if (map.getLayer('live-viirs-layer')) {
        map.setLayoutProperty('live-viirs-layer', 'visibility', showViirs ? 'visible' : 'none');
      }
      if (map.getLayer('live-harmonized-layer')) {
        map.setLayoutProperty('live-harmonized-layer', 'visibility', showHarmonized ? 'visible' : 'none');
      }
    });
  }, [showModis, showViirs, showHarmonized]);

  return (
    <div className="relative isolate h-[430px] w-full overflow-hidden rounded-[4px] border border-white/[0.08] bg-[#111111] shadow-[0_14px_45px_rgba(0,0,0,0.2)] sm:h-[540px]">
      <div ref={mapRef} className="!absolute inset-0 z-0 h-full w-full" />
      {children}

      {selectedCoordinates && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-[1000] sm:bottom-4 sm:left-4">
          <WeatherInfoCard
            coordinates={selectedCoordinates}
            weather={weather}
            isLoading={isWeatherLoading}
            error={weatherError}
            onRetry={loadWeather}
            onClose={() => {
              setSelectedCoordinates(null);
              setWeather(null);
              setWeatherError(null);
            }}
          />
        </div>
      )}

      <div className="pointer-events-none absolute left-3 top-3 z-[1000] sm:left-5 sm:top-5">
        <div className="max-w-[calc(100vw-10rem)] rounded-[6px] border border-white/[0.1] bg-[#0e0e0e]/85 px-3 py-2.5 backdrop-blur-md sm:max-w-none sm:px-4 sm:py-3">
          <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#e7a356]">
            {statusLabel ? 'Archive activity map' : 'Live activity map'}
          </div>
          <div className="mt-1 text-xs text-white/55">
            {drawMode === 'polygon'
              ? 'Click to add vertices · double-click to finish · Esc cancels'
              : drawMode === 'point'
                ? 'Click the map to set the centre point'
                : statusLabel
                  ?? (selectedDate
                    ? (liveDate === selectedDate ? 'NASA FIRMS live · last 24 h' : `No live layer · ${selectedDate}`)
                    : 'Waiting for NASA FIRMS live data')}
          </div>
        </div>
      </div>

      {/* Controls Overlay */}
      <div className="pointer-events-none absolute bottom-3 right-3 top-3 z-[1000] flex max-w-[calc(100%-1.5rem)] flex-col gap-2 sm:bottom-4 sm:right-4 sm:top-4">
        <div className="pointer-events-auto flex max-h-full flex-col gap-3 overflow-y-auto rounded-xl border border-white/[0.1] bg-[#0e0e0e]/90 p-3 backdrop-blur-md sm:p-4">
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">Layers</h3>
            <button
              type="button"
              onClick={() => setShowLayerInfo((current) => !current)}
              aria-expanded={showLayerInfo}
              aria-label="Explain fire map layers"
              className={cn(
                'rounded-md p-1 text-white/55 transition-colors hover:bg-white/[0.07] hover:text-white/75',
                showLayerInfo && 'bg-white/[0.07] text-[#f0a04a]',
              )}
            >
              <Info className="h-3.5 w-3.5" />
            </button>
          </div>

          {showLayerInfo && (
            <div className="border-b border-white/[0.08] pb-3 text-[11px] leading-5 text-white/50">
              <p>
                Compare the two satellite sensors with the harmonized record used for analysis.
              </p>
              <div className="mt-3 space-y-2">
                <div className="flex gap-2">
                  <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full border-[1.5px] border-white/80 bg-black/60" />
                  <p><strong className="font-medium text-white/85">MODIS Raw</strong> · rings · longer historical record, 1 km resolution.</p>
                </div>
                <div className="flex gap-2">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full border border-black bg-white/80" />
                  <p><strong className="font-medium text-white/85">VIIRS Raw</strong> · filled dots · finer detail, 375 m resolution, detects smaller fires.</p>
                </div>
                <div className="flex gap-2">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: frpGradient(ramp) }} />
                  <p><strong className="font-medium text-white/85">Harmonized</strong> · MODIS + VIIRS combined with overlapping detections reduced.</p>
                </div>
              </div>
              <p className="mt-3 text-white/55">
                Use Harmonized for calendars, trends, anomalies, and early warnings.
              </p>
            </div>
          )}

          <div className="border-b border-white/[0.08] pb-3">
            <div className="font-mono text-[9px] uppercase tracking-[0.14em] text-white/55">Fire intensity · FRP</div>
            <div className="mt-1.5 h-2 w-40 rounded-[2px]" style={{ background: frpGradient(ramp) }} />
            <div className="relative mt-1 h-3 w-40 font-mono text-[9px] tabular-nums text-white/55">
              {FRP_TICKS.map((v) => (
                <span key={v} className="absolute -translate-x-1/2 first:translate-x-0 last:-translate-x-full" style={{ left: `${frpT(v) * 100}%` }}>{v}</span>
              ))}
            </div>
            <div className="mt-1 font-mono text-[9px] text-white/55">MW · log scale</div>
            <div className="mt-2 flex gap-3 text-[11px] text-white/65">
              <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full border border-black bg-white/85" /> VIIRS</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full border-[1.5px] border-white/85 bg-black/60" /> MODIS</span>
            </div>
          </div>

          <label className="group flex cursor-pointer items-center gap-3 rounded-[4px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#d9831c]">
            <div
              className={cn('w-3 h-3 rounded-full border', !showHarmonized && 'border-white/20')}
              style={showHarmonized ? { background: frpGradient(ramp), borderColor: 'rgba(255,255,255,0.5)' } : undefined}
            />
            <span className={cn('text-sm', showHarmonized ? 'text-white' : 'text-white/50 group-hover:text-white/70')}>Harmonized</span>
            <input type="checkbox" className="sr-only" checked={showHarmonized} onChange={(e) => setShowHarmonized(e.target.checked)} />
          </label>

          <label className="group flex cursor-pointer items-center gap-3 rounded-[4px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#d9831c]">
            <div
              className={cn('w-3 h-3 rounded-full border', !showModis && 'border-white/20')}
              style={showModis ? { background: frpGradient(ramp), borderColor: 'rgba(255,255,255,0.5)' } : undefined}
            />
            <span className={cn('text-sm', showModis ? 'text-white' : 'text-white/50 group-hover:text-white/70')}>MODIS Raw</span>
            <input type="checkbox" className="sr-only" checked={showModis} onChange={(e) => setShowModis(e.target.checked)} />
          </label>

          <label className="group flex cursor-pointer items-center gap-3 rounded-[4px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#d9831c]">
            <div
              className={cn('w-3 h-3 rounded-full border', !showViirs && 'border-white/20')}
              style={showViirs ? { background: frpGradient(ramp), borderColor: 'rgba(255,255,255,0.5)' } : undefined}
            />
            <span className={cn('text-sm', showViirs ? 'text-white' : 'text-white/50 group-hover:text-white/70')}>VIIRS Raw</span>
            <input type="checkbox" className="sr-only" checked={showViirs} onChange={(e) => setShowViirs(e.target.checked)} />
          </label>
        </div>

        <button
          onClick={onToggleAllRegions}
          className="pointer-events-auto rounded-xl border border-white/[0.1] bg-[#0e0e0e]/90 px-4 py-2.5 text-xs font-medium text-white/65 backdrop-blur-md transition-colors hover:text-white"
        >
          {showAllRegions ? 'Hide Regions' : 'Show Regions'}
        </button>
      </div>
    </div>
  );
}
