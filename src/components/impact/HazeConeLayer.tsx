import { useEffect } from 'react';
import maplibregl from 'maplibre-gl';
import { X } from 'lucide-react';

import {
  BASEMAP_LABELS_LAYER_ID,
  boundsToLngLatBounds,
  onStyleReady,
  ringToGeoJson,
  safeRemoveLayer,
  safeRemoveSource,
} from '@/lib/basemap';
import { BAND_COLORS, type HazeConeGeometry } from '@/lib/hazeCone';

/** Draws the Impact Hub's downwind smoke cone on the dashboard map. */
export function HazeConeLayer({
  map,
  cone,
  onClear,
}: {
  map: maplibregl.Map | null;
  cone: HazeConeGeometry;
  onClear: () => void;
}) {
  useEffect(() => {
    if (!map) return;

    const data: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [...cone.bands].reverse().map((b) => ({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [ringToGeoJson(b.polygon)] },
        properties: { color: BAND_COLORS[b.hours] },
      })),
    };

    const cancel = onStyleReady(map, () => {
      const beforeId = map.getLayer('live-modis-layer')
        ? 'live-modis-layer'
        : map.getLayer(BASEMAP_LABELS_LAYER_ID)
          ? BASEMAP_LABELS_LAYER_ID
          : undefined;

      if (map.getSource('haze-cone')) {
        (map.getSource('haze-cone') as maplibregl.GeoJSONSource).setData(data);
      } else {
        map.addSource('haze-cone', { type: 'geojson', data });
      }
      if (!map.getLayer('haze-cone-fill')) {
        map.addLayer(
          {
            id: 'haze-cone-fill',
            type: 'fill',
            source: 'haze-cone',
            paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.2 },
          },
          beforeId,
        );
      }
      if (!map.getLayer('haze-cone-line')) {
        map.addLayer(
          {
            id: 'haze-cone-line',
            type: 'line',
            source: 'haze-cone',
            paint: { 'line-color': ['get', 'color'], 'line-width': 1 },
          },
          beforeId,
        );
      }
    });

    map.getContainer().scrollIntoView({ behavior: 'smooth', block: 'center' });
    map.fitBounds(boundsToLngLatBounds(cone.outline), { padding: 40, duration: 1200 });

    return () => {
      cancel();
      safeRemoveLayer(map, 'haze-cone-line');
      safeRemoveLayer(map, 'haze-cone-fill');
      safeRemoveSource(map, 'haze-cone');
    };
  }, [map, cone]);

  return (
    <div className="pointer-events-auto absolute bottom-3 left-1/2 z-[1000] flex -translate-x-1/2 items-center gap-3 rounded-[6px] border border-white/[0.14] bg-[#0e0e0e]/90 px-3 py-2 backdrop-blur-md">
      <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.1em] text-white/80">Haze cone</span>
      {cone.bands.map((b) => (
        <span key={b.hours} className="flex items-center gap-1 font-mono text-[10px] text-white/70">
          <span className="h-2 w-2 rounded-[1px]" style={{ backgroundColor: BAND_COLORS[b.hours] }} /> {b.hours}h
        </span>
      ))}
      <button type="button" onClick={onClear} aria-label="Remove haze cone from map" className="rounded-[4px] p-1 text-white/60 hover:bg-white/[0.08] hover:text-white">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
