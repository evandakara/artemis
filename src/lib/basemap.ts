import type maplibregl from 'maplibre-gl';
import type { RasterSourceSpecification, StyleSpecification } from 'maplibre-gl';

// Dark basemap for every MapLibre WebGL map in the app.
//
// CARTO's dark tiles need a key: without one they return only an "API KEY REQUIRED"
// watermark, which made the command center unusable on machines without a .env.
// With no VITE_CARTO_API_KEY we fall back to Esri's keyless World Dark Gray canvas.
const CARTO_KEY = import.meta.env.VITE_CARTO_API_KEY || '';

const CARTO_BASE_TILES = ['a', 'b', 'c', 'd'].map(
  (s) => `https://${s}.basemaps.cartocdn.com/rastertiles/dark_nolabels/{z}/{x}/{y}.png?key=${CARTO_KEY}`,
);
const CARTO_LABEL_TILES = ['a', 'b', 'c', 'd'].map(
  (s) => `https://${s}.basemaps.cartocdn.com/rastertiles/dark_only_labels/{z}/{x}/{y}.png?key=${CARTO_KEY}`,
);
const CARTO_ATTRIBUTION = '&copy; OpenStreetMap contributors &copy; CARTO';

const ESRI_BASE =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
const ESRI_LABELS =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}';
const ESRI_ATTRIBUTION = 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors';
const ESRI_MAX_NATIVE_ZOOM = 16;

export const HAS_CARTO_KEY = CARTO_KEY.length > 0;
export const BASEMAP_LABELS_LAYER_ID = 'basemap-labels';

interface BasemapStyleOptions {
  labels?: boolean;
}

/** Builds a MapLibre GL dark raster StyleSpecification (tileSize: 256 so zoom matches Leaflet). */
export function createDarkMapStyle({ labels = false }: BasemapStyleOptions = {}): StyleSpecification {
  const baseSource: RasterSourceSpecification = HAS_CARTO_KEY
    ? {
        type: 'raster',
        tiles: CARTO_BASE_TILES,
        tileSize: 256,
        maxzoom: 19,
        attribution: CARTO_ATTRIBUTION,
      }
    : {
        type: 'raster',
        tiles: [ESRI_BASE],
        tileSize: 256,
        maxzoom: ESRI_MAX_NATIVE_ZOOM,
        attribution: ESRI_ATTRIBUTION,
      };

  const sources: StyleSpecification['sources'] = {
    'basemap-base': baseSource,
  };

  const layers: StyleSpecification['layers'] = [
    {
      id: 'basemap-bg',
      type: 'background',
      paint: { 'background-color': '#050505' },
    },
    {
      id: 'basemap-base',
      type: 'raster',
      source: 'basemap-base',
    },
  ];

  if (labels) {
    sources['basemap-labels-src'] = HAS_CARTO_KEY
      ? {
          type: 'raster',
          tiles: CARTO_LABEL_TILES,
          tileSize: 256,
          maxzoom: 19,
        }
      : {
          type: 'raster',
          tiles: [ESRI_LABELS],
          tileSize: 256,
          maxzoom: ESRI_MAX_NATIVE_ZOOM,
        };

    layers.push({
      id: BASEMAP_LABELS_LAYER_ID,
      type: 'raster',
      source: 'basemap-labels-src',
    });
  }

  return {
    version: 8,
    sources,
    layers,
  };
}

/** Converts [lat, lng] to GeoJSON/MapLibre [lng, lat]. */
export function toLngLat(lat: number, lng: number): [number, number] {
  return [lng, lat];
}

/** Converts an array of [lat, lng] coordinates into a closed GeoJSON [lng, lat] ring. */
export function ringToGeoJson(ring: readonly (readonly [number, number])[]): [number, number][] {
  if (ring.length === 0) return [];
  const out: [number, number][] = ring.map(([lat, lng]) => [lng, lat]);
  const [firstLng, firstLat] = out[0];
  const [lastLng, lastLat] = out[out.length - 1];
  if (firstLng !== lastLng || firstLat !== lastLat) {
    out.push([firstLng, firstLat]);
  }
  return out;
}

/** Converts [[minLat, minLng], [maxLat, maxLng]] into a closed GeoJSON [lng, lat] rectangle ring. */
export function bboxToGeoJson(bounds: [[number, number], [number, number]]): [number, number][] {
  const [[minLat, minLng], [maxLat, maxLng]] = bounds;
  return [
    [minLng, minLat],
    [maxLng, minLat],
    [maxLng, maxLat],
    [minLng, maxLat],
    [minLng, minLat],
  ];
}

/** Builds a closed geodesic circle ring in GeoJSON [lng, lat] coordinates. */
export function circleToGeoJson(lat: number, lng: number, radiusKm: number, steps = 64): [number, number][] {
  const R = 6371;
  const angDist = radiusKm / R;
  const latRad = (lat * Math.PI) / 180;
  const lngRad = (lng * Math.PI) / 180;
  const out: [number, number][] = [];

  for (let i = 0; i <= steps; i++) {
    const bearing = (i / steps) * Math.PI * 2;
    const pLat = Math.asin(
      Math.sin(latRad) * Math.cos(angDist) + Math.cos(latRad) * Math.sin(angDist) * Math.cos(bearing),
    );
    const pLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angDist) * Math.cos(latRad),
        Math.cos(angDist) - Math.sin(latRad) * Math.sin(pLat),
      );
    out.push([(pLng * 180) / Math.PI, (pLat * 180) / Math.PI]);
  }
  return out;
}

/** Computes [[minLng, minLat], [maxLng, maxLat]] from [lat, lng] points for map.fitBounds. */
export function boundsToLngLatBounds(
  coords: readonly (readonly [number, number])[],
): [[number, number], [number, number]] {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lat, lng] of coords) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

/** Runs fn once the MapLibre style is parsed and ready for addSource / addLayer. */
export function onStyleReady(map: maplibregl.Map, fn: () => void): () => void {
  try {
    if (map.isStyleLoaded() || (map.getStyle()?.layers?.length ?? 0) > 0) {
      fn();
      return () => {};
    }
  } catch {
    // Style not ready yet; fall through to style.load listener.
  }
  const handler = () => fn();
  map.once('style.load', handler);
  return () => {
    map.off('style.load', handler);
  };
}

export function safeRemoveLayer(map: maplibregl.Map, id: string): void {
  try {
    if (map.getStyle() && map.getLayer(id)) {
      map.removeLayer(id);
    }
  } catch {
    // Map already removed.
  }
}

export function safeRemoveSource(map: maplibregl.Map, id: string): void {
  try {
    if (map.getStyle() && map.getSource(id)) {
      map.removeSource(id);
    }
  } catch {
    // Map already removed.
  }
}
