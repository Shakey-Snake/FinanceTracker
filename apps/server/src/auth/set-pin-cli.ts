// Usage: npm run set-pin                       (prompts twice, input hidden)
//        npm run set-pin -- --user Sam         (when more than one person uses the app)
//        npm run set-pin -- --from-env DEMO_PIN   (non-interactive; used by the demo and e2e)
//
// With no one set up yet, this creates the first person (named "Me" unless --user is given),
// whose data is DB_PATH. To add more people, use `npm run users -- add <name>`.
import { pinSchema } from '@finance/shared';
import { loadConfig, loadDotenv } from '../config';
import { askNewPin, flag } from '../lib/prompt';
import { FIRST_USER_NAME, Registry, registryPaths, UserError } from '../users/registry';

async function main() {
  loadDotenv();
  const config = loadConfig();
  const argv = process.argv.slice(2);
  const name = flag(argv, '--user');
  const fromEnv = flag(argv, '--from-env');

  let pin: string;
  if (argv.includes('--from-env')) {
    pin = (fromEnv && process.env[fromEnv]) || '';
    if (!pin) throw new Error(`Environment variable ${fromEnv ?? '(missing)'} is not set`);
  } else {
    pin = await askNewPin((p) => {
      const r = pinSchema.safeParse(p);
      return r.success ? null : r.error.issues[0]!.message;
    });
  }

  const registry = new Registry(registryPaths(config.dbPath), config.sessionSecret);
  try {
    const people = registry.list();
    if (people.length === 0) {
      const user = await registry.add(name ?? FIRST_USER_NAME, pin);
      console.log(
        `Set up "${user.name}" with that PIN (data: ${registry.paths.resolve(user.dbFile)}).`,
      );
      return;
    }
    let user;
    if (name) user = registry.require(name);
    else if (people.length === 1) user = people[0]!;
    else {
      throw new UserError(
        `More than one person uses the app; say whose PIN with --user. People: ${people
          .map((p) => p.name)
          .join(', ')}.`,
      );
    }
    await registry.setPin(user.id, pin);
    console.log(`PIN set for "${user.name}". They were signed out everywhere.`);
  } finally {
    registry.close();
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
