// Route tests against a fake monitor, in-process via app.inject() (no network, no real scan).
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Graph } from '../shared/types.ts';
import { buildApp } from '../server/app.ts';
import { loadConfig } from '../server/config.ts';
import type { Monitor } from '../server/monitor.ts';

const graph: Graph = { nodes: [{ id: 'internet', kind: 'internet', name: 'Internet' }], links: [], scannedAt: '2026-01-01T00:00:00.000Z' };

function fakeMonitor(overrides: Partial<Monitor> = {}): Monitor & { rescans: boolean[] } {
  const rescans: boolean[] = [];
  return {
    rescans,
    graph: async (rescan = false) => { rescans.push(rescan); return graph; },
    history: range => ({ step: range === '60s' ? 1000 : 60_000, max: 60, points: [] }),
    subscribe: () => () => {},
    start() {},
    async stop() {},
    ...overrides,
  };
}
const app = (monitor: Monitor = fakeMonitor(), distDir: string | null = null) =>
  buildApp({ config: { ...loadConfig({}), logLevel: 'silent' }, monitor, distDir });

test('health check', async () => {
  const res = await app().inject('/api/health');
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { ok: true });
});

test('graph: cached by default, ?rescan=1 forces a scan', async () => {
  const mon = fakeMonitor(), a = app(mon);
  assert.deepEqual((await a.inject('/api/graph')).json(), graph);
  await a.inject('/api/graph?rescan=1');
  assert.deepEqual(mon.rescans, [false, true]);
});

test('graph: a failed scan is a 500 with a readable message', async () => {
  const res = await app(fakeMonitor({ graph: async () => { throw new Error('No IPv4 network interface found.'); } })).inject('/api/graph');
  assert.equal(res.statusCode, 500);
  assert.deepEqual(res.json(), { error: 'No IPv4 network interface found.' });
});

test('history: range is validated', async () => {
  const a = app();
  assert.equal((await a.inject('/api/history?range=10m')).json().step, 60_000);
  const bad = await a.inject('/api/history?range=1y');
  assert.equal(bad.statusCode, 400);
  assert.match(bad.json().error, /range/);
  assert.equal((await a.inject('/api/history')).statusCode, 400);
});

test('foreign Host headers are refused (DNS rebinding)', async () => {
  const a = app();
  assert.equal((await a.inject({ url: '/api/graph', headers: { host: 'evil.example.com' } })).statusCode, 403);
  assert.equal((await a.inject({ url: '/api/graph', headers: { host: 'netmap.localhost:3000' } })).statusCode, 200);
});

test('security headers are set', async () => {
  const res = await app().inject('/api/health');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.match(String(res.headers['content-security-policy']), /default-src 'self'/);
});

test('unknown API routes are JSON 404s; the UI falls back to index.html', async () => {
  const dist = mkdtempSync(join(tmpdir(), 'netmap-dist-'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>netmap</title>');
  const a = app(fakeMonitor(), dist);
  const api = await a.inject('/api/nope');
  assert.equal(api.statusCode, 404);
  assert.match(api.json().error, /No API route/);
  assert.equal((await a.inject('/assets/missing.js')).statusCode, 404);
  const page = await a.inject('/some/client/route');
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /<title>netmap/);
});

test('without a build, pages explain how to build the UI', async () => {
  const res = await app().inject('/');
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /npm run build/);
});
