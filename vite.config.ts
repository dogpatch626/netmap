import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// @ts-expect-error plain JS module
import { api, history, live } from './server.mjs';

export default defineConfig({
  plugins: [
    react(),
    // Dev: run the real scanner inside Vite's server, so `npm run dev` is one process.
    { name: 'netmap-api', configureServer: s => void s.middlewares.use('/api/graph', api).use('/api/live', live).use('/api/history', history) },
  ],
  publicDir: false,
  build: { chunkSizeWarningLimit: 2500 }, // three.js is big; fine for a local tool
});
