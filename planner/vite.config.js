import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the app works when opened from a subpath or file-like host.
  base: './',
  root: '.',
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
  },
});
