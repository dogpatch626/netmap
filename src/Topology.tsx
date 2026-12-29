import type { KeyboardEvent } from 'react';
import { ICON, STYLE, iconFor, labelOf, shortLabel, type Graph, type Node } from './model';
import { bits, ms } from './format';
import type { Sample } from './live';

// Flat left-to-right diagram: Internet -> router -> devices (in columns of up to PER_COL).
const ROW = 50, COL_W = 330, PER_COL = 5;

// Line width follows traffic (bytes/s) on a log scale, so a busy link reads thicker without swamping the rest.
const thickness = (bps: number | null) => Math.min(6, 1.5 + Math.log10(1 + (bps ?? 0) / 50_000) * 1.6);
const curve = (ax: number, ay: number, bx: number, by: number) => {
  const mx = (ax + bx) / 2;
  return `M${ax},${ay} C${mx},${ay} ${mx},${by} ${bx},${by}`;
};

function Ring({ n, x, y, r, quiet, selected, dim }: { n: Node; x: number; y: number; r: number; quiet: boolean; selected: boolean; dim: boolean }) {
  const color = STYLE[n.kind].color;
  const s = r * 1.05;
  return (
    <g opacity={dim ? 0.25 : 1}>
      {selected && <circle cx={x} cy={y} r={r + 7} className="topo-selected" />}
      <circle cx={x} cy={y} r={r} className="topo-ring" stroke={color} opacity={quiet ? 0.55 : 1} />
      <path d={ICON[iconFor(n)]} transform={`translate(${x - s / 2},${y - s / 2}) scale(${s / 24})`}
        className="topo-icon" stroke={quiet ? 'var(--text-muted)' : color} strokeWidth={(24 / s) * 1.6} />
      {quiet && <circle cx={x + r * 0.75} cy={y - r * 0.75} r={4.5} className="topo-badge" />}
    </g>
  );
}

export function Topology({ graph, live, silent, selectedId, matches, compact, onSelect }: {
  graph: Graph; live: Sample | undefined; silent: Set<string>; selectedId: string | null;
  matches: Set<string> | null; compact: boolean; onSelect: (n: Node) => void;
}) {
  const internet = graph.nodes.find(n => n.kind === 'internet');
  const hub = graph.nodes.find(n => n.kind === 'gateway') ?? graph.nodes.find(n => n.kind === 'this machine');
  const devices = graph.nodes
    .filter(n => n !== internet && n !== hub)
    .sort((a, b) => Number(b.kind === 'this machine') - Number(a.kind === 'this machine'));

  const rows = Math.max(1, Math.min(PER_COL, devices.length));
  const cols = Math.max(1, Math.ceil(devices.length / PER_COL));
  const H = Math.max(200, rows * ROW + 50), cy = H / 2;
  const ix = 70, rx = compact ? 50 : 330, dx = compact ? 150 : 610;
  const W = dx + (compact ? 210 : cols * COL_W);
  const pos = (i: number) => {
    const col = Math.floor(i / PER_COL), inCol = Math.min(PER_COL, devices.length - col * PER_COL);
    return { x: dx + col * COL_W, y: cy + ((i % PER_COL) - (inCol - 1) / 2) * ROW };
  };

  const isQuiet = (n: Node) => !!n.ip && silent.has(n.ip);
  const isDim = (n: Node) => !!matches && !matches.has(n.id);
  const press = (n: Node) => ({
    role: 'button', tabIndex: 0, 'aria-label': `${STYLE[n.kind].title}: ${labelOf(n)}`, className: 'topo-node',
    onClick: () => onSelect(n),
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(n); } },
  });
  const status = (n: Node) => {
    if (isQuiet(n)) return 'Not responding';
    if (n.kind === 'this machine') return live?.rx != null ? `↓ ${bits(live.rx)}  ↑ ${bits(live.tx)}` : 'This computer';
    const p = live?.devices[n.ip ?? ''];
    return p != null ? ms(p) : '';
  };

  const wanBps = live?.wanRx != null ? live.wanRx + (live.wanTx ?? 0) : null;
  const meBps = live?.rx != null ? live.rx + (live.tx ?? 0) : null;

  return (
    <svg className="topo" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMinYMid meet" role="group" aria-label="Network map">
      {/* links first, so nodes sit on top */}
      {internet && hub && !compact && (
        <g>
          <path d={curve(ix + 28, cy, rx - 34, cy)} className="topo-link" strokeWidth={thickness(wanBps)} />
          {(wanBps ?? 0) > 2000 && <path d={curve(ix + 28, cy, rx - 34, cy)} className="topo-flow" strokeWidth={thickness(wanBps)} />}
          {wanBps != null && <text x={(ix + rx) / 2} y={cy - 14} className="topo-sub" textAnchor="middle">↓ {bits(live!.wanRx)}   ↑ {bits(live!.wanTx)}</text>}
        </g>
      )}
      {hub && devices.map((d, i) => {
        const p = pos(i), quiet = isQuiet(d);
        const bps = d.kind === 'this machine' ? meBps : null;
        const path = curve(rx + 34, cy, p.x - 20, p.y);
        return (
          <g key={d.id} opacity={isDim(d) ? 0.25 : 1}>
            <path d={path} className={quiet ? 'topo-link quiet' : 'topo-link'} strokeWidth={quiet ? 1.5 : thickness(bps)} />
            {(bps ?? 0) > 2000 && <path d={path} className="topo-flow" strokeWidth={thickness(bps)} />}
          </g>
        );
      })}

      {internet && !compact && (
        <g {...press(internet)}>
          <Ring n={internet} x={ix} y={cy} r={26} quiet={false} selected={selectedId === internet.id} dim={isDim(internet)} />
          <text x={ix} y={cy + 44} className="topo-name" textAnchor="middle">Internet</text>
          <text x={ix} y={cy + 59} className="topo-sub" textAnchor="middle">{live?.internet != null ? ms(live.internet) : ''}</text>
        </g>
      )}
      {hub && (
        <g {...press(hub)}>
          <Ring n={hub} x={rx} y={cy} r={compact ? 24 : 30} quiet={isQuiet(hub)} selected={selectedId === hub.id} dim={isDim(hub)} />
          <text x={rx} y={cy + (compact ? 42 : 50)} className="topo-name" textAnchor="middle">{shortLabel(hub)}</text>
          <text x={rx} y={cy + (compact ? 56 : 65)} className="topo-sub" textAnchor="middle">
            {[!compact && hub.ip, live?.router != null && ms(live.router)].filter(Boolean).join(' · ')}
          </text>
        </g>
      )}
      {devices.map((d, i) => {
        const p = pos(i), quiet = isQuiet(d);
        const name = labelOf(d);
        return (
          <g key={d.id} {...press(d)}>
            <rect x={p.x - 22} y={p.y - 22} width={(compact ? 210 : COL_W) - 30} height={44} className="topo-hit" />
            <Ring n={d} x={p.x} y={p.y} r={16} quiet={quiet} selected={selectedId === d.id} dim={isDim(d)} />
            <g opacity={isDim(d) ? 0.25 : 1}>
              <text x={p.x + 28} y={p.y - 2} className={quiet ? 'topo-name quiet' : 'topo-name'}>{name.length > 26 ? name.slice(0, 25) + '…' : name}</text>
              <text x={p.x + 28} y={p.y + 13} className={quiet ? 'topo-sub bad' : 'topo-sub'}>
                {[!compact && d.name && d.ip, d.pihole && 'Pi-hole', status(d)].filter(Boolean).join(' · ')}
              </text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
