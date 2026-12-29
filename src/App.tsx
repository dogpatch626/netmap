import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ForceGraph3D, { type ForceGraphMethods } from 'react-force-graph-3d';
import * as THREE from 'three';
import SpriteText from 'three-spritetext';
import { DevicePing, PiholePanel, Stats } from './Charts';
import { useSilent } from './live';

type Kind = 'internet' | 'gateway' | 'this machine' | 'device';
type Node = { id: string; kind: Kind; name?: string | null; ip?: string; mac?: string; pihole?: boolean; x?: number; y?: number; z?: number };
type Link = { source: string | Node; target: string | Node };
type Graph = { nodes: Node[]; links: Link[]; scannedAt: string };

// Orb colours come from Music Online's ambient background (PS2_COLORS).
const STYLE: Record<Kind, { color: string; size: number; title: string }> = {
  internet: { color: '#ff64b4', size: 7, title: 'Internet' },
  gateway: { color: '#ffc828', size: 6, title: 'Router' },
  'this machine': { color: '#50c864', size: 4.5, title: 'This computer' },
  device: { color: '#28c8dc', size: 3.5, title: 'Device' },
};
const KINDS = Object.keys(STYLE) as Kind[];
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const idOf = (x: string | Node) => (typeof x === 'string' ? x : x.id);
const labelOf = (n: Node) => n.name ?? n.ip ?? STYLE[n.kind].title;
// In-scene labels drop the domain: myrouter.home.arpa -> myrouter
const shortLabel = (n: Node) => n.name?.split('.')[0] ?? labelOf(n);

// Same soft radial glow as the ambient orbs.
const glowMap = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  [[0, 1], [0.15, 0.8], [0.4, 0.3], [0.7, 0.05], [1, 0]].forEach(([at, a]) => g.addColorStop(at, `rgba(255,255,255,${a})`));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
})();

