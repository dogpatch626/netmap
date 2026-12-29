// Network scanner + server. Prod: npm run build && npm start. Dev: npm run dev (Vite mounts `api` below).
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import os from 'node:os';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';

const run = promisify(execFile);
try { process.loadEnvFile(); } catch {} // optional ./.env (gitignored), e.g. PIHOLE_PASSWORD
// 127.0.0.1 = only this machine can open it. HOST=0.0.0.0 to view from other LAN devices (router NAT still keeps it off the internet).
const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number(process.env.PORT ?? 3000);

export function parseArp(text) {
  const out = [];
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

const ipToInt = ip => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
const intToIp = n => [24, 16, 8, 0].map(b => (n >>> b) & 255).join('.');
const networkOf = (ip, mask) => (ipToInt(ip) & ipToInt(mask)) >>> 0;
// ponytail: subnets bigger than /22 (1022 hosts) sweep only the /24 around us; use the real mask if anyone has a /16 full of devices.
const clampMask = m => (ipToInt(m) < ipToInt('255.255.252.0') ? '255.255.255.0' : m);

// Every host address in a subnet.
export function subnetHosts(address, netmask) {
  const net = networkOf(address, netmask);
  const size = 2 ** 32 - ipToInt(netmask);
  return Array.from({ length: size - 2 }, (_, i) => intToIp(net + i + 1));
}

const localNets = () =>
  Object.entries(os.networkInterfaces()).flatMap(([iface, addrs]) =>
    addrs.filter(a => a.family === 'IPv4' && !a.internal).map(a => ({ iface, ...a, netmask: clampMask(a.netmask) })));

async function defaultRoute() {
  try { // macOS
    const o = (await run('route', ['-n', 'get', 'default'])).stdout;
    return { gw: o.match(/gateway: (\S+)/)?.[1], iface: o.match(/interface: (\S+)/)?.[1] };
  } catch {}
  try { // Linux (incl. busybox in the Docker image)
    const o = (await run('ip', ['route', 'show', 'default'])).stdout.split('\n').find(l => l.startsWith('default')) ?? ''; // busybox prints every route
    return { gw: o.match(/via (\S+)/)?.[1], iface: o.match(/dev (\S+)/)?.[1] };
  } catch {}
  return {};
}

// The home LAN: the interface whose subnet holds the default gateway. On a box with docker0, tailscale0,
// VPN tunnels etc. this is the one that matters; the rest are ignored.
async function lan() {
  const { gw, iface } = await defaultRoute();
  const nets = localNets();
  const n = nets.find(n => gw && networkOf(gw, n.netmask) === networkOf(n.address, n.netmask))
    ?? nets.find(n => n.iface === iface) ?? nets[0];
  return n && { ...n, gw };
}

// Any UDP packet makes the OS ARP-resolve the target, so devices that ignore ping still show up. No root needed.
function poke(hosts) {
  return new Promise(resolve => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => {});
    for (const ip of hosts) s.send(Buffer.from('x'), 9, ip, () => {});
    setTimeout(() => { s.close(); resolve(); }, 2500);
  });
}

// ---- Pi-hole (v6 API): found by its unauthenticated /api/auth reply, read with PIHOLE_PASSWORD ----
// Detection makes no assumptions about where it runs: every device the scan found (including this host) is asked,
// on 80 and on 8080 (the usual Docker mapping when 80 is taken). Anything else: set PIHOLE_URL.
export const isPiholeAuth = body => /"session"\s*:\s*\{/.test(body) && /"totp"\s*:/.test(body);

async function findPihole(nodes) {
  const bases = nodes.filter(n => n.ip).flatMap(n => [`http://${n.ip}`, `http://${n.ip}:8080`]);
  const hits = await Promise.all(bases.map(b =>
    fetch(`${b}/api/auth`, { signal: AbortSignal.timeout(1500) }).then(r => r.text()).then(isPiholeAuth, () => false)));
  return bases.find((b, i) => hits[i]) ?? null;
}

let piholeUrl = null, sid = null, authBlockedUntil = 0;
async function piholeGet(path) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!sid) {
      // A wrong password would otherwise retry every poll; Pi-hole rate-limits logins, so back off a minute.
      if (Date.now() < authBlockedUntil) throw new Error('Pi-hole rejected the password. Check PIHOLE_PASSWORD.');
      const j = await fetch(`${piholeUrl}/api/auth`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: process.env.PIHOLE_PASSWORD }), signal: AbortSignal.timeout(3000),
      }).then(r => r.json());
      if (!j.session?.valid) { authBlockedUntil = Date.now() + 60_000; throw new Error('Pi-hole rejected the password. Check PIHOLE_PASSWORD.'); }
      sid = j.session.sid;
    }
    const r = await fetch(`${piholeUrl}/api${path}`, { headers: { 'x-ftl-sid': sid }, signal: AbortSignal.timeout(3000) });
    if (r.status === 401) { sid = null; continue; } // session expired: log in again once
    return r.json();
  }
  throw new Error('Pi-hole kept refusing the session.');
}

