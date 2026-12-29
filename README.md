<img src="assets/icon.svg" width="64" height="64" alt="">

# netmap

A 3D map of your home network, served locally. Built with React, Vite and [react-force-graph-3d](https://github.com/vasturiano/react-force-graph).

```sh
npm install
npm run dev                  # http://netmap.localhost:5173, scanner runs inside Vite
npm run build && npm start   # http://netmap.localhost:3000, this machine only
PORT=80 npm start            # http://netmap.localhost, no port (macOS allows this without sudo)
HOST=0.0.0.0 npm start       # reachable from other devices on your LAN
npm test                     # node:test suite (parsers, routes, Pi-hole client)
npm run typecheck
```

The top band is a flat map: Internet, router, then your devices, with links that thicken with live traffic and a badge on devices that stop responding. Below it, every metric and every device gets one swimlane on a shared time axis (60 s, 10 min or 24 h); hover anywhere to read all of them at that moment. Click a device on the map or its lane for details, or search by name, IP or MAC. The 3D view is still there behind the Map / 3D toggle.

## Docker

Run it on any always-on Linux box on your home network (Raspberry Pi, NAS, home server):

```sh
git clone <this repo> netmap && cd netmap
docker compose up -d --build
```

Then open `http://<that-box's-IP>:3000` from any device on your Wi-Fi.

- **Host networking is required** (`network_mode: host` in `compose.yaml`). The container has to be on your LAN to scan it.
- **Linux only.** Docker Desktop on macOS and Windows runs containers inside a VM that can't see your LAN properly. On a Mac, run `npm start` instead.
- **No setup per network.** It finds the LAN from the default route and uses that interface's real subnet, so `docker0`, `tailscale0` and VPN tunnels are ignored.
- **Anyone on your network can open the page** (there's no login), including the device list and which servers the Docker host is connected to. Your router keeps it off the internet unless you forward port 3000. Set `HOST: 127.0.0.1` in `compose.yaml` to limit it to the Docker host.
- **Whole-home traffic** shows up if your router has UPnP on. Discovery can take up to a minute after the page first opens.

## How it works

1. The server finds your LAN (the interface holding the default gateway) and sends one UDP packet to every address in its subnet (subnets bigger than /22 sweep only the /24 around you). That makes the OS ARP-resolve each address, so devices that ignore ping still show up. No root needed.
2. It reads `arp -a` and finds the gateway (`route -n get default` on macOS, `ip route` on Linux), then returns the graph from `/api/graph`.
3. `src/Topology.tsx` draws the map as SVG, `src/Lanes.tsx` the swimlanes, and `src/Graph3D.tsx` the optional 3D view (three.js). The look is a dark version of the Music Online design language: `src/tokens.css` keeps the same token names as Music Online's `src/styles/tokens.css`.

## Live stats

Sampling starts when the first page opens and then keeps going, one sample a second. `/api/live` streams the latest sample (Server-Sent Events), and `/api/history?range=60s|10m|24h` returns the series averaged into 1 s, 10 s or 1 min buckets. History lives in memory, so it starts empty after a restart. The connection list and Pi-hole stats are only fetched while a page is open.

| Metric | Source |
| --- | --- |
| This computer's download / upload | interface byte counters (`netstat -ib` on macOS, `/proc/net/dev` on Linux) |
| Router and internet ping | `ping` every 2s; internet target is `1.1.1.1`, override with `PING_TARGET` |
| Device status and ping | `ping` each scanned device every 5s; "Not responding" = no reply (asleep, gone, or blocks ping) |
| Open connections (click the count for the list) | `lsof` (app, host, port; every 3s), falling back to `netstat` (no app names, e.g. in Docker); hostnames via reverse DNS |
| Whole home download / upload | the router's UPnP byte counters (`WANCommonInterfaceConfig`), found by SSDP, or by a one-off port scan of the router if multicast is blocked |


## Pi-hole

netmap looks for a Pi-hole (v6) on every device it finds, including the machine it runs on, on ports 80 and 8080. It needs no configuration to find one. To show stats (queries, percent blocked, blocklist size, a 24-hour chart, most blocked domains), give the server a password:

- **Locally:** put `PIHOLE_PASSWORD=...` in a `.env` file in the project root (gitignored), or export it.
- **Docker:** set `PIHOLE_PASSWORD` in `compose.yaml`.

Use an **app password** (Pi-hole → Settings → Web interface / API) rather than your admin password. The password stays on the server; the browser only sees the numbers. For a Pi-hole on another port, set `PIHOLE_URL`. Pi-hole v5 isn't supported.

## Server layout

The server is [Fastify](https://fastify.dev) in TypeScript. Node 24 runs `.ts` files directly, so there's no build step for it. Types shared with the UI live in `shared/types.ts`.

| Path | What it does |
| --- | --- |
| `server/index.ts` | Entry point: loads config, listens, shuts down cleanly on SIGINT/SIGTERM |
| `server/app.ts` | Routes (`/api/graph`, `/api/live`, `/api/history`, `/api/health`), Host check, security headers, the built UI |
| `server/config.ts` | Environment variables, validated at startup |
| `server/monitor.ts` | Scanned graph, the once-a-second sampler, history |
| `server/net/` | LAN discovery and scan, traffic counters, ping, connections, UPnP |
| `server/pihole.ts` | Pi-hole detection and API client |
| `test/` | `node:test` suites; routes are tested in-process with `app.inject()` |

In development, `vite.config.ts` mounts the same Fastify app inside Vite's dev server, so `npm run dev` is still one process.

## Limits

- Every device is drawn connected straight to the gateway. The real wiring (switches, mesh APs) needs SNMP or LLDP.
- Phones often use randomized MAC addresses.
