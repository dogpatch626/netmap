import dns from 'node:dns/promises';
import os from 'node:os';
import type { Graph, GraphNode } from '../../shared/types.ts';
import { run } from './exec.ts';
import { networkOf, parseArp, poke, subnetHosts, type Lan } from './lan.ts';

// Hostname via the OS resolver (getnameinfo: router DNS, and mDNS on macOS), capped so a dead resolver can't stall the scan.
const nameOf = (ip: string) => Promise.race([
  dns.lookupService(ip, 0).then(r => (r.hostname === ip ? null : r.hostname), () => null),
  new Promise<null>(done => setTimeout(done, 1500, null)),
]);

// Sweep the LAN, then read the ARP table: every device that answered at the link layer, ping or not.
// Devices hang off the router (or this machine if there's no gateway); the router hangs off the internet.
export async function scanLan(home: Lan): Promise<Graph> {
  await poke(subnetHosts(home.address, home.netmask));
  // -n: no reverse DNS in arp itself (it resolves one entry at a time; in Docker that took 20 s). Names are looked up below, in parallel.
  const arp = await run('arp', ['-an']).then(r => r.stdout, () => '');
  const net = networkOf(home.address, home.netmask);

  const nodes = new Map<string, GraphNode>();
  nodes.set('internet', { id: 'internet', kind: 'internet', name: 'Internet' });
  nodes.set(home.address, { id: home.address, kind: 'this machine', name: os.hostname(), ip: home.address, mac: home.mac });
  const found = parseArp(arp).filter(d => networkOf(d.ip, home.netmask) === net && !nodes.has(d.ip));
  const names = await Promise.all(found.map(d => nameOf(d.ip)));
  found.forEach((d, i) => nodes.set(d.ip, { id: d.ip, kind: d.ip === home.gw ? 'gateway' : 'device', ...d, name: names[i] }));

  const hub = home.gw && nodes.has(home.gw) ? home.gw : home.address;
  const links = [...nodes.values()].filter(n => n.id !== hub && n.id !== 'internet').map(n => ({ source: n.id, target: hub }));
  links.push({ source: hub, target: 'internet' });
  return { nodes: [...nodes.values()], links, scannedAt: new Date().toISOString() };
}