let piholeHistory = [];
async function piholeStats(withHistory) {
  if (!piholeUrl) return null;
  const host = new URL(piholeUrl).hostname, admin = `${piholeUrl}/admin/`;
  if (!process.env.PIHOLE_PASSWORD) return { host, admin, status: 'needs-password' };
  try {
    const [sum, blocking, top] = await Promise.all([
      piholeGet('/stats/summary'), piholeGet('/dns/blocking'), piholeGet('/stats/top_domains?blocked=true&count=5'),
    ]);
    if (withHistory) piholeHistory = (await piholeGet('/history')).history.map(h => ({ t: h.timestamp * 1000, total: h.total, blocked: h.blocked }));
    return {
      host, admin, status: 'ok', blocking: blocking.blocking,
      total: sum.queries.total, blocked: sum.queries.blocked, percent: sum.queries.percent_blocked,
      listed: sum.gravity?.domains_being_blocked ?? null, clients: sum.clients?.active ?? null,
      topBlocked: top.domains.map(d => ({ domain: d.domain, count: d.count })), history: piholeHistory,
    };
  } catch (e) {
    return { host, admin, status: 'error', message: e.message };
  }
}

let current; // the LAN from the latest scan, reused by the live sampler
async function scan() {
  const home = current = await lan();
  if (!home) throw new Error('No IPv4 network interface found. In Docker, run with host networking (see README).');
  await poke(subnetHosts(home.address, home.netmask));
  const arp = await run('arp', ['-a']).then(r => r.stdout, () => '');
  const net = networkOf(home.address, home.netmask);

  const nodes = new Map();
  nodes.set('internet', { id: 'internet', kind: 'internet', name: 'Internet' });
  nodes.set(home.address, { id: home.address, kind: 'this machine', name: os.hostname(), ip: home.address, mac: home.mac });
  for (const d of parseArp(arp)) {
    if (networkOf(d.ip, home.netmask) !== net || nodes.has(d.ip)) continue;
    nodes.set(d.ip, { id: d.ip, kind: d.ip === home.gw ? 'gateway' : 'device', ...d });
  }

  piholeUrl = process.env.PIHOLE_URL?.replace(/\/$/, '') ?? await findPihole([...nodes.values()]);
  const piholeNode = piholeUrl && nodes.get(new URL(piholeUrl).hostname);
  if (piholeNode) piholeNode.pihole = true;

  const hub = nodes.has(home.gw) ? home.gw : home.address;
  const links = [...nodes.values()].filter(n => n.id !== hub && n.id !== 'internet').map(n => ({ source: n.id, target: hub }));
  links.push({ source: hub, target: 'internet' });
  return { nodes: [...nodes.values()], links, scannedAt: new Date().toISOString() };
}

let cache;
export async function api(req, res) {
  if (!cache || req.url.includes('rescan')) cache = scan();
  try { res.setHeader('content-type', 'application/json').end(JSON.stringify(await cache)); }
  catch (e) { cache = null; res.writeHead(500).end(String(e)); }
}

