import { useState, type PointerEvent } from 'react';
import { C, count, ms } from './format';
import { useLatest, WINDOW, type Connection } from './live';

type Series = { name: string; color: string; values: (number | null)[] };
const niceMax = (v: number) => {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map(m => m * p).find(m => m >= v)!;
};


const W = 300, H = 96, PAD = { l: 44, r: 6, t: 6, b: 6 };

const secondsAgo = (ms: number) => `${Math.round(ms / 1000)}s ago`;

export function LineChart({ title, series, times, format, legend = series.length > 1, slots = WINDOW, floor, when = secondsAgo, span = `last ${WINDOW} seconds` }: {
  title: string; series: Series[]; times: number[]; format: (v: number | null) => string; legend?: boolean;
  slots?: number; floor?: number; when?: (msAgo: number) => string; span?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const nums = series.flatMap(s => s.values).filter((v): v is number => v != null);
  const max = niceMax(Math.max(1e-9, ...nums, floor ?? (format === ms ? 5 : 125))); // floor: 5 ms / 1 kb/s so idle noise stays flat
  const offset = slots - times.length; // newest sample sits on the right edge
  const x = (i: number) => PAD.l + ((offset + i) / (slots - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b);
  const path = (vals: (number | null)[]) =>
    vals.reduce((d, v, i) => (v == null ? d : d + `${d && vals[i - 1] != null ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`), '');

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.round(((px - PAD.l) / (W - PAD.l - PAD.r)) * (slots - 1)) - offset;
    setHover(i >= 0 && i < times.length ? i : null);
  };
  const latest = times.length - 1;
  const at = hover ?? latest;
  const summary = series.map(s => `${s.name} ${format(s.values[latest] ?? null)}`).join(', ');

  return (
    <figure className="chart">
      <figcaption className="chart-head">
        <span className="chart-title">{title}</span>
        {hover != null && <span className="chart-when">{when(times[latest] - times[hover])}</span>}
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
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}, ${span}. Now: ${summary}`}>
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

const SERVICES: Record<number, string> = {
  22: 'SSH', 53: 'DNS', 80: 'HTTP', 443: 'HTTPS', 587: 'Mail', 993: 'Mail', 3478: 'Calls (STUN)',
  5223: 'Apple push', 5228: 'Google push', 8080: 'HTTP', 8443: 'HTTPS',
};

export function ConnectionsPanel() {
  const list = useLatest()?.connections ?? null;
  const byApp = new Map<string, Connection[]>();
  for (const c of list ?? []) {
    const app = c.app ?? 'Unknown app';
    byApp.set(app, [...(byApp.get(app) ?? []), c]);
  }
  const total = list?.reduce((n, c) => n + c.count, 0);
  return (
    <section className="card side-card conns" aria-label="Open connections">
      <div className="card-title">
        <span className="label">Open connections</span>
        {list && <span className="sub">{total} across {byApp.size} apps</span>}
      </div>
      {!list && <p className="sub">Listing connections…</p>}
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
    </section>
  );
}

const hoursAgo = (msAgo: number) => {
  const m = Math.round(msAgo / 60000);
  return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`;
};

export function PiholePanel() {
  const p = useLatest()?.pihole;
  if (!p) return null;
  return (
    <section className="card side-card" aria-label="Pi-hole">
      <div className="card-title">
        <span className="label">Pi-hole</span>
        {p.status === 'ok' && <span className={p.blocking === 'enabled' ? 'sub ok' : 'sub bad'}>Blocking {p.blocking === 'enabled' ? 'on' : 'off'}</span>}
        <a className="sub link" href={p.admin} target="_blank" rel="noreferrer">Open admin</a>
      </div>
      {p.status === 'needs-password' && (
        <p className="sub">Found a Pi-hole at {p.host}. To see its stats, set PIHOLE_PASSWORD on the netmap server
          (an app password from Pi-hole's Settings → Web interface / API works).</p>
      )}
      {p.status === 'error' && <p className="error">{p.message}</p>}
      {p.status === 'ok' && (
        <>
          <dl className="pi-stats">
            <div><dt>Queries today</dt><dd>{count(p.total)}</dd></div>
            <div><dt>Blocked</dt><dd>{count(p.blocked)} <span className="sub-inline">{p.percent.toFixed(1)}%</span></dd></div>
            <div><dt>On blocklists</dt><dd>{count(p.listed)}</dd></div>
          </dl>
          {p.total === 0 ? (
            <p className="sub">No devices are using it for DNS yet. Set {p.host} as the DNS server in your router's DHCP settings
              (or on a single device) to start filtering.</p>
          ) : (
            <>
              <LineChart title="Queries, last 24 hours" times={p.history.map(h => h.t)} format={count} slots={144} floor={10}
                when={hoursAgo} span="last 24 hours" series={[
                  { name: 'All', color: C.down, values: p.history.map(h => h.total) },
                  { name: 'Blocked', color: C.up, values: p.history.map(h => h.blocked) },
                ]} />
              {p.topBlocked.length > 0 && (
                <div>
                  <span className="chart-title">Most blocked</span>
                  <ul className="pi-top">
                    {p.topBlocked.map(d => <li key={d.domain}><span className="conn-host">{d.domain}</span><span className="sub">{count(d.count)}</span></li>)}
                  </ul>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
