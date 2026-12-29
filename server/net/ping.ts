import { run } from './exec.ts';

export const parsePing = (out: string) => Number(out.match(/time[=<]([\d.]+)/)?.[1] ?? NaN) || null;

// One ICMP echo; null when there's no reply within 1.5 s.
export const ping = (ip: string) => run('ping', ['-c', '1', ip], { timeout: 1500 }).then(r => parsePing(r.stdout), () => null);
