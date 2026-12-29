// Pi-hole (v6 API): found by its unauthenticated /api/auth reply, read with PIHOLE_PASSWORD.
import type { GraphNode, Pihole } from '../shared/types.ts';

export const isPiholeAuth = (body: string) => /"session"\s*:\s*\{/.test(body) && /"totp"\s*:/.test(body);

// Detection makes no assumptions about where it runs: every device the scan found (including this host) is asked,
// on 80 and on 8080 (the usual Docker mapping when 80 is taken). Anything else: set PIHOLE_URL.
export async function findPihole(nodes: GraphNode[]) {
  const bases = nodes.filter(n => n.ip).flatMap(n => [`http://${n.ip}`, `http://${n.ip}:8080`]);
  const hits = await Promise.all(bases.map(b =>
    fetch(`${b}/api/auth`, { signal: AbortSignal.timeout(1500) }).then(r => r.text()).then(isPiholeAuth, () => false)));
  return bases.find((_, i) => hits[i]) ?? null;
}

// One API session, reused; logs in again only when Pi-hole says the session expired.
export function createPiholeClient(baseUrl: string, password: string | null) {
  let sid: string | null = null, authBlockedUntil = 0, history: { t: number; total: number; blocked: number }[] = [];
  const host = new URL(baseUrl).hostname, admin = `${baseUrl}/admin/`;
  let lastAuthError = '';
  // Pi-hole says why a login failed; "seats exceeded" means every API session is taken, not a bad password.
  const authError = (j: { error?: { key?: string; message?: string } }) => {
    const key = j.error?.key ?? '', msg = j.error?.message ?? '';
    return /seats/i.test(key + msg)
      ? 'Pi-hole has no free API sessions (too many open logins). They expire after 30 minutes, or raise webserver.api.max_sessions in Pi-hole.'
      : 'Pi-hole rejected the password. Check PIHOLE_PASSWORD.';
  };

  // Parallel requests share one login, so a poll costs Pi-hole one session, not three.
  let loggingIn: Promise<void> | null = null;
  async function login() {
    // A wrong password would otherwise retry every poll; Pi-hole rate-limits logins, so back off a minute.
    if (Date.now() < authBlockedUntil) throw new Error(lastAuthError);
    const j = await fetch(`${baseUrl}/api/auth`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }), signal: AbortSignal.timeout(3000),
    }).then(r => r.json());
    if (!j.session?.valid) { lastAuthError = authError(j); authBlockedUntil = Date.now() + 60_000; throw new Error(lastAuthError); }
    sid = j.session.sid;
  }

  async function get(path: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!sid) await (loggingIn ??= login().finally(() => { loggingIn = null; }));
      const r = await fetch(`${baseUrl}/api${path}`, { headers: { 'x-ftl-sid': sid! }, signal: AbortSignal.timeout(3000) });
      if (r.status === 401) { sid = null; continue; }
      if (!r.ok) throw new Error(`Pi-hole answered ${r.status} for ${path}.`);
      return r.json();
    }
    throw new Error('Pi-hole kept refusing the session.');
  }

  return {
    baseUrl,
    // Free the API session on shutdown; Pi-hole only allows a few (16 by default) at once.
    async logout() {
      if (!sid) return;
      await fetch(`${baseUrl}/api/auth`, { method: 'DELETE', headers: { 'x-ftl-sid': sid }, signal: AbortSignal.timeout(1000) }).catch(() => {});
      sid = null;
    },
    async stats(withHistory: boolean): Promise<Pihole> {
      if (!password) return { host, admin, status: 'needs-password' };
      try {
        const [sum, blocking, top] = await Promise.all([get('/stats/summary'), get('/dns/blocking'), get('/stats/top_domains?blocked=true&count=5')]);
        if (withHistory) history = (await get('/history')).history.map((h: { timestamp: number; total: number; blocked: number }) => ({ t: h.timestamp * 1000, total: h.total, blocked: h.blocked }));
        return {
          host, admin, status: 'ok', blocking: blocking.blocking,
          total: sum.queries.total, blocked: sum.queries.blocked, percent: sum.queries.percent_blocked,
          listed: sum.gravity?.domains_being_blocked ?? null, clients: sum.clients?.active ?? null,
          topBlocked: top.domains.map((d: { domain: string; count: number }) => ({ domain: d.domain, count: d.count })), history,
        };
      } catch (e) {
        return { host, admin, status: 'error', message: e instanceof Error ? e.message : String(e) };
      }
    },
  };
}
export type PiholeClient = ReturnType<typeof createPiholeClient>;