// ---- Live metrics, pushed once a second over Server-Sent Events ----
export function parseNetstatIb(text) {
  const f = text.split('\n').find(l => l.includes('<Link#'))?.trim().split(/\s+/);
  return f ? { rx: Number(f.at(-5)), tx: Number(f.at(-2)) } : null; // counted from the right: Address can be blank
}
export const parsePing = out => Number(out.match(/time[=<]([\d.]+)/)?.[1] ?? NaN) || null;

async function ifaceBytes(iface) {
  try { const b = parseNetstatIb((await run('netstat', ['-ib', '-I', iface])).stdout); if (b) return b; } catch {} // macOS
  try { // Linux
    const f = (await readFile('/proc/net/dev', 'utf8')).split('\n').find(l => l.trim().startsWith(iface + ':')).split(':')[1].trim().split(/\s+/);
    return { rx: Number(f[0]), tx: Number(f[8]) };
  } catch { return null; }
}
// ---- Open TCP connections: which app talks to what ----
const splitHostPort = s => {
  const m = s.match(/^\[?(.*?)\]?:(\d+)$/);
  return m && { host: m[1].replace(/^::ffff:/, ''), port: Number(m[2]) };
};
const isLoopback = h => h.startsWith('127.') || h === '::1';

// lsof names the owning app (macOS, and Linux where it's installed). `+c 0` keeps full names, spaces as \x20.
export function parseLsof(text) {
  return text.split('\n').flatMap(line => {
    const m = line.match(/^(\S+)\s+(\d+)\s.*\sTCP\s+(\S+)->(\S+)\s+\(ESTABLISHED\)/);
    const remote = m && splitHostPort(m[4]);
    return remote ? [{ app: m[1].replace(/\\x20/g, ' '), pid: Number(m[2]), ...remote }] : [];
  });
}
// Fallback (busybox in Docker): addresses only. Its PID column can't see host processes anyway.
export function parseNetstat(text) {
  return text.split('\n').filter(l => l.includes('ESTABLISHED')).flatMap(l => {
    const remote = splitHostPort(l.trim().split(/\s+/)[4] ?? '');
    return remote ? [{ app: null, pid: null, ...remote }] : [];
  });
}

// Merge sockets from the same app to the same host:port, and drop loopback (apps talking to themselves).
export function groupConnections(list) {
  const by = new Map();
  for (const c of list) {
    if (isLoopback(c.host)) continue;
    const k = `${c.app}|${c.host}|${c.port}`;
    by.set(k, { ...c, count: (by.get(k)?.count ?? 0) + 1 });
  }
  return [...by.values()].sort((a, b) => (a.app ?? '~').localeCompare(b.app ?? '~') || a.host.localeCompare(b.host) || a.port - b.port);
}

const rdns = new Map(); // ip -> hostname | null (null = looked up, nothing found)
function hostnameOf(ip) {
  if (!rdns.has(ip) && !ip.startsWith('fe80')) {
    rdns.set(ip, null);
    // ponytail: cache never expires; fine for a session, a TTL if it ever runs for months
    dns.reverse(ip).then(names => rdns.set(ip, names[0] ?? null), () => {});
  }
  return rdns.get(ip) ?? null;
}

async function connections(graph) {
  const raw = await run('lsof', ['-nP', '+c', '0', '-iTCP', '-sTCP:ESTABLISHED']).then(r => parseLsof(r.stdout), () => null)
    ?? await run('netstat', ['-tn']).then(r => parseNetstat(r.stdout), () => null)
    ?? await run('netstat', ['-an']).then(r => parseNetstat(r.stdout), () => null);
  if (!raw) return null;
  const devices = new Map((graph?.nodes ?? []).filter(n => n.ip).map(n => [n.ip, n.name ?? n.ip]));
  return groupConnections(raw).map(c => ({ ...c, name: devices.get(c.host) ?? hostnameOf(c.host), local: devices.has(c.host) }));
}
const ping = ip => run('ping', ['-c', '1', ip], { timeout: 1500 }).then(r => parsePing(r.stdout), () => null);
const INTERNET = process.env.PING_TARGET ?? '1.1.1.1';

