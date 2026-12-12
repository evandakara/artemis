// Map regions and areas of interest.
// Owner: area 3 (map and spatial layers). See AGENTS.md section 5.

export interface Region {
  id: string;
  name: string;
  country: string;
  scope: 'world' | 'continent' | 'country' | 'province';
  bbox: {
    minLat: number;
    maxLat: number;
    minLng: number;
    maxLng: number;
  };
  // Center point for map view (latitude, longitude)
  center: [number, number];
  // Recommended Leaflet zoom level for this region
  zoom: number;
  // Bounds array for Leaflet rectangle overlay [[minLat, minLng], [maxLat, maxLng]]
  bounds: [[number, number], [number, number]];
  fireSeason: {
    startMonth: number;
    endMonth: number;
  };
  description: string;
}
