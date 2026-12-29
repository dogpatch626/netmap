// Validated with the dataviz palette checker against the black panel (#0b0b0b): lightness band, CVD and contrast pass.
// Hues follow the entity: router = the router's yellow, internet = the internet node's pink.
export const C = { down: '#2b8fc0', up: '#d9701f', router: '#b08a0a', internet: '#d9488f', device: '#22a6b7', neutral: '#8a8a8a' };

export const bits = (b: number | null | undefined) => {
  if (b == null) return '–';
  const v = b * 8;
  return v < 1e3 ? `${v.toFixed(0)} b/s` : v < 1e6 ? `${(v / 1e3).toFixed(1)} kb/s` : `${(v / 1e6).toFixed(1)} Mb/s`;
};
export const ms = (v: number | null | undefined) => (v == null ? 'no reply' : `${v < 10 ? v.toFixed(1) : v.toFixed(0)} ms`);
export const count = (n: number | null | undefined) => (n == null ? '–' : Math.round(n).toLocaleString());

export const ago = (msAgo: number) => {
  const s = Math.round(msAgo / 1000);
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
};
