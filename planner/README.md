# WanderWeight — Vacation Planner

Demo vacation planner: set a budget, nights, US vs international preference, and weighted activity priorities. The app **discovers real destinations live** (Wikidata + Wikipedia), scores them against your weights, and builds a day-by-day itinerary.

Lives in `planner/` so the existing Busker Colorado Springs trip page at the repo root stays unchanged.

## Run locally

```bash
cd planner
npm install
npm run dev
```

Open the URL Vite prints (default `http://localhost:5173`).

The Vite dev server also mounts:

- `POST /api/discover` — live destination discovery
- `POST /api/itinerary` — optional AI itinerary polish (only if a key is set)

Production build:

```bash
npm run build
npm run preview
```

## How discovery works

1. **Wikidata SPARQL** — national parks and UNESCO World Heritage sites matching your region filter  
2. **Wikipedia** — page summaries + real photos (Commons thumbnails)  
3. **City seeds** — additional real city Wikipedia titles (San Francisco, Paris, Queenstown, Cusco, …) enriched live  
4. **Curated seed set** — the original 12 destinations remain as fallback / merge so backpacking routes stay high quality when live data is sparse  

Match scores, budget estimates, **N nights → N+1 days**, and backpacking day segments still apply. Live backpacking routes are clearly labeled as **estimates** grounded in the destination type; curated routes keep detailed trailhead transport.

### Optional AI key

No key is required for the demo. If you set one of these in the environment before `npm run dev`, itinerary wording can be polished server-side while keeping route/segment structure from grounded data:

- `GROQ_API_KEY` (optional; free-tier friendly) — preferred if set  
- `OPENAI_API_KEY` (optional)

On Netlify, add the same env vars in the site settings. The function is `netlify/functions/discover.mjs`, proxied at `/api/discover` via `netlify.toml` (does not change the root site publish path).

## Flow

1. **Preferences** — budget, nights, location, activity weight sliders  
2. **Places** — ranked live + curated matches with photos, match %, cost estimates  
3. **Itinerary** — day-by-day plan; backpacking includes per-day segments when available  
