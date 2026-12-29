import { useCallback, useEffect, useRef } from 'react';
import ForceGraph3D, { type ForceGraphMethods } from 'react-force-graph-3d';
import * as THREE from 'three';
import SpriteText from 'three-spritetext';
import { ICON, STYLE, css, iconFor, idOf, shortLabel, type Graph, type IconName, type Link, type Node } from './model';

// Flat ring + icon, drawn once per look into a canvas and used as a camera-facing sprite. No glow.
const textures = new Map<string, THREE.Texture>();
function ringTexture(color: string, icon: IconName, quiet: boolean) {
  const key = `${color}|${icon}|${quiet}`;
  if (textures.has(key)) return textures.get(key)!;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.lineWidth = 6;
  g.fillStyle = '#0b0b0b';
  g.strokeStyle = color;
  g.globalAlpha = quiet ? 0.55 : 1;
  g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.fill(); g.stroke();
  g.save();
  g.translate(64 - 32, 64 - 32); g.scale(64 / 24, 64 / 24);
  g.lineWidth = 1.6; g.lineCap = g.lineJoin = 'round';
  g.strokeStyle = quiet ? css('--text-muted') : color;
  g.stroke(new Path2D(ICON[icon]));
  g.restore();
  if (quiet) { g.globalAlpha = 1; g.fillStyle = '#ff8a8c'; g.beginPath(); g.arc(106, 22, 12, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  textures.set(key, t);
  return t;
}

export function Graph3D({ graph, width, height, silent, selectedId, matches, onSelect }: {
  graph: Graph; width: number; height: number; silent: Set<string>; selectedId: string | null;
  matches: Set<string> | null; onSelect: (n: Node | null) => void;
}) {
  const fg = useRef<ForceGraphMethods<Node, Link>>(undefined);

  useEffect(() => {
    const scene = fg.current?.scene();
    if (!scene) return;
    scene.fog = new THREE.Fog(css('--bg-deep'), 250, 1000);
    const grid = new THREE.GridHelper(2400, 60, '#262626', '#161616'); // one-off: grid lines, dark room
    grid.position.y = -140;
    scene.add(grid);
    fg.current?.d3Force('charge')?.strength(-160);
    fg.current?.d3Force('link')?.distance(45);
    const t = setTimeout(() => fg.current?.zoomToFit(600, 20), 1500);
    return () => { scene.remove(grid); clearTimeout(t); };
  }, [graph]);

  const dim = useCallback((n: Node) => !!matches && !matches.has(n.id), [matches]);
  const nodeObject = useCallback((n: Node) => {
    const quiet = !!n.ip && silent.has(n.ip);
    const big = n.kind === 'internet' || n.kind === 'gateway';
    const group = new THREE.Group();
    const ring = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringTexture(STYLE[n.kind].color, iconFor(n), quiet), transparent: true, opacity: dim(n) ? 0.2 : 1 }));
    ring.scale.setScalar(big ? 16 : 11);
    group.add(ring);
    if (n.id === selectedId) {
      const halo = new THREE.Mesh(new THREE.RingGeometry(big ? 9.5 : 7, big ? 10.5 : 8, 48), new THREE.MeshBasicMaterial({ color: css('--edge') }));
      group.add(halo);
    }
    const text = new SpriteText(shortLabel(n), 3.4, quiet ? css('--text-muted') : css('--text-primary'));
    text.fontFace = css('--font-main');
    text.position.y = -(big ? 13 : 10);
    text.material.opacity = dim(n) ? 0.2 : 1;
    group.add(text);
    return group;
  }, [silent, selectedId, dim]);

  const quietLink = (l: Link) => [idOf(l.source), idOf(l.target)].some(id => {
    const n = graph.nodes.find(x => x.id === id);
    return !!n?.ip && silent.has(n.ip);
  });

  return (
    <ForceGraph3D<Node, Link>
      ref={fg}
      width={width}
      height={height}
      graphData={graph}
      backgroundColor={css('--bg-deep')}
      controlType="orbit"
      showNavInfo={false}
      nodeThreeObject={nodeObject}
      nodeLabel={() => ''}
      linkColor={l => (quietLink(l) ? '#262626' : css('--edge'))}
      linkOpacity={0.8}
      linkWidth={0.6}
      cooldownTime={2500}
      onEngineStop={() => fg.current?.zoomToFit(400, 20)} // frame it once the layout settles
      onNodeHover={n => { document.body.style.cursor = n ? 'pointer' : ''; }}
      onNodeClick={n => onSelect(n)}
      onBackgroundClick={() => onSelect(null)}
    />
  );
}
