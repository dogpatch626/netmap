import { readFile } from 'node:fs/promises';
import { run } from './exec.ts';

export type Bytes = { rx: number; tx: number };

export function parseNetstatIb(text: string): Bytes | null {
  const f = text.split('\n').find(l => l.includes('<Link#'))?.trim().split(/\s+/);
  return f ? { rx: Number(f.at(-5)), tx: Number(f.at(-2)) } : null; // counted from the right: Address can be blank
}

// Interface byte counters: netstat on macOS, /proc/net/dev on Linux.
export async function ifaceBytes(iface: string): Promise<Bytes | null> {
  try {
    const b = parseNetstatIb((await run('netstat', ['-ib', '-I', iface])).stdout);
    if (b) return b;
  } catch {}
  try {
    const line = (await readFile('/proc/net/dev', 'utf8')).split('\n').find(l => l.trim().startsWith(iface + ':'));
    const f = line!.split(':')[1].trim().split(/\s+/);
    return { rx: Number(f[0]), tx: Number(f[8]) };
  } catch {
    return null;
  }
}

// Byte counter delta per second. Many routers keep 32-bit counters, so a drop means it wrapped.
// ponytail: a router reboot also looks like a wrap and gives one bogus spike.
export const counterRate = (cur: number, prev: number, dt: number) => (cur >= prev ? cur - prev : cur + 2 ** 32 - prev) / dt;
