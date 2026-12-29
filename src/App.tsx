import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConnectionsPanel, PiholePanel } from './Charts';
import { C, bits, count, ms } from './format';
import { Graph3D } from './Graph3D';
import { Lanes, type Lane } from './Lanes';
import { useHistory, useLatest, useSilent, type Range } from './live';
import { STYLE, idOf, labelOf, type Graph, type Node } from './model';
import { Topology } from './Topology';

const RANGES: { id: Range; label: string }[] = [{ id: '60s', label: '60 s' }, { id: '10m', label: '10 min' }, { id: '24h', label: '24 h' }];

// Width/height of an element, for the 3D canvas and the phone layout.
function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

export default function App() {
  const [graph, setGraph] = useState<Graph>();
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState<string>();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [range, setRange] = useState<Range>('60s');
  const [view, setView] = useState<'map' | '3d'>('map');
  const [copied, setCopied] = useState(false);
  const [bandRef, band] = useSize<HTMLElement>();
  const live = useLatest();
  const history = useHistory(range);
  const silentKey = useSilent();
  const silent = useMemo(() => new Set(silentKey.split(',').filter(Boolean)), [silentKey]);

  const scan = useCallback(async (rescan = false) => {
    setScanning(true);
    setError(undefined);
    try {
      const r = await fetch('/api/graph' + (rescan ? '?rescan=1' : ''));
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? r.statusText);
      const data = await r.json();
      await document.fonts.ready; // 3D labels are canvas text; draw them in BM Hanna Air, not the fallback
      setGraph(data);
    } catch (e) {
      setError(`Scan failed: ${e instanceof Error ? e.message : e}. Check that the server is running, then rescan.`);
    } finally {
      setScanning(false);
    }
  }, []);
  useEffect(() => void scan(), [scan]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelectedId(null); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const nodes = graph?.nodes ?? [];
  const selected = nodes.find(n => n.id === selectedId) ?? null;
  const gateway = nodes.find(n => n.kind === 'gateway');
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => !q ? null : new Set(nodes
    .filter(n => [n.name, n.ip, n.mac, STYLE[n.kind].title, n.pihole ? 'pi-hole' : ''].some(v => v?.toLowerCase().includes(q)))
    .map(n => n.id)), [nodes, q]);
  const select = (n: Node | null) => setSelectedId(n && n.id !== selectedId ? n.id : null);

  const lanes = useMemo(() => {
    const has = (k: string) => history?.points.some(p => p[k] != null);
    const list: Lane[] = [];
    if (has('wanRx')) list.push(
      { key: 'wanRx', name: 'Whole home ↓', group: 'Internet', color: C.down, format: bits },
      { key: 'wanTx', name: 'Whole home ↑', group: 'Internet', color: C.up, format: bits },
    );
    list.push({ key: 'internet', name: 'Internet ping', group: 'Internet', color: C.internet, format: ms, ping: true });
    for (const n of nodes) {
      if (matches && !matches.has(n.id)) continue;
      if (n.kind === 'gateway') list.push({ key: 'router', name: labelOf(n), group: 'Devices · ping', color: C.router, dot: STYLE.gateway.color, format: ms, nodeId: n.id, ping: true });
      if (n.kind === 'device' && n.ip) list.push({ key: `dev:${n.ip}`, name: labelOf(n), group: 'Devices · ping', color: C.device, dot: STYLE.device.color, format: ms, nodeId: n.id, ping: true });
    }
    list.push(
      { key: 'rx', name: 'Download', group: 'This computer', color: C.down, format: bits },
      { key: 'tx', name: 'Upload', group: 'This computer', color: C.up, format: bits },
      { key: 'conns', name: 'Open connections', group: 'This computer', color: C.neutral, format: count },
    );
    return list;
  }, [history, nodes, matches]);

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const neighbours = selected ? (graph?.links ?? [])
    .filter(l => [idOf(l.source), idOf(l.target)].includes(selected.id))
    .map(l => nodes.find(n => n.id === (idOf(l.source) === selected.id ? idOf(l.target) : idOf(l.source))))
    .filter(Boolean).map(n => labelOf(n!)) : [];
  const ping = selected?.kind === 'gateway' ? live?.router : selected?.ip ? live?.devices[selected.ip] : undefined;
  const quiet = !!selected?.ip && silent.has(selected.ip);
  const compact = band.width > 0 && band.width < 720;

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="title">Home network</h1>
        <input className="search" type="search" placeholder="Search name, IP or MAC" value={query} aria-label="Search devices"
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && matches?.size) setSelectedId([...matches][0]); }} />
        <span className="grow" />
        <div className="seg" role="group" aria-label="Time range">
          {RANGES.map(r => <button key={r.id} aria-pressed={range === r.id} onClick={() => setRange(r.id)}>{r.label}</button>)}
        </div>
        <div className="seg" role="group" aria-label="Map view">
          <button aria-pressed={view === 'map'} onClick={() => setView('map')}>Map</button>
          <button aria-pressed={view === '3d'} onClick={() => setView('3d')}>3D</button>
        </div>
        <span className={error ? 'error status' : 'sub status'} role={error ? 'alert' : undefined}>
          {error ?? (scanning ? 'Scanning…' : graph ? `${nodes.filter(n => n.kind !== 'internet').length} devices · scanned ${new Date(graph.scannedAt).toLocaleTimeString()}` : '')}
        </span>
        <button className="pill" onClick={() => scan(true)} disabled={scanning}>{scanning ? 'Scanning…' : 'Rescan'}</button>
      </header>

      <section className="card band" ref={bandRef}>
        {graph && (view === 'map'
          ? <Topology graph={graph} live={live} silent={silent} selectedId={selectedId} matches={matches} compact={compact} onSelect={select} />
          : band.width > 0 && <Graph3D graph={graph} width={band.width} height={band.height} silent={silent}
              selectedId={selectedId} matches={matches} onSelect={select} />)}
        {matches?.size === 0 && <p className="band-empty sub">No devices match “{query}”. Clear the search to see them all.</p>}

        {selected && (
          <aside className="detail" aria-live="polite">
            <button className="close" onClick={() => setSelectedId(null)} aria-label="Close details">×</button>
            <div className="detail-kind"><span className="dot" style={{ background: STYLE[selected.kind].color }} />{STYLE[selected.kind].title}</div>
            <h2>{labelOf(selected)}</h2>
            <dl>
              {selected.ip && <><dt>IP address</dt><dd>{selected.ip}</dd></>}
              {selected.mac && <><dt>MAC address</dt><dd>{selected.mac}</dd></>}
              {selected.pihole && <><dt>Runs</dt><dd>Pi-hole</dd></>}
              {selected.ip && selected.kind !== 'this machine' && (
                <><dt>Status</dt><dd className={quiet ? 'bad' : 'ok'}>{quiet ? 'Not answering ping' : `Responding${ping != null ? ` · ${ms(ping)}` : ''}`}</dd></>
              )}
              {selected.kind === 'this machine' && live?.rx != null && <><dt>Traffic</dt><dd>↓ {bits(live.rx)} · ↑ {bits(live.tx)}</dd></>}
              {selected.kind === 'gateway' && live?.wanRx != null && <><dt>Whole home</dt><dd>↓ {bits(live.wanRx)} · ↑ {bits(live.wanTx)}</dd></>}
              {neighbours.length > 0 && <><dt>Connected to</dt><dd>{neighbours.join(', ')}</dd></>}
            </dl>
            <div className="detail-actions">
              {selected.ip && <button className="pill" onClick={() => copy(selected.ip!)}>{copied ? 'Copied' : 'Copy IP address'}</button>}
              {selected.kind === 'gateway' && <a className="pill" href={`http://${gateway?.ip}`} target="_blank" rel="noreferrer">Open router</a>}
              {selected.pihole && live?.pihole && <a className="pill" href={live.pihole.admin} target="_blank" rel="noreferrer">Open Pi-hole</a>}
            </div>
          </aside>
        )}
      </section>

      <div className="lower">
        <section className="card lanes-card" aria-label="Live metrics">
          <Lanes data={history} range={range} lanes={lanes} selectedId={selectedId} onSelect={id => setSelectedId(id === selectedId ? null : id)} />
        </section>
        <div className="side">
          <PiholePanel />
          <ConnectionsPanel />
        </div>
      </div>
    </div>
  );
}
