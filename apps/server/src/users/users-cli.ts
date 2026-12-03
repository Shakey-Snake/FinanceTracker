// Manage who can sign in. Each person has their own, completely separate finances.
//
//   npm run users                            list everyone
//   npm run users -- add <name>              add a person (asks for their PIN)
//        [--pin-from-env VAR] [--if-missing]  (non-interactive; used by the demo)
//   npm run users -- pin <name>              change someone's PIN (signs them out everywhere)
//   npm run users -- rename <name> <new>     rename someone
//   npm run users -- akahu <name>            save someone's Akahu tokens (asks for them)
//   npm run users -- akahu <name> --clear    forget someone's saved Akahu tokens
//   npm run users -- remove <name>           remove someone (their data file is kept)
//
// Names with spaces need quotes: npm run users -- add "Sam Smith"
import { akahuTokensSchema, pinSchema } from '@finance/shared';
import { AkahuAuthError, AkahuClient } from '../akahu/client';
import { loadConfig, loadDotenv } from '../config';
import { ask, askHidden, askNewPin, flag } from '../lib/prompt';
import { Registry, registryPaths, UserError, type User } from './registry';

const validatePin = (p: string) => {
  const r = pinSchema.safeParse(p);
  return r.success ? null : r.error.issues[0]!.message;
};

const USAGE = `Usage:
  npm run users                            list everyone
  npm run users -- add <name>              add a person
  npm run users -- pin <name>              change someone's PIN
  npm run users -- rename <name> <new>     rename someone
  npm run users -- akahu <name> [--clear]  save (or forget) someone's Akahu tokens
  npm run users -- remove <name>           remove someone (their data file is kept)`;

async function main() {
  loadDotenv();
  const config = loadConfig();
  const [command = 'list', ...rest] = process.argv.slice(2);
  const pinVar = flag(rest, '--pin-from-env');
  const args = rest.filter((a) => !a.startsWith('--') && a !== pinVar);
  const registry = new Registry(registryPaths(config.dbPath), config.sessionSecret);

  const akahuText = (u: User) => {
    if (u.akahuAppToken) return 'Akahu: saved tokens';
    if (registry.isPrimary(u) && config.akahu) return 'Akahu: tokens in .env';
    return 'Akahu: not connected';
  };
  const need = (n: number) => {
    if (args.length < n) throw new UserError(USAGE);
  };

  try {
    switch (command) {
      case 'list': {
        const people = registry.list();
        if (people.length === 0) {
          console.log('No one is set up yet. Add someone with: npm run users -- add <name>');
        }
        for (const u of people) {
          console.log(`${u.name}  (${akahuText(u)}; data: ${registry.paths.resolve(u.dbFile)})`);
        }
        break;
      }
      case 'add': {
        need(1);
        if (rest.includes('--if-missing') && registry.findByName(args[0]!)) {
          console.log(`"${args[0]}" already exists.`);
          break;
        }
        const pin = pinVar ? (process.env[pinVar] ?? '') : await askNewPin(validatePin);
        if (!pin) throw new UserError(`Environment variable ${pinVar} is not set`);
        const u = await registry.add(args[0]!, pin);
        console.log(`Added "${u.name}". Their data: ${registry.paths.resolve(u.dbFile)}`);
        if (!registry.isPrimary(u) || !config.akahu) {
          console.log(
            'To see their bank accounts, they connect Akahu in Manage → Settings after signing in',
          );
          console.log(`(or run: npm run users -- akahu "${u.name}").`);
        }
        break;
      }
      case 'pin': {
        need(1);
        const u = registry.require(args[0]!);
        await registry.setPin(u.id, await askNewPin(validatePin));
        console.log(`PIN changed for "${u.name}". They were signed out everywhere.`);
        break;
      }
      case 'rename': {
        need(2);
        const u = registry.rename(registry.require(args[0]!).id, args[1]!);
        console.log(`Renamed to "${u.name}".`);
        break;
      }
      case 'akahu': {
        need(1);
        const u = registry.require(args[0]!);
        if (rest.includes('--clear')) {
          registry.setAkahuTokens(u.id, null);
          console.log(`Forgot the Akahu tokens saved for "${u.name}". ${akahuText(u)}.`);
          break;
        }
        console.log('From your Akahu personal app (my.akahu.nz → Developers):');
        const tokens = akahuTokensSchema.parse({
          appToken: await askHidden('App ID Token: '),
          userToken: await askHidden('User Access Token: '),
        });
        try {
          await new AkahuClient({ ...tokens, baseUrl: config.akahuBaseUrl }).getAccounts();
        } catch (err) {
          if (err instanceof AkahuAuthError) {
            throw new UserError('Akahu didn’t accept those tokens; nothing was saved.');
          }
          throw err;
        }
        registry.setAkahuTokens(u.id, tokens);
        console.log(`Saved. "${u.name}" can now sync (npm run sync -- --user "${u.name}").`);
        break;
      }
      case 'remove': {
        need(1);
        const u = registry.require(args[0]!);
        const answer = await ask(
          `Remove "${u.name}"? They won't be able to sign in. Their data file is kept. Type their name to confirm: `,
        );
        if (answer.toLowerCase() !== u.name.toLowerCase()) {
          console.log('Not removed.');
          break;
        }
        registry.remove(u.id);
        console.log(
          `Removed "${u.name}". Their data is still in ${registry.paths.resolve(u.dbFile)}.`,
        );
        break;
      }
      default:
        throw new UserError(USAGE);
    }
  } finally {
    registry.close();
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
