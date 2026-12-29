// The numeric series averaged into 1 s, 10 s and 1 min buckets.
// ponytail: in memory only (about 1,600 points per series); a restart starts empty. Persist to disk if that matters.
import type { History, HistoryPoint, Range, Sample } from '../shared/types.ts';

export const RANGES: Record<Range, { step: number; max: number }> = {
  '60s': { step: 1000, max: 60 },
  '10m': { step: 10_000, max: 60 },
  '24h': { step: 60_000, max: 1440 },
};
const SERIES = ['rx', 'tx', 'wanRx', 'wanTx', 'router', 'internet', 'conns'] as const;

type Bucket = { t: number; sum: Record<string, number>; n: Record<string, number>; seen: Set<string> };

export function createHistory() {
  const buckets: Record<Range, Bucket[]> = { '60s': [], '10m': [], '24h': [] };

  function record(sample: Pick<Sample, 't' | 'devices'> & Partial<Sample>) {
    const values: [string, number | null][] = [
      ...SERIES.map(k => [k, (sample[k] as number | null | undefined) ?? null] as [string, number | null]),
      ...Object.entries(sample.devices ?? {}).map(([ip, v]) => [`dev:${ip}`, v] as [string, number | null]),
    ];
    for (const range of Object.keys(RANGES) as Range[]) {
      const { step, max } = RANGES[range], list = buckets[range], t = Math.floor(sample.t / step) * step;
      let b = list.at(-1);
      if (b?.t !== t) {
        list.push(b = { t, sum: {}, n: {}, seen: new Set() });
        if (list.length > max) list.shift();
      }
      for (const [k, v] of values) {
        b.seen.add(k);
        if (v != null) { b.sum[k] = (b.sum[k] ?? 0) + v; b.n[k] = (b.n[k] ?? 0) + 1; }
      }
    }
  }

  // A bucket's value is the mean of the samples that had one; null when every sample was null (e.g. no ping reply).
  function get(range: Range): History {
    const points = buckets[range].map(b => Object.fromEntries([['t', b.t], ...[...b.seen].map(k => [k, b.n[k] ? b.sum[k] / b.n[k] : null])]) as HistoryPoint);
    return { ...RANGES[range], points };
  }

  return { record, get };
}