// ---- Router (whole-home) traffic via UPnP IGD: WANCommonInterfaceConfig byte counters ----
const WCIC = 'urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1';
export const controlUrlFrom = (xml, base) => {
  const path = xml.match(new RegExp(`<serviceType>${WCIC}</serviceType>[\\s\\S]*?<controlURL>([^<]+)`))?.[1];
  return path ? new URL(path, base).href : null;
};

function ssdpLocations(ms = 2500) {
  return new Promise(resolve => {
    const s = dgram.createSocket('udp4'), found = new Set();
    s.on('error', () => {});
    s.on('message', m => { const loc = m.toString().match(/^LOCATION:\s*(\S+)/mi)?.[1]; if (loc) found.add(loc); });
    s.bind(() => s.send(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${WCIC}\r\n\r\n`, 1900, '239.255.255.250'));
    setTimeout(() => { s.close(); resolve([...found]); }, ms);
  });
}

// Fallback when multicast is blocked (some VPN/network extensions do this): find the gateway's open
// high ports and look for a UPnP description on them. miniupnpd picks a random port, so it can't be hardcoded.
// ponytail: ~60s one-off TCP sweep of 1024-65535, gentle enough that routers don't throttle it; cache the URL to disk if restarts get annoying.
async function scanForDescription(ip) {
  const open = [];
  let port = 1024;
  const worker = async () => {
    while (port <= 65535) {
      const p = port++;
      await new Promise(done => {
        const c = net.connect({ host: ip, port: p });
        const end = ok => { if (ok) open.push(p); c.destroy(); done(); };
        c.setTimeout(1000).on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
      });
    }
  };
  await Promise.all(Array.from({ length: 200 }, worker));
  const paths = ['/rootDesc.xml', '/description.xml', '/igd.xml', '/gatedesc.xml'];
  return open.flatMap(p => paths.map(path => `http://${ip}:${p}${path}`));
}

let igdUrl = null, igdSearching = false, igdTried = false, igdFails = 0; // discovery runs once per live session, in the background
// Only the gateway is trusted: any device on the LAN can answer SSDP with a LOCATION pointing anywhere.
async function igdFrom(locations, gw) {
  for (const loc of locations) {
    try {
      if (new URL(loc).hostname !== gw) continue;
      const url = controlUrlFrom(await (await fetch(loc, { signal: AbortSignal.timeout(1500) })).text(), loc);
      if (url && new URL(url).hostname === gw) return url;
    } catch {}
  }
  return null;
}
async function findIgd(gw) {
  if (!gw) return null;
  return (await igdFrom(await ssdpLocations(), gw)) ?? igdFrom(await scanForDescription(gw), gw); // scan only if SSDP fails
}

const soapCall = (url, action) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${WCIC}#${action}"` },
  body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${WCIC}"/></s:Body></s:Envelope>`,
  signal: AbortSignal.timeout(1500),
}).then(r => r.text()).then(t => Number(t.match(/<NewTotalBytes\w+>(\d+)</)?.[1] ?? NaN));

async function wanBytes(gw) {
  if (!igdUrl && !igdSearching && !igdTried) {
    igdSearching = true;
    findIgd(gw).then(u => { igdUrl = u; igdSearching = false; igdTried = true; });
  }
  const url = igdUrl;
  if (!url) return null;
  try {
    const [rx, tx] = await Promise.all([soapCall(url, 'GetTotalBytesReceived'), soapCall(url, 'GetTotalBytesSent')]);
    if (Number.isFinite(rx) && Number.isFinite(tx)) { igdFails = 0; return { rx, tx }; }
  } catch {}
  if (++igdFails >= 10) { igdUrl = null; igdTried = false; igdFails = 0; } // router rebooted onto a new port: find it again
  return null;
}

// Byte counter delta per second. Many routers keep 32-bit counters, so a drop means it wrapped.
// ponytail: a router reboot also looks like a wrap and gives one bogus spike.
export const counterRate = (cur, prev, dt) => ((cur >= prev ? cur - prev : cur + 2 ** 32 - prev) / dt);

const clients = new Set();
let timer, prev, prevWan, ticks = 0;
const latest = { router: null, internet: null, devices: {}, connections: null, pihole: null };

async function tick() {
  const home = current ?? (current = await lan());
  const iface = home?.iface, gw = home?.gw;
  const graph = await cache?.catch(() => null);
  // Pings update `latest` in the background so a slow reply never delays the tick.
  if (ticks % 2 === 0) {
    if (gw) ping(gw).then(ms => { latest.router = ms; });
    ping(INTERNET).then(ms => { latest.internet = ms; });
  }
  if (ticks % 10 === 0) piholeStats(ticks % 60 === 0).then(p => { latest.pihole = p; });
  if (ticks % 3 === 0) connections(graph).then(list => { latest.connections = list; });
  if (ticks % 5 === 0) {
    for (const n of graph?.nodes ?? []) if (n.kind === 'device') ping(n.ip).then(ms => { latest.devices[n.ip] = ms; });
  }
  ticks++;

  const [bytes, wan] = await Promise.all([iface ? ifaceBytes(iface) : null, wanBytes(gw)]);
  const conns = latest.connections?.reduce((n, c) => n + c.count, 0) ?? null;
  const t = Date.now();
  const dt = prev && (t - prev.t) / 1000;
  const rate = k => (bytes && prev ? Math.max(0, (bytes[k] - prev[k]) / dt) : null);
  const wanRate = k => (wan && prevWan ? counterRate(wan[k], prevWan[k], (t - prevWan.t) / 1000) : null);
  const sample = { t, rx: rate('rx'), tx: rate('tx'), wanRx: wanRate('rx'), wanTx: wanRate('tx'), conns, ...latest, devices: { ...latest.devices } };
  prev = bytes && { t, ...bytes };
  prevWan = wan && { t, ...wan };
  for (const res of clients) res.write(`data: ${JSON.stringify(sample)}\n\n`);
}

export function live(req, res) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  clients.add(res);
  if (!timer) { // only sample while someone is watching
    prev = prevWan = null;
    ticks = 0;
    igdTried = false; // a failed router discovery gets another go each session
    timer = setInterval(tick, 1000);
    tick();
  }
  req.on('close', () => {
    clients.delete(res);
    if (!clients.size) { clearInterval(timer); timer = null; }
  });
}

// Blocks DNS rebinding: a web page on someone else's domain can't point that name at this server and read your
// device list. Plain IPs, localhost, *.local and this machine's hostname are allowed; add more with ALLOWED_HOSTS.
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS ?? '').toLowerCase().split(',').filter(Boolean);
export function hostAllowed(header) {
  const name = (header ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  return net.isIP(name) > 0 || name === 'localhost' || name.endsWith('.local')
    || name === os.hostname().toLowerCase() || ALLOWED_HOSTS.includes(name);
}

// ---- mDNS: answer "<NETMAP_HOSTNAME>.local" with this machine's LAN address, so http://netmap.local works ----
// Plain dgram, no dependency. Linux hosts usually run avahi on 5353 too; reuseAddr lets both listen.
// ponytail: answers A queries by multicast only (no unicast/legacy replies, no name-conflict probing).
const MDNS_NAME = `${(process.env.NETMAP_HOSTNAME ?? 'netmap').toLowerCase()}.local`;

export function mdnsQuestions(buf) {
  if (buf.length < 12 || buf[2] & 0x80) return []; // too short, or a response (QR bit) rather than a query
  const out = [];
  let off = 12;
  for (let q = buf.readUInt16BE(4); q > 0; q--) {
    const labels = [];
    while (off < buf.length && buf[off] !== 0) {
      if ((buf[off] & 0xc0) === 0xc0) return out; // name compression inside questions is rare; stop there
      labels.push(buf.toString('utf8', off + 1, off + 1 + buf[off]));
      off += buf[off] + 1;
    }
    off += 1;
    if (off + 4 > buf.length) return out;
    out.push({ name: labels.join('.').toLowerCase(), type: buf.readUInt16BE(off) });
    off += 4;
  }
  return out;
}

export function mdnsAnswer(name, ip) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(0x8400, 2); // response + authoritative
  head.writeUInt16BE(1, 6); // one answer
  const labels = name.split('.').flatMap(l => [Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)]);
  const rr = Buffer.alloc(10);
  rr.writeUInt16BE(1, 0); // A
  rr.writeUInt16BE(0x8001, 2); // IN, cache-flush (we own this name)
  rr.writeUInt32BE(120, 4); // TTL seconds
  rr.writeUInt16BE(4, 8);
  return Buffer.concat([head, ...labels, Buffer.from([0]), rr, Buffer.from(ip.split('.').map(Number))]);
}

