#!/usr/bin/env bash
# Build a single publish directory:
#   site/index.html     → Colorado Springs trip page (unchanged)
#   site/planner/*      → Vite production build of WanderWeight
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "==> Running planner unit tests…"
node planner/server/prefs.test.mjs
node planner/server/scoring-improve.test.mjs
node planner/server/antigua-quality.test.mjs
node planner/server/ai.test.mjs
node planner/server/drive-explore.test.mjs
node planner/server/lookup-antigua.test.mjs
node planner/server/stop-kinds.test.mjs
node planner/server/planner-leftovers.test.mjs
node planner/server/filler-blocks.test.mjs
node planner/server/enrich-cache.test.mjs
node planner/server/thin-enrich-seeds.test.mjs
node planner/server/glacier-aliases.test.mjs
node planner/src/lib/explore.test.mjs

echo "==> Building planner (Vite)…"
cd planner
npm ci
# NETLIFY=true → vite base '/planner/' (set by Netlify; also force here)
NETLIFY="${NETLIFY:-true}" NODE_ENV=production npm run build
cd "$ROOT"

echo "==> Assembling publish dir (site/)…"
rm -rf site
mkdir -p site/planner

# Root trip page only (self-contained HTML)
cp index.html site/index.html

# Built planner assets under /planner/
cp -a planner/dist/. site/planner/

echo "==> Publish tree:"
find site -maxdepth 3 -type f | head -40
echo "Done."
