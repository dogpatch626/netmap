import net from 'node:net';
import os from 'node:os';

// Blocks DNS rebinding: a web page on someone else's domain can't point that name at this server and read your
// device list. Plain IPs, localhost and *.localhost (always this machine), *.local and this machine's hostname are
// allowed; add more with ALLOWED_HOSTS.
export function hostAllowed(header: string | undefined, extra: string[] = []) {
  const name = (header ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1');
  return net.isIP(name) > 0 || name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local')
    || name === os.hostname().toLowerCase() || extra.includes(name);
}
