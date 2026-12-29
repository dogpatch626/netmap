// The HTTP API and the built UI. Build it with buildApp() and either listen (server/index.ts) or mount its
// router inside Vite's dev server (vite.config.ts).
import { existsSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyError } from 'fastify';
import type { Range } from '../shared/types.ts';
import type { Config } from './config.ts';
import { hostAllowed } from './hosts.ts';
import { createMonitor, type Monitor } from './monitor.ts';

// The page only talks to itself; fonts come from Google Fonts.
const CSP = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", // React style={} attributes
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function buildApp({ config, monitor, distDir }: { config: Config; monitor?: Monitor; distDir: string | null }) {
  const app = Fastify({
    logger: { level: config.logLevel },
    logController: new LogController({ disableRequestLogging: true }), // the UI polls every second; log problems, not traffic
  });
  const mon = monitor ?? createMonitor(config, app.log);
  const streams = new Set<ServerResponse>();

  app.addHook('onRequest', async (req, reply) => {
    if (!hostAllowed(req.headers.host, config.allowedHosts)) {
      return reply.code(403).type('text/plain').send('Host not allowed. Open netmap at http://netmap.localhost, by IP address, or add this name to ALLOWED_HOSTS.');
    }
  });
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff').header('referrer-policy', 'no-referrer').header('content-security-policy', CSP);
  });
  app.setErrorHandler((err: FastifyError, req, reply) => {
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err }, 'request failed');
    reply.code(status).send({ error: err.message });
  });
  // preClose runs before Fastify waits for open connections, so long-lived SSE streams don't hold up shutdown.
  app.addHook('preClose', async () => {
    for (const res of streams) res.end();
    await mon.stop();
  });

  app.get('/api/health', async () => ({ ok: true }));

  app.get<{ Querystring: { rescan?: string } }>('/api/graph', {
    schema: { querystring: { type: 'object', properties: { rescan: { type: 'string', enum: ['1', 'true', '0', 'false'] } } } },
  }, async req => mon.graph(req.query.rescan === '1' || req.query.rescan === 'true'));

  app.get<{ Querystring: { range: Range } }>('/api/history', {
    schema: { querystring: { type: 'object', required: ['range'], properties: { range: { type: 'string', enum: ['60s', '10m', '24h'] } } } },
  }, async req => {
    mon.start();
    return mon.history(req.query.range);
  });

  // One sample a second as Server-Sent Events.
  app.get('/api/live', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive',
      'x-content-type-options': 'nosniff',
    });
    streams.add(res);
    const off = mon.subscribe(s => res.write(`data: ${JSON.stringify(s)}\n\n`));
    req.raw.on('close', () => { off(); streams.delete(res); });
  });

  const hasUi = !!distDir && existsSync(`${distDir}/index.html`);
  if (hasUi) app.register(fastifyStatic, { root: distDir!, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: `No API route ${req.method} ${req.url.split('?')[0]}.` });
    if (req.method !== 'GET') return reply.code(404).send({ error: 'Not found.' });
    if (/\.\w+$/.test(req.url.split('?')[0])) return reply.code(404).type('text/plain').send('Not found.'); // a missing file, not a page
    if (!hasUi) return reply.code(503).type('text/plain').send('UI not built. Run: npm run build (or npm run dev).');
    return reply.sendFile('index.html'); // client-side routes fall back to the app
  });

  return app;
}
