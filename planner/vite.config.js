import { defineConfig } from 'vite';
import { discoverApiPlugin } from './vite-plugin-discover.js';

// On Netlify the planner is published at /planner/. Locally `npm run dev` stays at /.
const base = process.env.NETLIFY ? '/planner/' : './';

export default defineConfig({
  base,
  root: '.',
  plugins: [discoverApiPlugin()],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
});
