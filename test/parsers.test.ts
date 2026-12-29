import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../server/config.ts';
import { createHistory } from '../server/history.ts';
import { hostAllowed } from '../server/hosts.ts';
import { groupConnections, parseLsof, parseNetstat } from '../server/net/connections.ts';
import { clampMask, parseArp, subnetHosts } from '../server/net/lan.ts';
import { parsePing } from '../server/net/ping.ts';
import { counterRate, parseNetstatIb } from '../server/net/traffic.ts';
import { controlUrlFrom } from '../server/net/upnp.ts';
import { isPiholeAuth } from '../server/pihole.ts';

test('parseArp keeps real devices, skips broadcast, multicast and incomplete entries', () => {
  const out = parseArp('router.lan (192.168.1.1) at 0:1a:2b:c:4d:5e on en0 ifscope [ethernet]\n'
    + '? (192.168.1.42) at aa:bb:cc:dd:ee:ff [ether] on eth0\n'
    + '? (192.168.1.255) at ff:ff:ff:ff:ff:ff on en0\n'
    + '? (224.0.0.251) at 1:0:5e:0:0:fb on en0\n'
    + '? (192.168.1.9) at (incomplete) on en0');
  assert.deepEqual(out, [
    { name: 'router.lan', ip: '192.168.1.1', mac: '00:1a:2b:0c:4d:5e' },
    { name: null, ip: '192.168.1.42', mac: 'aa:bb:cc:dd:ee:ff' },
  ]);
});

test('subnet sweep covers the whole subnet, capped at /22', () => {
  const h24 = subnetHosts('192.168.1.50', '255.255.255.0');
  assert.deepEqual([h24.length, h24[0], h24.at(-1)], [254, '192.168.1.1', '192.168.1.254']);
  const h22 = subnetHosts('10.0.5.7', '255.255.252.0');
  assert.deepEqual([h22.length, h22[0], h22.at(-1)], [1022, '10.0.4.1', '10.0.7.254']);
  assert.equal(clampMask('255.255.0.0'), '255.255.255.0');
});

test('traffic counters: netstat parsing and 32-bit wrap', () => {
  assert.deepEqual(parseNetstatIb('Name Mtu Network Address Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll\n'
    + 'en0 1500 <Link#14> 02:00:00:00:00:01 1000 0 500000 900 0 70000 0\n'
    + 'en0 1500 laptop.loc fe80::1 1000 - 500000 900 - 70000 -'), { rx: 500000, tx: 70000 });
  assert.equal(counterRate(3000, 1000, 2), 1000);
  assert.equal(counterRate(500, 2 ** 32 - 500, 1), 1000);
});

test('parsePing reads time= and time<, null on timeout', () => {
  assert.equal(parsePing('64 bytes from 1.1.1.1: icmp_seq=0 ttl=59 time=14.089 ms'), 14.089);
  assert.equal(parsePing('64 bytes: time<1 ms'), 1);
  assert.equal(parsePing('Request timeout for icmp_seq 0'), null);
});

test('connections: lsof and busybox netstat, grouped, loopback dropped', () => {
  const lsof = parseLsof('COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\n'
    + 'Google\\x20Chrome 3384 me 24u IPv4 0xdb 0t0 TCP 192.168.1.50:54534->142.250.1.1:443 (ESTABLISHED)\n'
    + 'Google\\x20Chrome 3384 me 25u IPv4 0xdc 0t0 TCP 192.168.1.50:54535->142.250.1.1:443 (ESTABLISHED)\n'
    + 'node 7441 me 29u IPv4 0x14 0t0 TCP 127.0.0.1:50487->127.0.0.1:50477 (ESTABLISHED)\n'
    + 'rapportd 1195 me 20u IPv6 0x7e 0t0 TCP [fe80::1]:54473->[fe80::2]:60377 (ESTABLISHED)\n'
    + 'sshd 99 me 3u IPv4 0x1 0t0 TCP 192.168.1.50:22 (LISTEN)');
  assert.deepEqual(groupConnections(lsof).map(c => [c.app, c.host, c.port, c.count]),
    [['Google Chrome', '142.250.1.1', 443, 2], ['rapportd', 'fe80::2', 60377, 1]]);
  assert.deepEqual(parseNetstat('tcp 0 0 172.17.0.2:3000 172.17.0.1:5555 ESTABLISHED\ntcp 0 0 ::ffff:10.0.0.2:22 ::ffff:10.0.0.9:6000 ESTABLISHED\ntcp 0 0 0.0.0.0:22 0.0.0.0:* LISTEN'),
    [{ app: null, pid: null, host: '172.17.0.1', port: 5555 }, { app: null, pid: null, host: '10.0.0.9', port: 6000 }]);
});

test('UPnP control URL is resolved against the description URL', () => {
  assert.equal(controlUrlFrom('<service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/ctl/L3F</controlURL></service>'
    + '<service><serviceType>urn:schemas-upnp-org:service:WANCommonInterfaceConfig:1</serviceType><SCPDURL>/x.xml</SCPDURL><controlURL>/ctl/CmnIfCfg</controlURL></service>',
    'http://192.168.1.1:49152/rootDesc.xml'), 'http://192.168.1.1:49152/ctl/CmnIfCfg');
  assert.equal(controlUrlFrom('<root/>', 'http://x/'), null);
});

test('Pi-hole v6 is recognised by its /api/auth reply', () => {
  assert.ok(isPiholeAuth('{"session":{"valid":false,"totp":false,"sid":null,"validity":-1,"message":"no SID provided"},"took":1e-5}'));
  assert.ok(!isPiholeAuth('{"error":"unauthorized"}'));
  assert.ok(!isPiholeAuth('<html>login</html>'));
});

test('host guard allows local names, refuses foreign ones', () => {
  for (const h of ['192.168.1.20:3000', '[::1]:3000', 'localhost:5173', 'pi.local', 'netmap.localhost:3000']) assert.ok(hostAllowed(h), h);
  for (const h of ['evil.example.com', '192.168.1.20.nip.io', 'localhost.evil.com', undefined]) assert.ok(!hostAllowed(h), String(h));
  assert.ok(hostAllowed('netmap.home', ['netmap.home']));
});

test('history buckets average non-null values; all-null stays null', () => {
  const h = createHistory();
  h.record({ t: 10_000, rx: 100, router: 2, devices: { '10.0.0.5': null } });
  h.record({ t: 10_500, rx: 300, router: null, devices: { '10.0.0.5': null } });
  h.record({ t: 11_000, rx: 50, router: 4, devices: { '10.0.0.5': 7 } });
  assert.deepEqual(h.get('10m').points.map(p => [p.t, p.rx, p.router, p['dev:10.0.0.5']]), [[10_000, 150, 3, 7]]);
  assert.deepEqual(h.get('60s').points.map(p => [p.t, p.rx, p['dev:10.0.0.5']]), [[10_000, 200, null], [11_000, 50, 7]]);
});

test('config is validated at startup', () => {
  assert.equal(loadConfig({}).port, 3000);
  assert.deepEqual(loadConfig({ ALLOWED_HOSTS: 'A.home, b.lan' }).allowedHosts, ['a.home', 'b.lan']);
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ PIHOLE_URL: '192.168.1.2' }), /PIHOLE_URL/);
});
