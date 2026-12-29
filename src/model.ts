import type { GraphNode, Kind } from '../shared/types.ts';
export type { Kind };
// The 3D view's force layout adds positions to nodes and swaps link ends for node objects.
export type Node = GraphNode & { x?: number; y?: number; z?: number };
export type Link = { source: string | Node; target: string | Node };
export type Graph = { nodes: Node[]; links: Link[]; scannedAt: string };

// Node colours come from Music Online's ambient background (PS2_COLORS).
export const STYLE: Record<Kind, { color: string; title: string }> = {
  internet: { color: '#ff64b4', title: 'Internet' },
  gateway: { color: '#ffc828', title: 'Router' },
  'this machine': { color: '#50c864', title: 'This computer' },
  device: { color: '#28c8dc', title: 'Device' },
};

export const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const idOf = (x: string | Node) => (typeof x === 'string' ? x : x.id);
export const labelOf = (n: Node) => n.name ?? n.ip ?? STYLE[n.kind].title;
// Short labels drop the domain: myrouter.home.arpa -> myrouter
export const shortLabel = (n: Node) => n.name?.split('.')[0] ?? labelOf(n);

// 24x24 line icons, drawn as SVG paths (and as Path2D in the 3D view).
export const ICON = {
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm-9 9h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9M12 3c-2.5 2.5-3.8 5.5-3.8 9s1.3 6.5 3.8 9',
  router: 'M4 14h16v5H4zM8 14l-2-6M16 14l2-6M7.5 16.5h.01M11 16.5h5',
  laptop: 'M5 6h14v9H5zM3 18h18',
  tv: 'M3 6h18v11H3zM9 20h6',
  phone: 'M8 3h8v18H8zM11 18h2',
  device: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5',
};
export type IconName = keyof typeof ICON;

// ponytail: guesses from the hostname only; MAC vendor lookup would do better.
export function iconFor(n: Node): IconName {
  if (n.kind === 'internet') return 'globe';
  if (n.kind === 'gateway') return 'router';
  if (n.kind === 'this machine') return 'laptop';
  const name = (n.name ?? '').toLowerCase();
  if (/tv|samsung|roku|bravia|chromecast|appletv|firestick|vizio/.test(name)) return 'tv';
  if (/iphone|android|pixel|galaxy|phone/.test(name)) return 'phone';
  if (/mac|book|laptop|desktop|imac|pc\b/.test(name)) return 'laptop';
  return 'device';
}
