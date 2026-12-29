import { defineConfig } from 'vite';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { discoverApiPlugin } from './vite-plugin-discover.js';

// On Netlify the planner is published at /planner/. Locally `npm run dev` stays at /.
// Set VITE_BASE=./ for a native (Capacitor) build.
const base = process.env.VITE_BASE || (process.env.NETLIFY ? '/planner/' : './');

function precachePlugin() {
  let outDir;
  return {
    name: 'wanderweight-precache',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    writeBundle(_opts, bundle) {
      const swPath = resolve(outDir, 'sw.js');
      if (!existsSync(swPath)) return;
      const assets = Object.keys(bundle).filter((f) => /\.(js|css)$/.test(f));
      const version = createHash('sha1').update(assets.join(',')).digest('hex').slice(0, 8);
      const src = readFileSync(swPath, 'utf8')
        .replace('/*__PRECACHE__*/ []', JSON.stringify(assets))
        .replace('wanderweight-shell-v2', `wanderweight-shell-${version}`);
      writeFileSync(swPath, src);
    },
  };
}

export default defineConfig({
  base,
  root: '.',
  plugins: [discoverApiPlugin(), precachePlugin()],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
});
