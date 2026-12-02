/**
 * Entry point: loads configuration, starts the server, scans libraries once
 * at startup, and shuts down cleanly on SIGTERM (what `docker stop` sends).
 */
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

const app = createApp(config);
app.server.listen(config.port, config.host, () => {
  console.log(`Kino is running on port ${config.port}. Data: ${config.dataDir}. Metadata: ${config.tmdbKey ? 'TMDB' : 'local artwork only (set TMDB_API_KEY for posters)'}.`);
  if (app.context.setupCode) {
    console.log('');
    console.log('  First-run setup: open Kino in your browser and enter this setup code:');
    console.log(`      ${app.context.setupCode}`);
    console.log('  (It proves you have access to the server. It changes every restart until setup is done.)');
    console.log('');
  }
  if (!config.https) console.log('Tip: if people reach Kino over HTTPS (for example through Cloudflare Tunnel), set HTTPS=true for Secure cookies and HSTS.');
  app.libraries.scan();
});

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 10_000).unref();
    void app.close().then(() => process.exit(0));
  });
}
