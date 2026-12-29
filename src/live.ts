import { useSyncExternalStore } from 'react';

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
