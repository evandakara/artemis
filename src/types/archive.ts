// Harmonized archive file contracts.
// Owner: area 1 (data pipeline). See AGENTS.md section 5.
//
// Today's per-year hex file (public/data/hex/{year}.json) is typed as HexYear in
// src/data/historyApi.ts. The tiled layout below is the phase 0 contract area 1 builds
// towards; tiles keep the HexYear record shape, filtered to one H3 resolution-3 parent.

/** public/data/hex/index.json: which tiles exist, so the browser never requests a missing one. */
export interface HexTileIndex {
  /** H3 resolution of the cells inside each tile (7 today). */
  resolution: number;
  /** H3 resolution of the tile keys (3). */
  tileResolution: number;
  /** Year → resolution-3 parent cells that have at least one burning cell that year. */
  tiles: Record<string, string[]>;
}

/** Path of one tile relative to public/data: hex/{year}/{h3res3}.json. */
export const hexTilePath = (year: number, tile: string): string => `hex/${year}/${tile}.json`;
