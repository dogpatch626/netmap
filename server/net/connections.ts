// Open TCP connections: which app talks to what.
import dns from 'node:dns/promises';
import type { Connection, Graph } from '../../shared/types.ts';
import { run } from './exec.ts';

type RawConnection = { app: string | null; pid: number | null; host: string; port: number };

const splitHostPort = (s: string) => {
  const m = s.match(/^\[?(.*?)\]?:(\d+)$/);
  return m ? { host: m[1].replace(/^::ffff:/, ''), port: Number(m[2]) } : null;
};
const isLoopback = (h: string) => h.startsWith('127.') || h === '::1';

// lsof names the owning app (macOS, and Linux where it's installed). `+c 0` keeps full names, spaces as \x20.
export function parseLsof(text: string): RawConnection[] {
  return text.split('\n').flatMap(line => {
    const m = line.match(/^(\S+)\s+(\d+)\s.*\sTCP\s+(\S+)->(\S+)\s+\(ESTABLISHED\)/);
    const remote = m && splitHostPort(m[4]);
    return m && remote ? [{ app: m[1].replace(/\\x20/g, ' '), pid: Number(m[2]), ...remote }] : [];
  });
}

// Fallback (busybox in Docker): addresses only. Its PID column can't see host processes anyway.
export function parseNetstat(text: string): RawConnection[] {
  return text.split('\n').filter(l => l.includes('ESTABLISHED')).flatMap(l => {
    const remote = splitHostPort(l.trim().split(/\s+/)[4] ?? '');
    return remote ? [{ app: null, pid: null, ...remote }] : [];
  });
}

// Merge sockets from the same app to the same host:port, and drop loopback (apps talking to themselves).
export function groupConnections(list: RawConnection[]) {
  const by = new Map<string, RawConnection & { count: number }>();
  for (const c of list) {
    if (isLoopback(c.host)) continue;
    const k = `${c.app}|${c.host}|${c.port}`;
    by.set(k, { ...c, count: (by.get(k)?.count ?? 0) + 1 });
  }
  return [...by.values()].sort((a, b) => (a.app ?? '~').localeCompare(b.app ?? '~') || a.host.localeCompare(b.host) || a.port - b.port);
}

// Lists connections with friendly names: device names from the scan, else reverse DNS (looked up in the background).
export function createConnectionLister() {
  // ponytail: cache never expires; fine for weeks of uptime, add a TTL if names go stale.
  const rdns = new Map<string, string | null>();
  const hostnameOf = (ip: string) => {
    if (!rdns.has(ip) && !ip.startsWith('fe80')) {
      rdns.set(ip, null);
      dns.reverse(ip).then(names => rdns.set(ip, names[0] ?? null), () => {});
    }
    return rdns.get(ip) ?? null;
  };

  return async (graph: Graph | null): Promise<Connection[] | null> => {
    const raw = await run('lsof', ['-nP', '+c', '0', '-iTCP', '-sTCP:ESTABLISHED']).then(r => parseLsof(r.stdout), () => null)
      ?? await run('netstat', ['-tn']).then(r => parseNetstat(r.stdout), () => null)
      ?? await run('netstat', ['-an']).then(r => parseNetstat(r.stdout), () => null);
    if (!raw) return null;
    const devices = new Map((graph?.nodes ?? []).filter(n => n.ip).map(n => [n.ip!, n.name ?? n.ip!]));
    return groupConnections(raw).map(c => ({ ...c, name: devices.get(c.host) ?? hostnameOf(c.host), local: devices.has(c.host) }));
  };
}
