import path from 'node:path';
import { fileURLToPath } from 'node:url';

// This file lives in apps/server/src (dev/tests) or is bundled into apps/server/dist (prod).
// Either way, the server package root is one level up and the repo root three levels up.
const here = path.dirname(fileURLToPath(import.meta.url));

export const serverRoot = path.resolve(here, '..');
export const repoRoot = path.resolve(here, '../../..');
export const migrationsDir = path.join(serverRoot, 'drizzle');
export const webDistDir = path.join(repoRoot, 'apps/web/dist');