export default function App() {
  const fg = useRef<ForceGraphMethods<Node, Link>>(undefined);
  const [graph, setGraph] = useState<Graph>();
  const [scanning, setScanning] = useState(true);
  const [error, setError] = useState<string>();
  const [hovered, setHovered] = useState<Node | null>(null);
  const [selected, setSelected] = useState<Node | null>(null);
  const [query, setQuery] = useState('');
  const [kinds, setKinds] = useState<Set<Kind>>(new Set());
  const [spin, setSpin] = useState(true);
  const [copied, setCopied] = useState(false);
  const [sheet, setSheet] = useState<'devices' | 'stats'>('devices'); // phones show one panel at a time
  const silentKey = useSilent();
  const silent = useMemo(() => new Set(silentKey.split(',')), [silentKey]);

  const scan = useCallback(async (rescan = false) => {
    setScanning(true);
    setError(undefined);
    try {
      const r = await fetch('/api/graph' + (rescan ? '?rescan=1' : ''));
      if (!r.ok) throw new Error(await r.text());
      const data = await r.json();
      await document.fonts.ready; // in-scene labels are canvas text; draw them in BM Hanna Air, not the fallback
      setGraph(data);
      setSelected(null);
    } catch (e) {
      setError(`Scan failed: ${e instanceof Error ? e.message : e}. Check that the server is running, then rescan.`);
    } finally {
      setScanning(false);
    }
  }, []);
  useEffect(() => void scan(), [scan]);

  // The room: a foggy floor grid, like the ambient background's, under the graph.
  useEffect(() => {
    const scene = fg.current?.scene();
    if (!scene) return;
    scene.fog = new THREE.Fog(css('--bg-deep'), 250, 1000);
    const grid = new THREE.GridHelper(2400, 60, '#262626', '#161616'); // one-off: grid lines, dark ambient room
    grid.position.y = -140;
    scene.add(grid);
    return () => void scene.remove(grid);
  }, [graph]);

  // Spread nodes out so labels don't collide, then frame them.
  useEffect(() => {
    fg.current?.d3Force('charge')?.strength(-160);
    fg.current?.d3Force('link')?.distance(45);
    const t = setTimeout(() => fg.current?.zoomToFit(800, 120), 1500);
    return () => clearTimeout(t);
  }, [graph]);

  useEffect(() => {
    const controls = fg.current?.controls() as { autoRotate?: boolean; autoRotateSpeed?: number } | undefined;
    if (controls) Object.assign(controls, { autoRotate: spin, autoRotateSpeed: 0.6 });
  }, [spin, graph]);

  const neighbors = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const l of graph?.links ?? []) {
      const [a, b] = [idOf(l.source), idOf(l.target)];
      (m.get(a) ?? m.set(a, new Set()).get(a)!).add(b);
      (m.get(b) ?? m.set(b, new Set()).get(b)!).add(a);
    }
    return m;
  }, [graph]);

  const q = query.trim().toLowerCase();
  const filtering = !!q || kinds.size > 0;
  const matches = useMemo(
    () => (graph?.nodes ?? []).filter(n =>
      (!kinds.size || kinds.has(n.kind)) &&
      (!q || [n.name, n.ip, n.mac, STYLE[n.kind].title].some(v => v?.toLowerCase().includes(q)))),
    [graph, q, kinds],
  );

  // Lit set: filter hits, else the focused node and its neighbours, else everything.
  const focus = hovered ?? selected;
  const lit = useMemo(() => {
    if (filtering) return new Set(matches.map(n => n.id));
    if (focus) return new Set([focus.id, ...(neighbors.get(focus.id) ?? [])]);
    return null;
  }, [filtering, matches, focus, neighbors]);
  const isLit = (id: string) => !lit || lit.has(id);
  const linkLit = (l: Link) => isLit(idOf(l.source)) && isLit(idOf(l.target));

  const nodeObject = useCallback((n: Node) => {
    const { color, size } = STYLE[n.kind];
    const on = !lit || lit.has(n.id);
    const quiet = !!n.ip && silent.has(n.ip);
    const strong = n.id === focus?.id;
    const group = new THREE.Group();
    group.add(new THREE.Mesh(
      n.kind === 'internet' ? new THREE.IcosahedronGeometry(size, 1) : new THREE.SphereGeometry(size, 20, 20),
      new THREE.MeshBasicMaterial({ color, wireframe: n.kind === 'internet', transparent: true, opacity: on ? (quiet ? 0.35 : 1) : 0.15 }),
    ));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowMap, color, transparent: true, depthWrite: false, opacity: on && !quiet ? (strong ? 1 : 0.7) : 0.08,
    }));
    glow.scale.setScalar(size * (strong ? 9 : 6));
    group.add(glow);
    const text = new SpriteText(shortLabel(n), n.kind === 'device' ? 3 : 3.6, on ? css('--text-primary') : css('--text-muted'));
    text.fontFace = css('--font-main');
    text.material.opacity = on ? 1 : 0.3;
    text.position.y = -size - 6;
    group.add(text);
    return group;
  }, [lit, focus, silent]);

  const flyTo = (n: Node) => {
    setSelected(n);
    setSpin(false);
    const dist = Math.hypot(n.x ?? 0, n.y ?? 0, n.z ?? 0) || 1;
    const r = 1 + 160 / dist;
    fg.current?.cameraPosition({ x: (n.x ?? 0) * r, y: (n.y ?? 0) * r, z: (n.z ?? 0) * r || 160 }, n as { x: number; y: number; z: number }, 1200);
  };

  const toggleKind = (k: Kind) => setKinds(prev => {
    const next = new Set(prev);
    if (!next.delete(k)) next.add(k);
    return next;
  });

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const deviceCount = graph ? graph.nodes.filter(n => n.kind !== 'internet').length : 0;
  const listed = matches.filter(n => n.kind !== 'internet');

  return (
    <>
      {graph && (
        <ForceGraph3D<Node, Link>
          ref={fg}
          graphData={graph}
          backgroundColor={css('--bg-deep')}
          controlType="orbit"
          showNavInfo={false}
          nodeThreeObject={nodeObject}
          nodeLabel={() => ''}
          linkColor={l => (linkLit(l) ? css('--edge') : '#1f1f1f')}
          linkOpacity={0.7}
          linkWidth={l => (focus && [idOf(l.source), idOf(l.target)].includes(focus.id) ? 1.2 : 0.5)}
          linkDirectionalParticles={l => (linkLit(l) ? 3 : 0)}
          linkDirectionalParticleWidth={1.6}
          linkDirectionalParticleSpeed={0.006}
          linkDirectionalParticleColor={() => css('--edge-strong')}
          onNodeHover={n => { setHovered(n); document.body.style.cursor = n ? 'pointer' : ''; }}
          onNodeClick={flyTo}
          onBackgroundClick={() => setSelected(null)}
        />
      )}

      <header className="hud header">
        <div className="titlebar">
          <h1 className="title">Home network</h1>
          <div className="seg" role="group" aria-label="Camera">
            <button aria-pressed={spin} onClick={() => setSpin(true)}>Rotate</button>
            <button aria-pressed={!spin} onClick={() => setSpin(false)}>Still</button>
          </div>
        </div>
        <div className="chips" role="group" aria-label="Show only">
          {KINDS.map(k => (
            <button key={k} className="chip" aria-pressed={kinds.has(k)} onClick={() => toggleKind(k)}>
              <span className="dot" style={{ background: STYLE[k].color, color: STYLE[k].color }} />
              {STYLE[k].title}
            </button>
          ))}
          {kinds.size > 0 && <button className="chip chip-clear" onClick={() => setKinds(new Set())}>Clear</button>}
        </div>
      </header>

      <aside className={`hud glass panel${sheet === 'stats' ? ' m-hide' : ''}`}>
        <input className="search" type="search" placeholder="Search name, IP or MAC" value={query}
          onChange={e => setQuery(e.target.value)} aria-label="Search devices" />
        {error && <p className="error" role="alert">{error}</p>}
        <ul className="list">
          {listed.map(n => (
            <li key={n.id}>
              <button className={n.id === selected?.id ? 'row active' : 'row'} onClick={() => flyTo(n)}
                onMouseEnter={() => setHovered(n)} onMouseLeave={() => setHovered(null)}>
                <span className="dot" style={{ background: STYLE[n.kind].color, color: STYLE[n.kind].color }} />
                <span className="row-text">
                  <span className="name">{labelOf(n)}</span>
                  <span className="sub">{n.ip && silent.has(n.ip) ? 'Not responding' : [n.name ? n.ip : STYLE[n.kind].title, n.pihole && 'Pi-hole'].filter(Boolean).join(' · ')}</span>
                </span>
              </button>
            </li>
          ))}
          {graph && !listed.length && <li className="empty">No devices match. Clear the search or filters to see them all.</li>}
        </ul>
      </aside>

      <div className={`hud side${sheet === 'devices' ? ' m-hide' : ''}`}>
      {selected && (
        <section className="glass card" aria-live="polite">
          <div className="card-head">
            <span className="dot" style={{ background: STYLE[selected.kind].color, color: STYLE[selected.kind].color }} />
            <span className="kind">{STYLE[selected.kind].title}</span>
            <button className="close" onClick={() => setSelected(null)} aria-label="Close details">×</button>
          </div>
          <h2>{labelOf(selected)}</h2>
          <dl>
            {selected.ip && <><dt>IP address</dt><dd>{selected.ip}</dd></>}
            {selected.mac && <><dt>MAC address</dt><dd>{selected.mac}</dd></>}
            {selected.pihole && <><dt>Runs</dt><dd>Pi-hole</dd></>}
            {selected.ip && selected.kind !== 'this machine' && (
              <><dt>Status</dt><dd>{silent.has(selected.ip) ? 'Not answering ping' : 'Responding'}</dd></>
            )}
            <dt>Connected to</dt>
            <dd>{[...(neighbors.get(selected.id) ?? [])].map(id => labelOf(graph!.nodes.find(n => n.id === id)!)).join(', ')}</dd>
          </dl>
          {selected.ip && (selected.kind === 'device' || selected.kind === 'gateway') &&
            <DevicePing ip={selected.ip} router={selected.kind === 'gateway'} />}
          {selected.ip && <button className="pill" onClick={() => copy(selected.ip!)}>{copied ? 'Copied' : 'Copy IP address'}</button>}
        </section>
      )}
      <PiholePanel />
      <Stats />
      </div>

      <footer className="hud footer">
        <span>
          {scanning ? 'Scanning your network…'
            : graph ? `${deviceCount} devices · scanned at ${new Date(graph.scannedAt).toLocaleTimeString()}${filtering ? ` · showing ${listed.length}` : ''}` : ''}
        </span>
        <span className="footer-actions">
          <button className="pill m-only" onClick={() => setSheet(sheet === 'devices' ? 'stats' : 'devices')}>
            {sheet === 'devices' ? 'Live stats' : 'Devices'}
          </button>
          <button className="pill" onClick={() => scan(true)} disabled={scanning}>{scanning ? 'Scanning…' : 'Rescan'}</button>
        </span>
      </footer>
    </>
  );
}
