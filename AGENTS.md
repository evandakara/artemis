# AGENTS.md

Working rules for the six-person Artemis team and for any AI coding agent working on their behalf
(most coding agents read this file automatically). Read it fully before
changing anything. Product and design context live in `README.md`, `PRODUCT.md` and `DESIGN.md`.

Last updated: 2026-12-12.

## 1. The one rule that prevents merge conflicts

**Every file has exactly one owner. You only change files you own.** If you need something in a
file you do not own (a new prop, an export, a route, a CSS class), do not edit it: write the request
in your pull request description under "Integration notes" and the owner or the coordinator adds it.

## 2. Owners

Evan is the coordinator and also owns area 6. Usernames marked "to confirm" are filled in once each member confirms their GitHub login.

| Area | Owner | GitHub | Files and folders owned (exclusive) |
|---|---|---|---|
| Coordinator | Evan (also owner 6) | `evandakara` | Locked files (section 3), `src/components/ui/**`, `src/lib/{utils,localStore,useInView,platforms,glassParams}.ts`, `src/types/index.ts` (re-exports only), `src/vendor/**`, `src/vite-env.d.ts`, `.github/**`, `AGENTS.md` |
| 1 · Data pipeline | Ellvis | `ellviscs` | `pipeline/**`, `public/data/**`, `src/data/historyApi.ts` |
| 2 · API and services | Jonathan | _to confirm_ | `api/**`, `server/**`, `services/**`, `src/data/{firmsApi,weatherApi,facilitiesApi,passApi,newsDataApi,locationApi}.ts` |
| 3 · Map and spatial layers | Fadhil | `fadhilmauludi` | `src/components/{FireMap,ArchiveMapLayers,LiveEarlyWarningPanel,RegionSelector,WeatherInfoCard,SatelliteComparison}.tsx`, `src/lib/{aoi,basemap,frpStyle,geo}.ts`, `src/leaflet-theme.css` |
| 4 · Burning calendar and export | Firz | _to confirm_ | `src/components/{BurningCalendar,ControlBar}.tsx`, `src/lib/{calendarData,colorRamps,csvExport}.ts` |
| 5 · Inspector and Impact Hub | Desanda | _to confirm_ | `src/components/HotspotInspector.tsx`, `src/components/impact/**`, `src/components/{DonationCard,DonationWidget,FireCampaignCard}.tsx`, `src/pages/ImpactPage.tsx`, `src/lib/{dossier,hazeCone}.ts`, `src/data/{regions,donationApi,fireCampaigns}.ts` |
| 6 · Landing and EUDR audit | Evan | `evandakara` | `src/components/landing/**`, `src/components/about/**`, `src/components/{ArtemisLanding,LandingExtras,NewsSlider,AboutModal,LiquidGlass}.tsx`, `src/pages/{LandingPage,AuditPage}.tsx`, `src/lib/{audit,auditReport}.ts`, `src/logo & team/**` |

Each owner may also add new files inside their own folders, and new domain type files
`src/types/<domain>.ts` for their area (see section 5). A file not listed here belongs to the
coordinator until it is assigned.

## 3. Locked files (coordinator only)

`src/App.tsx`, `src/main.tsx`, `src/pages/DashboardPage.tsx`, `src/state/**`, `src/index.css`,
`index.html`, `package.json`, `package-lock.json`, `vite.config.ts`, `vercel.json`, `tsconfig*.json`,
`eslint.config.js`, `tailwind.config.js`, `.env.example`.

- **Never run `npm install <pkg>`** on a feature branch. Ask the coordinator; new packages are added
  in one commit on `main` and everyone pulls.
- New global CSS (animations, utility classes) is requested in "Integration notes". Prefer Tailwind
  classes or a CSS module inside your own folder.

## 4. Git workflow

