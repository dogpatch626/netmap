// Owns the network state: the scanned graph, the once-a-second sampler and its history.
// Sampling starts with the first page (or history request) and then keeps going so the long ranges fill in.
import type { Graph, History, Range, Sample } from '../shared/types.ts';
import type { Config } from './config.ts';
import { createHistory } from './history.ts';
import { createConnectionLister } from './net/connections.ts';
import { findLan, type Lan } from './net/lan.ts';
import { ping } from './net/ping.ts';
import { scanLan } from './net/scan.ts';
import { counterRate, ifaceBytes, type Bytes } from './net/traffic.ts';
import { createWanCounter } from './net/upnp.ts';
import { createPiholeClient, findPihole, type PiholeClient } from './pihole.ts';

export type Monitor = {
  graph(rescan?: boolean): Promise<Graph>;
  history(range: Range): History;
  subscribe(listener: (s: Sample) => void): () => void; // also starts the sampler
  start(): void;
  stop(): Promise<void>;
};
type Log = { warn(obj: unknown, msg?: string): void };

export function createMonitor(config: Config, log: Log): Monitor {
  const history = createHistory();
  const wan = createWanCounter();
  const listConnections = createConnectionLister();
  const listeners = new Set<(s: Sample) => void>();

  let home: Lan | null = null;
  let pihole: PiholeClient | null = null;
  let scanning: Promise<Graph> | null = null;
  let timer: NodeJS.Timeout | null = null, busy = false, ticks = 0;
  let prev: (Bytes & { t: number }) | null = null, prevWan: (Bytes & { t: number }) | null = null;
  const latest: Pick<Sample, 'router' | 'internet' | 'devices' | 'connections' | 'pihole'> =
    { router: null, internet: null, devices: {}, connections: null, pihole: null };

  async function scan() {
    home = await findLan();
    if (!home) throw new Error('No IPv4 network interface found. In Docker, run with host networking (see README).');
    const g = await scanLan(home);
    const url = config.piholeUrl ?? await findPihole(g.nodes);
    pihole = url ? (pihole?.baseUrl === url ? pihole : createPiholeClient(url, config.piholePassword)) : null;
    const node = url ? g.nodes.find(n => n.id === new URL(url).hostname) : undefined;
    if (node) node.pihole = true;
    return g;
  }

  function graph(rescan = false) {
    if (!scanning || rescan) {
      const p = scan();
      scanning = p;
      p.catch(() => { if (scanning === p) scanning = null; }); // a failed scan is retried on the next request
    }
    return scanning;
  }

  async function tick() {
    home ??= await findLan();
    const gw = home?.gw, viewers = listeners.size > 0;
    const g = await scanning?.catch(() => null) ?? null;
    // Slow work updates `latest` in the background so a late reply never delays the tick.
    if (ticks % 2 === 0) {
      if (gw) ping(gw).then(ms => { latest.router = ms; });
      ping(config.pingTarget).then(ms => { latest.internet = ms; });
    }
    if (ticks % 5 === 0) {
      for (const n of g?.nodes ?? []) if (n.kind === 'device' && n.ip) ping(n.ip).then(ms => { latest.devices[n.ip!] = ms; });
    }
    // The connection list (lsof) and Pi-hole stats only matter while a page is open.
    if (viewers && ticks % 3 === 0) listConnections(g).then(list => { latest.connections = list; });
    if (viewers && ticks % 10 === 0 && pihole) pihole.stats(ticks % 60 === 0).then(p => { latest.pihole = p; });
    if (!pihole) latest.pihole = null;
    ticks++;

    const [bytes, wanBytes] = await Promise.all([home ? ifaceBytes(home.iface) : null, wan.read(gw)]);
    const t = Date.now();
    const rate = (k: keyof Bytes) => (bytes && prev ? Math.max(0, (bytes[k] - prev[k]) / ((t - prev.t) / 1000)) : null);
    const wanRate = (k: keyof Bytes) => (wanBytes && prevWan ? counterRate(wanBytes[k], prevWan[k], (t - prevWan.t) / 1000) : null);
    const sample: Sample = {
      t, rx: rate('rx'), tx: rate('tx'), wanRx: wanRate('rx'), wanTx: wanRate('tx'),
      conns: viewers ? latest.connections?.reduce((n, c) => n + c.count, 0) ?? null : null,
      ...latest, devices: { ...latest.devices },
    };
    prev = bytes && { t, ...bytes };
    prevWan = wanBytes && { t, ...wanBytes };
    history.record(sample);
    for (const l of listeners) l(sample);
  }

  function start() {
    if (timer) return;
    void graph();
    const safeTick = async () => {
      if (busy) return; // skip a beat rather than pile up if the system is slow
      busy = true;
      try { await tick(); } catch (e) { log.warn({ err: e }, 'sampler tick failed'); } finally { busy = false; }
    };
    timer = setInterval(safeTick, 1000);
    void safeTick();
  }

  return {
    graph,
    history: range => history.get(range),
    subscribe(listener) {
      listeners.add(listener);
      wan.retry(); // a failed router discovery gets another go when a page opens
      start();
      return () => listeners.delete(listener);
    },
    start,
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      listeners.clear();
      await pihole?.logout();
    },
  };
}