async function startMdns() {
  const home = current ?? (current = await lan());
  if (!home) return;
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const answer = () => s.send(mdnsAnswer(MDNS_NAME, (current ?? home).address), 5353, '224.0.0.251');
  s.on('error', e => console.warn(`mDNS unavailable (${e.message}); open netmap by IP address instead.`));
  s.on('message', msg => {
    if (mdnsQuestions(msg).some(q => q.name === MDNS_NAME && (q.type === 1 || q.type === 255))) answer();
  });
  s.bind(5353, () => {
    try { s.addMembership('224.0.0.251', home.address); s.setMulticastInterface(home.address); } catch {}
    answer(); // announce once so caches pick the name up straight away
    console.log(`also at http://${MDNS_NAME}${PORT === 80 ? '' : `:${PORT}`}`);
  });
}

const DIST = fileURLToPath(new URL('./dist/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
async function serveStatic(req, res) {
  const file = resolve(DIST, '.' + decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!(file + sep).startsWith(DIST)) return res.writeHead(404).end();
  try { res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream').end(await readFile(file)); }
  catch {
    try { res.setHeader('content-type', 'text/html').end(await readFile(DIST + 'index.html')); }
    catch { res.writeHead(503).end('UI not built. Run: npm run build (or npm run dev)'); }
  }
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain && process.argv.includes('--test')) {
  const mac = parseArp('router.lan (192.168.1.1) at 0:1a:2b:c:4d:5e on en0 ifscope [ethernet]\n'
    + '? (192.168.1.42) at aa:bb:cc:dd:ee:ff [ether] on eth0\n'
    + '? (192.168.1.255) at ff:ff:ff:ff:ff:ff on en0\n'
    + '? (224.0.0.251) at 1:0:5e:0:0:fb on en0\n'
    + '? (192.168.1.9) at (incomplete) on en0');
  assert.deepStrictEqual(mac, [
    { name: 'router.lan', ip: '192.168.1.1', mac: '00:1a:2b:0c:4d:5e' },
    { name: null, ip: '192.168.1.42', mac: 'aa:bb:cc:dd:ee:ff' },
  ]);
  assert.deepStrictEqual(parseNetstatIb('Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll\n'
    + 'en0 1500 <Link#14> 02:00:00:00:00:01 1000 0 500000 900 0 70000 0\n'
    + 'en0 1500 laptop.loc fe80::1 1000 - 500000 900 - 70000 -'), { rx: 500000, tx: 70000 });
  assert.strictEqual(parsePing('64 bytes from 1.1.1.1: icmp_seq=0 ttl=59 time=14.089 ms'), 14.089);
  assert.strictEqual(parsePing('rtt min/avg/max = 0.1/0.1/0.1 ms\n64 bytes: time<1 ms'), 1);
  assert.strictEqual(parsePing('Request timeout for icmp_seq 0'), null);
  assert.strictEqual(controlUrlFrom('<service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/ctl/L3F</controlURL></service>'
    + '<service><serviceType>urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1</serviceType><SCPDURL>/x.xml</SCPDURL><controlURL>/ctl/CmnIfCfg</controlURL></service>',
    'http://192.168.1.1:49152/rootDesc.xml'), 'http://192.168.1.1:49152/ctl/CmnIfCfg');
  assert.strictEqual(controlUrlFrom('<root/>', 'http://x/'), null);
  assert.strictEqual(counterRate(3000, 1000, 2), 1000);
  const hosts = subnetHosts('192.168.1.50', '255.255.255.0');
  assert.deepStrictEqual([hosts.length, hosts[0], hosts.at(-1)], [254, '192.168.1.1', '192.168.1.254']);
  const h22 = subnetHosts('10.0.5.7', '255.255.252.0');
  assert.deepStrictEqual([h22.length, h22[0], h22.at(-1)], [1022, '10.0.4.1', '10.0.7.254']);
  assert.ok(hostAllowed('192.168.1.20:3000') && hostAllowed('[::1]:3000') && hostAllowed('localhost:5173') && hostAllowed('pi.local'));
  assert.ok(!hostAllowed('evil.example.com') && !hostAllowed('192.168.1.20.nip.io') && !hostAllowed(undefined));
  const lsof = parseLsof('COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n'
    + 'Google\\x20Chrome 3384 me 24u IPv4 0xdb 0t0 TCP 192.168.1.50:54534->142.250.1.1:443 (ESTABLISHED)\n'
    + 'Google\\x20Chrome 3384 me 25u IPv4 0xdc 0t0 TCP 192.168.1.50:54535->142.250.1.1:443 (ESTABLISHED)\n'
    + 'node 7441 me 29u IPv4 0x14 0t0 TCP 127.0.0.1:50487->127.0.0.1:50477 (ESTABLISHED)\n'
    + 'rapportd 1195 me 20u IPv6 0x7e 0t0 TCP [fe80::1]:54473->[fe80::2]:60377 (ESTABLISHED)\n'
    + 'sshd 99 me 3u IPv4 0x1 0t0 TCP 192.168.1.50:22 (LISTEN)');
  assert.deepStrictEqual(groupConnections(lsof).map(c => [c.app, c.host, c.port, c.count]),
    [['Google Chrome', '142.250.1.1', 443, 2], ['rapportd', 'fe80::2', 60377, 1]]);
  assert.deepStrictEqual(parseNetstat('tcp 0 0 172.17.0.2:3000 172.17.0.1:5555 ESTABLISHED\ntcp 0 0 ::ffff:10.0.0.2:22 ::ffff:10.0.0.9:6000 ESTABLISHED\ntcp 0 0 0.0.0.0:22 0.0.0.0:* LISTEN'),
    [{ app: null, pid: null, host: '172.17.0.1', port: 5555 }, { app: null, pid: null, host: '10.0.0.9', port: 6000 }]);
  assert.ok(isPiholeAuth('{"session":{"valid":false,"totp":false,"sid":null,"validity":-1,"message":"no SID provided"},"took":1e-5}'));
  assert.ok(!isPiholeAuth('{"error":"unauthorized"}') && !isPiholeAuth('<html>login</html>'));
  // a real query for netmap.local (type A, QU bit set) as macOS sends it
  const query = Buffer.from('000000000001000000000000066e65746d6170056c6f63616c0000018001', 'hex');
  assert.deepStrictEqual(mdnsQuestions(query), [{ name: 'netmap.local', type: 1 }]);
  const ans = mdnsAnswer('netmap.local', '192.168.1.50');
  assert.deepStrictEqual(mdnsQuestions(ans), []); // our answer is a response, never mistaken for a query
  assert.strictEqual(ans.subarray(-4).join('.'), '192.168.1.50');
  assert.strictEqual(ans.readUInt16BE(6), 1);
  assert.strictEqual(clampMask('255.255.0.0'), '255.255.255.0');
  assert.strictEqual(counterRate(500, 2 ** 32 - 500, 1), 1000); // 32-bit wrap
  console.log('ok');
} else if (isMain) {
  http.createServer((req, res) =>
    !hostAllowed(req.headers.host) ? res.writeHead(403).end('Host not allowed. Open netmap by IP address, or add this name to ALLOWED_HOSTS.')
      : req.url.startsWith('/api/graph') ? api(req, res) : req.url.startsWith('/api/live') ? live(req, res) : serveStatic(req, res))
    .listen(PORT, HOST, () => {
      console.log(`http://${HOST}:${PORT}`);
      // Only advertise the name when other devices can actually connect. NETMAP_HOSTNAME= (empty) turns it off.
      if (process.env.NETMAP_HOSTNAME !== '' && !/^(127\.|localhost$|::1$)/.test(HOST)) startMdns();
    });
}