1. Start from fresh `main`: `git switch main && git pull --rebase`.
2. One branch per task: `feat/<area>-<topic>` or `fix/<area>-<topic>`, e.g. `feat/map-canvas-renderer`.
3. Keep branches short-lived (one to three days). Run `git pull --rebase origin main` at least daily.
4. Before pushing, all three must pass:
   ```bash
   npm run typecheck
   npm run lint
   npm run build
   ```
5. Check you stayed in scope: `git diff --name-only origin/main...HEAD` must list only files you own.
   If a file outside your area appears, revert it on your branch before opening the pull request.
6. Open a pull request into `main`. Never push to `main` directly and never merge another person's
   branch locally. The description has three parts: What changed, How it was checked, Integration notes.
7. Do not run repo-wide formatters or `eslint --fix .`. Format only your own files.
8. Commit messages: short imperative subject in English. Do not add AI co-author trailers or tool
   attribution lines to commits or pull requests (the repo is public).

## 5. Contracts (agreed in phase 0, then frozen)

Contracts let owners work in parallel. Changing one needs the coordinator and every affected owner
to agree in the pull request.

- **Types per domain.** `src/types/index.ts` is split into `src/types/{firms,calendar,impact,audit,map}.ts`;
  `index.ts` only re-exports. Each domain file is owned by that area's owner.
- **API routes.** `server/handlers.ts` is split into `server/handlers/{firms,weather,tle,news}.ts`
  (plus new routes such as `facilities` and `air`). One route per file.
- **Live FIRMS response (draft, confirm in phase 0).** `/api/firms` returns compact JSON instead of raw
  CSV and accepts `area=world` or `area=west,south,east,north`:
  ```json
  { "product": "VIIRS_NOAA21_NRT", "fields": ["lat", "lng", "frp", "conf", "date", "time", "dn"], "rows": [[-2.21, 113.92, 12.4, "n", "2026-12-12", "0612", "D"]] }
  ```
- **Archive hex tiles (draft, confirm in phase 0).** `public/data/hex/{year}/{h3res3}.json`, same
  record shape as today's per-year file, filtered to that res-3 parent, plus `hex/index.json` listing
  which tiles exist. Same pattern `forensics/` already uses.
- **Research panels on the command center.** `DashboardPage.tsx` shows the light default view and a
  "Research tools" accordion. Each panel is a default-exported component in the owner's own folder,
  loaded with `React.lazy` only when opened. Open panels are kept in the URL (`?open=calendar,haze`).

  | Panel id | Component | Owner |
  |---|---|---|
  | `calendar` | `BurningCalendar` (with period, colour ramp and mask controls moved inside it) | 4 |
  | `archive` | `ArchiveMapLayers` toggle | 3 |
  | `haze` | Haze Shield (cone and facilities) | 5 |
  | `forensics` | Signature score and dossier | 5 |
  | `impact` | Impact Hub and EUDR audit shortcuts | 5 and 6 |

## 6. Phase 0 (coordinator, before parallel work starts)

One commit series on `main`, then everyone branches from it.

- [x] Agree owners (section 2). Still to do: confirm the GitHub logins marked "to confirm".
- [ ] Install every package the tasks below need (expected: none for the quick wins; MapLibre,
      deck.gl, DuckDB are deferred).
- [ ] Split `src/types/index.ts` into domain files and `server/handlers.ts` into one file per route,
      with no behaviour change.
- [ ] Command center accordion: light default view (map, live hotspots, early warning, area picker);
      lazy-load `BurningCalendar`, `ArchiveMapLayers`, `HazeConeLayer`, `HotspotInspector`, `ImpactHub`
      and `AboutModal` (it pulls in the 3D satellite, about 820 KB). Keep the burning calendar panel
      first and clearly visible: it is the core of the NASA challenge.
- [ ] Freeze the contracts in section 5.
- [ ] Add `.github/CODEOWNERS` from section 2 and a pull-request CI workflow running typecheck, lint
      and build. Turn on branch protection for `main` (pull request required, CI must pass).

