import { useEffect, useState, useSyncExternalStore } from 'react';

// One sample per second from /api/live. Rates are bytes/s, pings are ms; null = no data / no reply.
export type Sample = {
  t: number;
  rx: number | null;
  tx: number | null;
  wanRx: number | null; // whole home, from the router over UPnP; null until it's found
  wanTx: number | null;
  conns: number | null;
  router: number | null;
  internet: number | null;
  devices: Record<string, number | null>;
  connections: Connection[] | null; // refreshed every 3s; null where no tool can list them
  pihole: Pihole | null; // refreshed every 10s; null when no Pi-hole was found
};

export type Pihole =
  | { host: string; admin: string; status: 'needs-password' }
  | { host: string; admin: string; status: 'error'; message: string }
  | {
      host: string; admin: string; status: 'ok'; blocking: string;
      total: number; blocked: number; percent: number; listed: number | null; clients: number | null;
      topBlocked: { domain: string; count: number }[];
      history: { t: number; total: number; blocked: number }[]; // 10-minute buckets, last 24h
    };

// Established TCP connections leaving this computer, merged per app + host + port.
export type Connection = {
  app: string | null; // null in Docker: the container can't see host process names
  pid: number | null;
  host: string;
  port: number;
  count: number;
  name: string | null; // device name on your network, or reverse-DNS hostname
  local: boolean; // the other end is a device on your network
};

export const WINDOW = 60; // seconds of history kept and charted

let samples: Sample[] = [];
const subs = new Set<() => void>();
let source: EventSource | null = null;

function subscribe(cb: () => void) {
  subs.add(cb);
  if (!source) {
    source = new EventSource('/api/live');
    source.onmessage = e => {
      samples = [...samples.slice(1 - WINDOW), JSON.parse(e.data)];
      subs.forEach(f => f());
    };
  }
  return () => {
    subs.delete(cb);
    if (!subs.size) { source?.close(); source = null; }
  };
}

export const useSamples = () => useSyncExternalStore(subscribe, () => samples);

// Devices that didn't answer their last ping, as a stable string so the 3D scene only re-renders when it changes.
export const useSilent = () => useSyncExternalStore(subscribe, () => {
  const d = samples.at(-1)?.devices ?? {};
  return Object.keys(d).filter(ip => d[ip] === null).sort().join(',');
});

export const useLatest = () => useSyncExternalStore(subscribe, () => samples.at(-1));

// ---- History from the server: numeric series averaged per bucket, keyed like the Sample fields ----
// Device pings are keyed `dev:<ip>`. A null value means no data, or no ping reply in that bucket.
export type Range = '60s' | '10m' | '24h';
export type History = { step: number; max: number; points: ({ t: number } & Record<string, number | null>)[] };
const REFRESH: Record<Range, number> = { '60s': 1000, '10m': 10_000, '24h': 60_000 };

export function useHistory(range: Range) {
  const [data, setData] = useState<History>();
  useEffect(() => {
    let alive = true;
    const load = () => fetch(`/api/history?range=${range}`).then(r => r.json()).then(d => { if (alive) setData(d); }, () => {});
    load();
    const id = setInterval(load, REFRESH[range]);
    return () => { alive = false; clearInterval(id); };
  }, [range]);
  return data;
}
