// Production entry: node server/index.ts (Node 24 runs TypeScript directly; there is no build step).
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

try { process.loadEnvFile(); } catch {} // optional ./.env (gitignored), e.g. PIHOLE_PASSWORD

const config = loadConfig();
const app = buildApp({ config, distDir: fileURLToPath(new URL('../dist/', import.meta.url)) });

await app.listen({ host: config.host, port: config.port });
const port = config.port === 80 ? '' : `:${config.port}`;
console.log(`netmap: http://netmap.localhost${port}  (listening on ${config.host}${port})`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close(); // stops the sampler and ends open streams
    process.exit(0);
  });
}
