// Wire types shared by the server and the UI. Keep this file type-only so both sides can import it.

export type Kind = 'internet' | 'gateway' | 'this machine' | 'device';
export type GraphNode = { id: string; kind: Kind; name?: string | null; ip?: string; mac?: string; pihole?: boolean };
export type GraphLink = { source: string; target: string };
export type Graph = { nodes: GraphNode[]; links: GraphLink[]; scannedAt: string };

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

export type Pihole =
  | { host: string; admin: string; status: 'needs-password' }
  | { host: string; admin: string; status: 'error'; message: string }
  | {
      host: string; admin: string; status: 'ok'; blocking: string;
      total: number; blocked: number; percent: number; listed: number | null; clients: number | null;
      topBlocked: { domain: string; count: number }[];
      history: { t: number; total: number; blocked: number }[]; // 10-minute buckets, last 24h
    };

// One sample per second on /api/live. Rates are bytes/s, pings are ms; null = no data / no reply.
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
  connections: Connection[] | null; // refreshed every 3s while a page is open
  pihole: Pihole | null; // refreshed every 10s while a page is open; null when no Pi-hole was found
};

export type Range = '60s' | '10m' | '24h';
// Numeric series averaged per bucket, keyed like the Sample fields; device pings are keyed `dev:<ip>`.
export type HistoryPoint = { t: number } & Record<string, number | null>;
export type History = { step: number; max: number; points: HistoryPoint[] };
