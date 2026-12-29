import { Fragment, useState, type PointerEvent } from 'react';
import { ago } from './format';
import type { History, Range } from './live';

// One row per series on a shared time axis. Each lane has its own y-scale; the value on the right follows the crosshair.
export type Lane = {
  key: string; name: string; group: string; color: string;
  format: (v: number | null) => string;
  dot?: string; // device lanes show the node colour instead of a line swatch
  nodeId?: string; // clicking the lane selects this node
  ping?: boolean; // all-null ping lanes render as a "no reply" band
};

const AXIS: Record<Range, string[]> = {
  '60s': ['60 s ago', '45 s', '30 s', '15 s', 'now'],
  '10m': ['10 min ago', '7.5 min', '5 min', '2.5 min', 'now'],
  '24h': ['24 h ago', '18 h', '12 h', '6 h', 'now'],
};
const VW = 1000, VH = 24; // lane viewBox; stretched to the cell with non-scaling strokes

export function Lanes({ data, range, lanes, selectedId, onSelect }: {
  data: History | undefined; range: Range; lanes: Lane[]; selectedId: string | null; onSelect: (id: string) => void;
}) {
  const [hoverT, setHoverT] = useState<number | null>(null);
  if (!data) return <p className="sub">Loading history…</p>;

  const { step, max, points } = data;
  const end = points.at(-1)?.t ?? Date.now();
  const span = (max - 1) * step, start = end - span;
  const x = (t: number) => ((t - start) / span) * VW;
  const hoverIdx = hoverT == null || !points.length ? -1
    : points.reduce((best, p, i) => (Math.abs(p.t - hoverT) < Math.abs(points[best].t - hoverT) ? i : best), 0);
  const at = hoverIdx >= 0 ? hoverIdx : points.length - 1;

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    setHoverT(start + ((e.clientX - box.left) / box.width) * span);
  };

  const pathFor = (key: string, top: number) => {
    let d = '', prevT = -Infinity;
    for (const p of points) {
      const v = p[key];
      if (v == null) { prevT = -Infinity; continue; }
      const cmd = p.t - prevT > step * 1.5 ? 'M' : 'L'; // a gap in sampling breaks the line
      d += `${cmd}${x(p.t).toFixed(1)},${(VH - 2 - (v / top) * (VH - 4)).toFixed(1)}`;
      prevT = p.t;
    }
    return d;
  };

  let lastGroup = '';
  return (
    <div className="lanes" onPointerLeave={() => setHoverT(null)}>
      {hoverIdx >= 0
        ? <div className="lanes-when">{ago(end - points[hoverIdx].t)} · {new Date(points[hoverIdx].t).toLocaleTimeString()}</div>
        : <div className="lanes-when collecting">{points.length < max * 0.9 ? `Collecting history: ${ago(points.length * step).replace(' ago', '')} of ${AXIS[range][0].replace(' ago', '')} so far` : ''}</div>}
      {lanes.map(l => {
        const vals = points.map(p => p[l.key]).filter((v): v is number => v != null);
        const top = Math.max(1e-9, ...vals) * 1.15;
        const none = points.length > 0 && !vals.length;
        const v = points[at]?.[l.key] ?? null;
        const sel = !!l.nodeId && l.nodeId === selectedId;
        const cls = `lane${sel ? ' sel' : ''}${l.nodeId ? ' clickable' : ''}`;
        const select = l.nodeId ? () => onSelect(l.nodeId!) : undefined;
        const newGroup = l.group !== lastGroup;
        lastGroup = l.group;
        return (
          <Fragment key={l.key}>
            {newGroup && <div className="lane-group">{l.group}</div>}
            <div className={`${cls} lane-name`} onClick={select}>
              {l.dot ? <span className="dot" style={{ background: l.dot }} /> : <span className="swatch" style={{ background: l.color }} />}
              <span className="lane-label" title={l.name}>{l.name}</span>
            </div>
            <div className={`${cls} lane-chart`} onPointerMove={onMove} onClick={select}>
              <svg viewBox={`0 0 ${VW} ${VH}`} preserveAspectRatio="none" aria-hidden="true">
                {none && l.ping
                  ? <rect x={0} y={8} width={VW} height={8} rx={4} className="lane-noreply" />
                  : <path d={pathFor(l.key, top)} stroke={l.color} className="lane-line" />}
                {hoverT != null && <line x1={x(hoverT)} x2={x(hoverT)} y1={0} y2={VH} className="lane-cross" />}
              </svg>
            </div>
            <div className={`${cls} lane-val${v == null && l.ping ? ' bad' : ''}`} onClick={select}>
              {none && !l.ping ? '–' : l.format(v)}
            </div>
          </Fragment>
        );
      })}
      <div />
      <div className="lane-axis">{AXIS[range].map(a => <span key={a}>{a}</span>)}</div>
      <div />
    </div>
  );
}
