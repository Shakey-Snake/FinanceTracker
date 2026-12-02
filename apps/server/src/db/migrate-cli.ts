import { loadConfig, loadDotenv } from '../config';
import { openDb, runMigrations } from './client';

loadDotenv();
const config = loadConfig();
const handle = openDb(config.dbPath);
runMigrations(handle.db);
handle.close();
console.log(`Migrations applied to ${config.dbPath}`);
