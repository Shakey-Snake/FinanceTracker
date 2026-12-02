import { buildApp } from './app';
import { loadConfig, loadDotenv } from './config';

loadDotenv();
const config = loadConfig();
const app = await buildApp({ config });

if (!config.akahu) {
  app.log.warn('Akahu tokens not set in .env; sync will be unavailable until they are.');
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
