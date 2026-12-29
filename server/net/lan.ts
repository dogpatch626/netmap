// Finding the home LAN and sweeping it. Works on macOS and Linux (including busybox in the Docker image).
import dgram from 'node:dgram';
import os from 'node:os';
import { run } from './exec.ts';

export type Lan = { iface: string; address: string; netmask: string; mac: string; gw: string | undefined };
export type ArpEntry = { name: string | null; ip: string; mac: string };

export function parseArp(text: string): ArpEntry[] {
  const out: ArpEntry[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^(\S+) \((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f]{1,2}(?::[0-9a-f]{1,2}){5})\b/i);
    if (!m) continue;
    const mac = m[3].toLowerCase().split(':').map(b => b.padStart(2, '0')).join(':');
    const first = Number(m[2].split('.')[0]);
    if (mac === 'ff:ff:ff:ff:ff:ff' || (first >= 224 && first <= 239)) continue; // broadcast / multicast
    out.push({ name: m[1] === '?' ? null : m[1], ip: m[2], mac });
  }
  return out;
}

const ipToInt = (ip: string) => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const intToIp = (n: number) => [24, 16, 8, 0].map(b => (n >>> b) & 255).join('.');
export const networkOf = (ip: string, mask: string) => (ipToInt(ip) & ipToInt(mask)) >>> 0;
// ponytail: subnets bigger than /22 (1022 hosts) sweep only the /24 around us; use the real mask if anyone has a /16 full of devices.
export const clampMask = (m: string) => (ipToInt(m) < ipToInt('255.255.252.0') ? '255.255.255.0' : m);

// Every host address in a subnet.
export function subnetHosts(address: string, netmask: string) {
  const net = networkOf(address, netmask);
  const size = 2 ** 32 - ipToInt(netmask);
  return Array.from({ length: size - 2 }, (_, i) => intToIp(net + i + 1));
}

const localNets = () =>
  Object.entries(os.networkInterfaces()).flatMap(([iface, addrs]) =>
    (addrs ?? []).filter(a => a.family === 'IPv4' && !a.internal).map(a => ({ iface, address: a.address, mac: a.mac, netmask: clampMask(a.netmask) })));

async function defaultRoute(): Promise<{ gw?: string; iface?: string }> {
  try { // macOS
    const o = (await run('route', ['-n', 'get', 'default'])).stdout;
    return { gw: o.match(/gateway: (\S+)/)?.[1], iface: o.match(/interface: (\S+)/)?.[1] };
  } catch {}
  try { // Linux; busybox prints every route, so pick the default line
    const o = (await run('ip', ['route', 'show', 'default'])).stdout.split('\n').find(l => l.startsWith('default')) ?? '';
    return { gw: o.match(/via (\S+)/)?.[1], iface: o.match(/dev (\S+)/)?.[1] };
  } catch {}
  return {};
}

// The home LAN: the interface whose subnet holds the default gateway. On a box with docker0, tailscale0,
// VPN tunnels etc. this is the one that matters; the rest are ignored.
export async function findLan(): Promise<Lan | null> {
  const { gw, iface } = await defaultRoute();
  const nets = localNets();
  const n = nets.find(n => gw && networkOf(gw, n.netmask) === networkOf(n.address, n.netmask))
    ?? nets.find(n => n.iface === iface) ?? nets[0];
  return n ? { ...n, gw } : null;
}

// Any UDP packet makes the OS ARP-resolve the target, so devices that ignore ping still show up. No root needed.
export function poke(hosts: string[]) {
  return new Promise<void>(resolve => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => {});
    for (const ip of hosts) s.send(Buffer.from('x'), 9, ip, () => {});
    setTimeout(() => { s.close(); resolve(); }, 2500);
  });
}