## 7. Task backlog by owner

From the improvement notes of 6 December 2026 and the performance review.

| Owner | Tasks |
|---|---|
| 1 | Tile `hex/` per H3 res-3 (one year today is 2–4.5 MB; a small area should load tens of KB). Then move `public/data` (126 MB) to object storage such as Cloudflare R2, ideally as PMTiles; this also fixes the failing Vercel CLI deploy. Archive for a few more fire-prone regions (for example Australia, Brazil, California) with the same pipeline. |
| 2 | `/api/firms`: compact JSON and bbox requests. `/api/facilities`: proxy and cache Overpass with a fallback server and a smaller radius (Haze Shield is slow or empty today). `/api/air`: OpenWeatherMap Air Pollution (AQI, PM2.5) with the existing key. |
| 3 | Canvas renderer for live points in `FireMap` (they are SVG today, one DOM node per point). Cache `cellToBoundary` results and filter by bounding box first. AQI badge or layer on the map. |
| 4 | Move `loadAoiCalendar` into a Web Worker. CSV export from live FIRMS data for areas outside the archive, clearly labelled as live. |
| 5 | CSR pledge request flow (company-focused, still tagged SIMULATED, produces a commitment PDF). Haze Shield panel using `/api/facilities`. Watchdog CSV from live detections outside Indonesia; the dossier stays n/a there. |
| 6 | Home page performance (measure with Lighthouse first). EUDR: debug the upload that reads as 75 million km² (likely lat/lng column order or a malformed ring), CSV of points to boundary to PDF report, and move `runAudit` and `parseCsvRing` into a Web Worker. The audit limit is 10,000 km². |
| Coordinator | Integration commits in locked files after each round of merges. |

Dependencies: owner 3 consumes owner 1's tile format, and the browser FIRMS client consumes owner 2's
response format. Both are fixed in phase 0, so nobody waits on anyone.

**Deferred, do not start without a team decision:** MapLibre or deck.gl (a full map rewrite touching
every map file), GeoParquet with DuckDB (only once the archive covers several countries), PostGIS,
ClickHouse or Redis (only at full global scale), and login accounts (the accordion replaces the need
to lock features).

## 8. Integration (coordinator)

1. Merge lower layers first: pipeline, API, `lib`; then components and pages.
2. Before merging, confirm with `git diff --name-only main...<branch>` that the branch touches only
   its owner's files.
3. After a round of merges, make one integration commit in the locked files, then run typecheck,
   lint and build on `main`.

## 9. Project rules every change must keep

**Data honesty**
- Real data only. The 26-year harmonized archive covers Indonesia only (until owner 1 adds regions);
  live FIRMS data is worldwide.
- Anything simulated (escrow, pledges, SMS bot, P2P board, haze broadcast, demo facilities) carries a
  visible SIMULATED or DEMO tag.
- Never use "arson", "criminal" or "pembakar". The signature score is a rule-based 0–100 score,
  never a probability, and never says who started a fire.
- Outside archive coverage, show n/a for anomaly, signature score, national rank, prevention pool
  and dossier. Never borrow Indonesia's numbers.

**Keys**
- `FIRMS_API_KEY`, `OPENWEATHER_API_KEY` and `NEWSDATA_API_KEY` are server-only and used in `api/` and
  `server/` only. `VITE_CARTO_API_KEY` and `VITE_EVERY_ORG_API_KEY` are public by design.
- Never commit `.env`, never print key values, never add a new `VITE_` variable for a secret.

**Design**
- Follow `DESIGN.md`. Every animation needs a `prefers-reduced-motion` fallback.
- Check new UI at 375 px and 1280 px wide.

## 10. Commands

```bash
npm install          # once, after pulling a package change
npm run dev          # http://127.0.0.1:5173
npm run typecheck
npm run lint
npm run build
```

Pipeline (owner 1): see `pipeline/README.md`; Python dependencies are in `pipeline/requirements.txt`.
