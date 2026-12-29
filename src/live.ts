import { useEffect, useState, useSyncExternalStore } from 'react';

import type { History, Range, Sample } from '../shared/types.ts';
export type { Connection, History, Pihole, Range, Sample } from '../shared/types.ts';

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
