# WanderWeight — Vacation Planner

Demo MVP vacation planner: set a budget, US vs international preference, nights, and weighted activity priorities, then get ranked destinations with photos and a day-by-day itinerary (including backpacking routes and trailhead transport when relevant).

This lives in `planner/` so the existing Busker Colorado Springs trip page at the repo root is unchanged.

## Run locally

```bash
cd planner
npm install
npm run dev
```

Open the URL Vite prints (default `http://localhost:5173`).

Production build:

```bash
npm run build
npm run preview
```

No API keys are required. Destinations, costs, and routes are a curated demo dataset; costs are labeled as estimates. Destination photos are Wikimedia Commons images bundled under `public/images/` (with a remote fallback if a local file fails to load).

## Flow

1. **Preferences** — budget, nights, location (US / outside US / anywhere), activity weight sliders (sightseeing, hiking, outdoors, city, backpacking).
2. **Places** — ranked matches with photo, match %, why it scored well, and estimated trip cost.
3. **Itinerary** — day-by-day plan tuned to your weights; outdoors/hiking/backpacking trips include route distance, elevation/difficulty, and transport to/from trailheads.
