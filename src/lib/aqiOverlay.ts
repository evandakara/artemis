// AQI heatmap for the live map: a coarse grid of current US AQI (see handleAirGrid in
// server/handlers.ts) is smoothed with bilinear interpolation into one canvas image that
// sits under the fire markers. The grid is fetched again when the view moves.
import L from 'leaflet';

import { AQI_CATEGORIES } from '@/data/airApi';

export interface AqiGrid {
  south: number;
  west: number;
  north: number;
  east: number;
  rows: number;
  cols: number;
  values: (number | null)[];
  time: string | null;
}

export interface AqiState {
  status: 'loading' | 'ready' | 'error';
  grid?: AqiGrid;
  error?: string;
}

/** AQI at which each category colour is shown in full; colours blend between these. */
const STOPS: [number, string][] = [
  [25, AQI_CATEGORIES[0].color],
  [75, AQI_CATEGORIES[1].color],
  [125, AQI_CATEGORIES[2].color],
  [175, AQI_CATEGORIES[3].color],
  [250, AQI_CATEGORIES[4].color],
  [400, AQI_CATEGORIES[5].color],
];
const RGB = STOPS.map(([aqi, hex]) => ({ aqi, r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) }));

/** RGBA for an AQI: clean air is nearly transparent so the basemap stays readable. */
function colorAt(aqi: number): [number, number, number, number] {
  const a = Math.max(RGB[0].aqi, Math.min(RGB[RGB.length - 1].aqi, aqi));
  let i = 0;
  while (i < RGB.length - 2 && a > RGB[i + 1].aqi) i++;
  const lo = RGB[i];
  const hi = RGB[i + 1];
  const t = (a - lo.aqi) / (hi.aqi - lo.aqi);
  const alpha = aqi <= 50 ? 0.1 + (aqi / 50) * 0.12 : aqi <= 100 ? 0.22 + ((aqi - 50) / 50) * 0.2 : 0.42 + Math.min(1, (aqi - 100) / 150) * 0.2;
  return [lo.r + (hi.r - lo.r) * t, lo.g + (hi.g - lo.g) * t, lo.b + (hi.b - lo.b) * t, alpha * 255];
}

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360));
const unMercY = (y: number) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * (180 / Math.PI);

/** Render the grid to a canvas whose pixel rows are evenly spaced in Web Mercator, like the map. */
export function renderAqiCanvas(grid: AqiGrid, width = 360): HTMLCanvasElement {
  const south = Math.max(-85, grid.south);
  const north = Math.min(85, grid.north);
  const yTop = mercY(north);
  const yBottom = mercY(south);
  const height = Math.max(64, Math.min(720, Math.round((width * (yTop - yBottom)) / (((grid.east - grid.west) * Math.PI) / 180))));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const img = ctx.createImageData(width, height);
  const { rows, cols, values } = grid;
  // Fill gaps (null cells) with the mean of the known ones so one missing point does not punch a hole.
  const known = values.filter((v): v is number => v !== null);
  const mean = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  const at = (r: number, c: number) => values[Math.max(0, Math.min(rows - 1, r)) * cols + Math.max(0, Math.min(cols - 1, c))] ?? mean;

  for (let py = 0; py < height; py++) {
    const lat = unMercY(yTop - ((yTop - yBottom) * (py + 0.5)) / height);
    const fr = ((grid.north - lat) / (grid.north - grid.south)) * (rows - 1);
    const r0 = Math.floor(fr);
    const ty = fr - r0;
    for (let px = 0; px < width; px++) {
      const fc = ((px + 0.5) / width) * (cols - 1);
      const c0 = Math.floor(fc);
      const tx = fc - c0;
      const v =
        at(r0, c0) * (1 - tx) * (1 - ty) + at(r0, c0 + 1) * tx * (1 - ty) + at(r0 + 1, c0) * (1 - tx) * ty + at(r0 + 1, c0 + 1) * tx * ty;
      const [r, g, b, a] = colorAt(v);
      const o = (py * width + px) * 4;
      img.data[o] = r;
      img.data[o + 1] = g;
      img.data[o + 2] = b;
      img.data[o + 3] = a;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

async function fetchGrid(bounds: L.LatLngBounds, signal: AbortSignal): Promise<AqiGrid> {
  const params = new URLSearchParams({
    south: Math.max(-90, bounds.getSouth()).toFixed(2),
    west: Math.max(-180, bounds.getWest()).toFixed(2),
    north: Math.min(90, bounds.getNorth()).toFixed(2),
    east: Math.min(180, bounds.getEast()).toFixed(2),
  });
  const response = await fetch(`/api/airgrid?${params.toString()}`, { signal });
  if (!response.ok) throw new Error((await response.text()).slice(0, 160) || `Air quality grid failed (${response.status}).`);
  return (await response.json()) as AqiGrid;
}

/** Adds the AQI heatmap to the map and keeps it in step with the view. Returns a cleanup function. */
export function attachAqiOverlay(map: L.Map, onStatus: (state: AqiState) => void): () => void {
  const paneName = 'aqiPane';
  const pane = map.getPane(paneName) ?? map.createPane(paneName);
  pane.style.zIndex = '410';
  pane.style.pointerEvents = 'none';

  let overlay: L.ImageOverlay | null = null;
  let controller: AbortController | null = null;
  let timer: number | undefined;

  const load = () => {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    onStatus({ status: 'loading' });
    fetchGrid(map.getBounds(), signal)
      .then((grid) => {
        if (signal.aborted) return;
        const url = renderAqiCanvas(grid).toDataURL();
        const bounds = L.latLngBounds([Math.max(-85, grid.south), grid.west], [Math.min(85, grid.north), grid.east]);
        const next = L.imageOverlay(url, bounds, { pane: paneName, interactive: false, opacity: 1, className: 'aqi-overlay' }).addTo(map);
        overlay?.remove();
        overlay = next;
        onStatus({ status: 'ready', grid });
      })
      .catch((e: unknown) => {
        if (!signal.aborted) onStatus({ status: 'error', error: e instanceof Error ? e.message : 'Air quality unavailable.' });
      });
  };
  const onMove = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(load, 1200);
  };

  load();
  map.on('moveend', onMove);
  return () => {
    window.clearTimeout(timer);
    controller?.abort();
    map.off('moveend', onMove);
    overlay?.remove();
  };
}
