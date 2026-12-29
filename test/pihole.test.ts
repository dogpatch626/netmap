// The Pi-hole client against a fake Pi-hole: sessions are scarce (16 by default), so count them.
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createPiholeClient } from '../server/pihole.ts';

function fakePihole({ seatsLeft = 16 } = {}) {
  const state = { logins: 0, logouts: 0, seatsLeft };
  const server = http.createServer((req, res) => {
    const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/api/auth' && req.method === 'POST') {
      if (state.seatsLeft <= 0) return json(429, { error: { key: 'api_seats_exceeded', message: 'API seats exceeded' } });
      state.logins++; state.seatsLeft--;
      return json(200, { session: { valid: true, sid: `sid-${state.logins}` } });
    }
    if (req.url === '/api/auth' && req.method === 'DELETE') { state.logouts++; state.seatsLeft++; return res.writeHead(204).end(); }
    if (req.headers['x-ftl-sid'] !== `sid-${state.logins}`) return json(401, {});
    if (req.url === '/api/stats/summary') return json(200, { queries: { total: 19, blocked: 9, percent_blocked: 47.4 }, gravity: { domains_being_blocked: 77188 }, clients: { active: 1 } });
    if (req.url === '/api/dns/blocking') return json(200, { blocking: 'enabled' });
    if (req.url?.startsWith('/api/stats/top_domains')) return json(200, { domains: [{ domain: 'doubleclick.net', count: 3 }] });
    if (req.url === '/api/history') return json(200, { history: [{ timestamp: 1, total: 5, blocked: 2 }] });
    json(404, {});
  });
  return new Promise<{ url: string; state: typeof state; close: () => void }>(resolve =>
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, state, close: () => server.close() })));
}

test('one login serves parallel requests and later polls; logout frees the session', async () => {
  const pi = await fakePihole();
  const client = createPiholeClient(pi.url, 'secret');
  const first = await client.stats(true);
  await client.stats(false);
  assert.equal(first.status, 'ok');
  assert.equal(first.status === 'ok' && first.percent, 47.4);
  assert.equal(pi.state.logins, 1);
  await client.logout();
  assert.equal(pi.state.logouts, 1);
  pi.close();
});

test('running out of API sessions is reported as that, not as a bad password', async () => {
  const pi = await fakePihole({ seatsLeft: 0 });
  const res = await createPiholeClient(pi.url, 'secret').stats(false);
  assert.equal(res.status, 'error');
  assert.match(res.status === 'error' ? res.message : '', /no free API sessions/);
  pi.close();
});

test('no password: found, but asks for one instead of logging in', async () => {
  const pi = await fakePihole();
  assert.equal((await createPiholeClient(pi.url, null).stats(false)).status, 'needs-password');
  assert.equal(pi.state.logins, 0);
  pi.close();
});
