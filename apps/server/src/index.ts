import { buildApp } from './app';
import { loadConfig, loadDotenv } from './config';

loadDotenv();
const config = loadConfig();
const app = await buildApp({ config });

const people = app.registry?.list() ?? [];
if (people.length === 0) {
  app.log.warn('No one is set up yet. Run `npm run set-pin` to create the first PIN.');
} else if (!people.some((u) => app.workspaces.credentials(u))) {
  app.log.warn('No one has Akahu connected yet; sync is unavailable until someone does.');
}

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
