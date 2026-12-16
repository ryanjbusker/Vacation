# WanderWeight — Vacation Planner

Demo vacation planner: set a budget, nights, US vs international preference, and weighted activity priorities. The app **discovers real destinations live** (Wikidata + Wikipedia), scores them against your weights, and builds a day-by-day itinerary grounded in **OpenStreetMap / Wikidata / Wikipedia / Wikivoyage** trail and attraction names — with classic named multi-night corridors for major parks when OSM stitching is not geographically credible.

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
- `POST /api/itinerary` — trail-grounded itinerary; optional AI final composition if a key is set. Partial prefs OK — missing `weights` / `region` default from the destination profile or an even split
- `POST /api/lookup` — search a place by name (`{ query }` or `{ wikiTitle }`); `{ suggestOnly: true }` for autocomplete (geographic/travel entities only — people, fiction, companies filtered out)
- `GET /api/ai-status` — which AI model would be used + available Groq model ids (never the key)

Production build (local):

```bash
npm run build
npm run preview
```

### Netlify hosting

The repo root stays the Colorado Springs trip page. Netlify builds the planner and serves it at **`/planner/`**:

- Build command: `bash scripts/netlify-build.sh` (see `netlify.toml`)
- Publish directory: `site/` (root `index.html` + `site/planner/` from Vite `dist`)
- Functions: `/api/discover`, `/api/itinerary`, `/api/lookup`, `/api/ai-status` → `netlify/functions/*`

On Netlify, Vite `base` is `/planner/` so JS/CSS/images load correctly from the subpath.
## How discovery & itineraries work

1. **Wikidata SPARQL** — national parks and UNESCO World Heritage sites matching your region filter  
2. **Wikipedia** — page summaries + real photos (Commons); Commons search fallback when a page has no image  
3. **City seeds** — additional real city Wikipedia titles enriched live  
4. **On itinerary build** — classic named corridors (e.g. Yosemite Happy Isles → Little Yosemite Valley → Sunrise → Tuolumne), OSM Overpass within a tight radius of the park center, Wikidata/Wikipedia trails, Wikivoyage attractions  
5. **Curated seed set** — original destinations remain as merge/fallback  

Multi-night plans use **real trail and camp names** on a geographically coherent chain. If no credible chain exists, the UI says so and falls back to named day hikes — never “Camp 1 / Camp 2”. City days use themed neighborhoods and each attraction appears once.

Transport blurbs are cleaned to **1–2 lines**: nearest airport (IATA), drive/shuttle, and entrance.

### Optional AI key (final itinerary composition)

No key is required. When a key is set, the server uses it for **final day-by-day composition** from the retrieved, cleaned facts (routes, segments, attractions, transport) — not free invention.

`/api/itinerary` returns:
- `aiAvailable` — key present
- `aiUsed` — Groq/OpenAI composed the days
- `aiError` — safe failure reason when `aiUsed` is false (never includes the key)
- `aiModel` — model id actually used

`GET /api/ai-status` returns `{ aiAvailable, model, models, preferred, provider, error }` (never the key). Useful to see which Groq models the key can access.

**Locally** — export before `npm run dev`:

```bash
export GROQ_API_KEY=your_key_here   # preferred (free-tier friendly)
# or
export OPENAI_API_KEY=your_key_here
```

Optional: `GROQ_MODEL` (pin a model; otherwise auto-pick from Groq `/models` against a preference list such as `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `llama-3.1-8b-instant`, …), `OPENAI_MODEL` (default `gpt-4o-mini`), `AI_TIMEOUT_MS` (default `12000`).

On HTTP 404 / decommissioned model, the server retries once with the next preferred model. If `response_format: json_object` is unsupported, it falls back to prompt-only JSON and parses the first object in the reply.

**Netlify** — Site configuration → Environment variables → Add:

| Variable | Where |
| --- | --- |
| `GROQ_API_KEY` or `OPENAI_API_KEY` | [Netlify Dashboard](https://app.netlify.com) → your site → **Site configuration** → **Environment variables** → **Add a variable** (scope: **Functions**, and include **Deploy Previews** if you want AI on PR previews) |
| `GROQ_MODEL` (optional) | Same place — pin a model your key can access |

Redeploy after adding the key so `netlify/functions/itinerary.mjs` (proxied at `/api/itinerary`) can read it. `netlify.toml` does not store secrets.

Enrichment keeps Overpass ≤ ~8s and Groq ≤ ~12s, skips OSM when a classic corridor exists, and falls back to the non-AI plan instead of hitting Netlify’s sandbox timeout.

## Flow

1. **Preferences** — budget, nights, location, activity weight sliders  
2. **Places** — ranked live + curated matches with photos, match %, cost estimates  
3. **Itinerary** — day-by-day plan; backpacking includes per-day segments with named trailheads/camps when available  
