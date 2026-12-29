// Whole-home traffic from the router's UPnP IGD byte counters (WANCommonInterfaceConfig).
import dgram from 'node:dgram';
import net from 'node:net';
import type { Bytes } from './traffic.ts';

const WCIC = 'urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1';

export function controlUrlFrom(xml: string, base: string) {
  const path = xml.match(new RegExp(`<serviceType>${WCIC}</serviceType>[\\s\\S]*?<controlURL>([^<]+)`))?.[1];
  return path ? new URL(path, base).href : null;
}

function ssdpLocations(ms = 2500) {
  return new Promise<string[]>(resolve => {
    const s = dgram.createSocket('udp4'), found = new Set<string>();
    s.on('error', () => {});
    s.on('message', m => { const loc = m.toString().match(/^LOCATION:\s*(\S+)/mi)?.[1]; if (loc) found.add(loc); });
    s.bind(() => s.send(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${WCIC}\r\n\r\n`, 1900, '239.255.255.250'));
    setTimeout(() => { s.close(); resolve([...found]); }, ms);
  });
}

// Fallback when multicast is blocked (some VPN/network extensions do this): find the gateway's open
// high ports and look for a UPnP description on them. miniupnpd picks a random port, so it can't be hardcoded.
// ponytail: ~60s one-off TCP sweep of 1024-65535, gentle enough that routers don't throttle it; cache the URL to disk if restarts get annoying.
async function scanForDescription(ip: string) {
  const open: number[] = [];
  let port = 1024;
  const worker = async () => {
    while (port <= 65535) {
      const p = port++;
      await new Promise<void>(done => {
        const c = net.connect({ host: ip, port: p });
        const end = (ok: boolean) => { if (ok) open.push(p); c.destroy(); done(); };
        c.setTimeout(1000).on('connect', () => end(true)).on('timeout', () => end(false)).on('error', () => end(false));
      });
    }
  };
  await Promise.all(Array.from({ length: 200 }, worker));
  const paths = ['/rootDesc.xml', '/description.xml', '/igd.xml', '/gatedesc.xml'];
  return open.flatMap(p => paths.map(path => `http://${ip}:${p}${path}`));
}

// Only the gateway is trusted: any device on the LAN can answer SSDP with a LOCATION pointing anywhere.
async function igdFrom(locations: string[], gw: string) {
  for (const loc of locations) {
    try {
      if (new URL(loc).hostname !== gw) continue;
      const url = controlUrlFrom(await (await fetch(loc, { signal: AbortSignal.timeout(1500) })).text(), loc);
      if (url && new URL(url).hostname === gw) return url;
    } catch {}
  }
  return null;
}
const findIgd = async (gw: string) => (await igdFrom(await ssdpLocations(), gw)) ?? igdFrom(await scanForDescription(gw), gw); // scan only if SSDP fails

const soapCall = (url: string, action: string) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${WCIC}#${action}"` },
  body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${WCIC}"/></s:Body></s:Envelope>`,
  signal: AbortSignal.timeout(1500),
}).then(r => r.text()).then(t => Number(t.match(/<NewTotalBytes\w+>(\d+)</)?.[1] ?? NaN));

// Reads the router's total byte counters. Discovery runs once in the background (it can take a minute);
// read() returns null until it's found, and starts over if the router stops answering (new port after a reboot).
export function createWanCounter() {
  let url: string | null = null, searching = false, tried = false, fails = 0;
  return {
    retry() { if (!url) tried = false; },
    async read(gw: string | undefined): Promise<Bytes | null> {
      if (!gw) return null;
      if (!url && !searching && !tried) {
        searching = true;
        findIgd(gw).then(u => { url = u; }, () => {}).finally(() => { searching = false; tried = true; });
      }
      if (!url) return null;
      try {
        const [rx, tx] = await Promise.all([soapCall(url, 'GetTotalBytesReceived'), soapCall(url, 'GetTotalBytesSent')]);
        if (Number.isFinite(rx) && Number.isFinite(tx)) { fails = 0; return { rx, tx }; }
      } catch {}
      if (++fails >= 10) { url = null; tried = false; fails = 0; }
      return null;
    },
  };
}
