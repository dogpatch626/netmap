import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { buildApp } from './server/app.ts';
import { loadConfig } from './server/config.ts';

export default defineConfig({
  plugins: [
    react(),
    {
      // Dev: serve the real API from Vite's own server, so `npm run dev` is one process.
      name: 'netmap-api',
      async configureServer(server) {
        try { process.loadEnvFile(); } catch {}
        const app = buildApp({ config: loadConfig(), distDir: null });
        await app.ready();
        server.middlewares.use((req, res, next) => (req.url?.startsWith('/api/') ? app.routing(req, res) : next()));
        server.httpServer?.once('close', () => void app.close());
      },
    },
  ],
  publicDir: false,
  build: { chunkSizeWarningLimit: 2500 }, // three.js is big; fine for a local tool
});
