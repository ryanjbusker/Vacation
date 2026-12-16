# WanderWeight — Vacation Planner

Demo vacation planner: set a budget, nights, US vs international preference, and weighted activity priorities. The app **discovers real destinations live** (Wikidata + Wikipedia), scores them against your weights, and builds a day-by-day itinerary grounded in **OpenStreetMap / Wikidata / Wikipedia / Wikivoyage** trail and attraction names.

Lives in `planner/` so the existing Busker Colorado Springs trip page at the repo root stays unchanged.

## Run locally

```bash
cd planner
npm install
npm run dev
```

Open the URL Vite prints (default `http://localhost:5173`).

The Vite dev server mounts:

- `POST /api/discover` — live destination discovery (Wikidata + Wikipedia photos)
- `POST /api/itinerary` — trail-grounded itinerary (OSM/Wikipedia/Wikivoyage); optional AI polish if a key is set

Production build:

```bash
npm run build
npm run preview
```

## How discovery & itineraries work

1. **Wikidata SPARQL** — national parks and UNESCO World Heritage sites matching your region filter  
2. **Wikipedia** — page summaries + real photos (Commons); Commons search fallback when a page has no image  
3. **City seeds** — additional real city Wikipedia titles enriched live  
4. **On itinerary build** — OSM Overpass (named hiking routes, trailheads, camps), Wikidata trails, Wikipedia trail pages, and Wikivoyage “Get in” / “See” listings  
5. **Curated seed set** — original destinations remain as merge/fallback with detailed routes  

Live multi-night plans use **real trail and camp names** when open data supports them. If no verified multi-night route is found, the UI says so plainly and falls back to named day hikes or attractions — never “Camp 1 / Camp 2” placeholders.

### Optional AI key

No key is required. If you set one of these before `npm run dev`, day wording can be refined server-side using **only** retrieved trail/attraction names:

- `GROQ_API_KEY` (optional; free-tier friendly) — preferred if set  
- `OPENAI_API_KEY` (optional)

On Netlify, add the same env vars in site settings. Functions: `netlify/functions/discover.mjs` and `itinerary.mjs`, proxied at `/api/discover` and `/api/itinerary` via `netlify.toml` (root site publish path unchanged).

## Flow

1. **Preferences** — budget, nights, location, activity weight sliders  
2. **Places** — ranked live + curated matches with photos, match %, cost estimates  
3. **Itinerary** — day-by-day plan; backpacking includes per-day segments with named trailheads/camps when available  
