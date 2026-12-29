import { useState, type PointerEvent } from 'react';
import { useSamples, WINDOW, type Connection, type Sample } from './live';

type Series = { name: string; color: string; values: (number | null)[] };

// Validated with the dataviz palette checker against the black panel (#0b0b0b): lightness band, CVD and contrast pass.
// Hues follow the entity: router = the router's yellow, internet = the internet node's pink.
const C = { down: '#2b8fc0', up: '#d9701f', router: '#b08a0a', internet: '#d9488f' };

export const bits = (b: number | null) => {
  if (b == null) return '–';
  const v = b * 8;
  return v < 1e3 ? `${v.toFixed(0)} b/s` : v < 1e6 ? `${(v / 1e3).toFixed(1)} kb/s` : `${(v / 1e6).toFixed(1)} Mb/s`;
};
const ms = (v: number | null) => (v == null ? 'no reply' : `${v < 10 ? v.toFixed(1) : v.toFixed(0)} ms`);
const niceMax = (v: number) => {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map(m => m * p).find(m => m >= v)!;
};

const W = 300, H = 96, PAD = { l: 44, r: 6, t: 6, b: 6 };

function LineChart({ title, series, times, format, legend = series.length > 1 }: {
  title: string; series: Series[]; times: number[]; format: (v: number | null) => string; legend?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const nums = series.flatMap(s => s.values).filter((v): v is number => v != null);
  const max = niceMax(Math.max(1e-9, ...nums, format === ms ? 5 : 125)); // floor: 5 ms / 1 kb/s so idle noise stays flat
  const offset = WINDOW - times.length; // newest sample sits on the right edge
  const x = (i: number) => PAD.l + ((offset + i) / (WINDOW - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b);
  const path = (vals: (number | null)[]) =>
    vals.reduce((d, v, i) => (v == null ? d : d + `${d && vals[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`), '');

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (WINDOW - 1)) - offset;
    setHover(i >= 0 && i < times.length ? i : null);
  };
  const latest = times.length - 1;
  const at = hover ?? latest;
  const summary = series.map(s => `${s.name} ${format(s.values[latest] ?? null)}`).join(', ');

  return (
    <figure className="chart">
      <figcaption className="chart-head">
        <span className="chart-title">{title}</span>
        {hover != null && <span className="chart-when">{Math.round((times[latest] - times[hover]) / 1000)}s ago</span>}
      </figcaption>
      <ul className={legend ? 'chart-legend' : 'chart-legend single'}>
        {series.map(s => (
          <li key={s.name}>
            {legend && <span className="swatch" style={{ background: s.color }} />}
            {legend && <span className="chart-name">{s.name}</span>}
            <span className="chart-value">{times.length ? format(s.values[at] ?? null) : '–'}</span>
          </li>
        ))}
      </ul>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, last ${WINDOW} seconds. Now: ${summary}`}>
        {[0, 0.5, 1].map(f => (
          <g key={f}>
            <line className="grid" x1={PAD.l} x2={W - PAD.r} y1={y(max * f)} y2={y(max * f)} />
            <text className="tick" x={PAD.l - 6} y={y(max * f)} dy="0.32em" textAnchor="end">{f ? format(max * f) : '0'}</text>
          </g>
        ))}
        {series.map(s => (
          <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {hover != null && (
          <g>
            <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={H - PAD.b} />
            {series.map(s => s.values[hover] != null && (
              <circle key={s.name} cx={x(hover)} cy={y(s.values[hover]!)} r={4} fill={s.color} className="hover-dot" />
            ))}
          </g>
        )}
        <rect x={PAD.l} y={0} width={W - PAD.l - PAD.r} height={H} fill="transparent"
          onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
      </svg>
    </figure>
  );
}

const col = <K extends keyof Sample>(s: Sample[], k: K) => s.map(x => x[k]);

export function Stats() {
  const s = useSamples();
  const times = s.map(x => x.t);
  const conns = s.at(-1)?.conns;
  const hasWan = s.some(x => x.wanRx != null);
  return (
    <section className="glass stats" aria-label="Live stats">
      {hasWan ? (
        <LineChart title="Whole home internet" times={times} format={bits} series={[
          { name: 'Download', color: C.down, values: col(s, 'wanRx') },
          { name: 'Upload', color: C.up, values: col(s, 'wanTx') },
        ]} />
      ) : s.length > 0 && <p className="sub">Looking for your router's traffic counters (UPnP)… this can take up to a minute.</p>}
      <LineChart title="This computer's traffic" times={times} format={bits} series={[
        { name: 'Download', color: C.down, values: col(s, 'rx') },
        { name: 'Upload', color: C.up, values: col(s, 'tx') },
      ]} />
      <LineChart title="Ping" times={times} format={ms} series={[
        { name: 'Router', color: C.router, values: col(s, 'router') },
        { name: 'Internet', color: C.internet, values: col(s, 'internet') },
      ]} />
      <Connections count={conns} list={s.at(-1)?.connections ?? null} />
      {!s.length && <p className="sub">Connecting to live stats…</p>}
    </section>
  );
}

export function DevicePing({ ip, router }: { ip: string; router: boolean }) {
  const s = useSamples();
  const values = s.map(x => (router ? x.router : x.devices[ip] ?? null));
  return (
    <LineChart title="Ping" times={s.map(x => x.t)} format={ms} legend={false}
      series={[{ name: 'Ping', color: router ? C.router : C.down, values }]} />
  );
}

const SERVICES: Record<number, string> = {
  22: 'SSH', 53: 'DNS', 80: 'HTTP', 443: 'HTTPS', 587: 'Mail', 993: 'Mail', 3478: 'Calls (STUN)',
  5223: 'Apple push', 5228: 'Google push', 8080: 'HTTP', 8443: 'HTTPS',
};

function Connections({ count, list }: { count: number | null | undefined; list: Connection[] | null }) {
  const [open, setOpen] = useState(false);
  const byApp = new Map<string, Connection[]>();
  for (const c of list ?? []) {
    const app = c.app ?? 'Unknown app';
    byApp.set(app, [...(byApp.get(app) ?? []), c]);
  }
  return (
    <div className="conns">
      <button className="tile" aria-expanded={open} onClick={() => setOpen(!open)} disabled={!list?.length}>
        <span className="tile-value">{count ?? '–'}</span>
        <span className="tile-label">open connections on this computer</span>
        {!!list?.length && <span className="tile-toggle">{open ? 'Hide' : 'Show'}</span>}
      </button>
      {open && (
        <ul className="conn-list">
          {[...byApp].map(([app, conns]) => (
            <li key={app}>
              <h3 className="conn-app">{app}<span className="sub">{conns.reduce((n, c) => n + c.count, 0)}</span></h3>
              <ul>
                {conns.map(c => (
                  <li key={`${c.host}:${c.port}`} className="conn">
                    <span className="conn-host" title={c.host}>{c.name ?? c.host}</span>
                    <span className="sub">
                      {[c.local && 'On your network', SERVICES[c.port] ?? `Port ${c.port}`, c.count > 1 && `${c.count} connections`].filter(Boolean).join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
