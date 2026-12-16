import { defineConfig } from 'vite';
import { discoverApiPlugin } from './vite-plugin-discover.js';

export default defineConfig({
  // Relative base so the app works when opened from a subpath or file-like host.
  base: './',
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
