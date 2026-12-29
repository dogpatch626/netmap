// All settings come from the environment (or ./.env), validated once at startup.
export type Config = {
  host: string; // 127.0.0.1 = this machine only; 0.0.0.0 = other devices on your LAN too
  port: number;
  pingTarget: string; // internet latency target
  allowedHosts: string[]; // extra Host names to accept (DNS-rebinding guard)
  piholeUrl: string | null; // skip Pi-hole detection and use this
  piholePassword: string | null;
  logLevel: string;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be a number from 1 to 65535, got "${env.PORT}".`);
  if (env.PIHOLE_URL && !/^https?:\/\//.test(env.PIHOLE_URL)) throw new Error(`PIHOLE_URL must start with http:// or https://, got "${env.PIHOLE_URL}".`);
  return {
    host: env.HOST || '127.0.0.1',
    port,
    pingTarget: env.PING_TARGET || '1.1.1.1',
    allowedHosts: (env.ALLOWED_HOSTS ?? '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
    piholeUrl: env.PIHOLE_URL?.replace(/\/$/, '') || null,
    piholePassword: env.PIHOLE_PASSWORD || null,
    logLevel: env.LOG_LEVEL || 'info',
  };
}
