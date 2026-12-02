// Usage: npm run set-pin            (prompts twice, input hidden)
//        npm run set-pin -- --from-env DEMO_PIN   (non-interactive; used by the demo)
import readline from 'node:readline';
import { pinSchema } from '@finance/shared';
import { loadConfig, loadDotenv } from '../config';
import { openDb, runMigrations } from '../db/client';
import { setPin } from './auth';

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    const rlAny = rl as unknown as {
      _writeToOutput: (s: string) => void;
      output: NodeJS.WriteStream;
    };
    let prompted = false;
    rlAny._writeToOutput = (s: string) => {
      // Print the prompt once, then mask everything typed.
      if (!prompted) {
        rlAny.output.write(s);
        prompted = true;
      } else if (s.includes('\n') || s.includes('\r')) {
        rlAny.output.write('\n');
      } else {
        rlAny.output.write('*'.repeat(s.length > 1 ? 0 : 1));
      }
    };
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

async function main() {
  loadDotenv();
  const config = loadConfig();
  const fromEnvIdx = process.argv.indexOf('--from-env');

  let pin: string;
  if (fromEnvIdx !== -1) {
    const name = process.argv[fromEnvIdx + 1];
    pin = (name && process.env[name]) || '';
    if (!pin) throw new Error(`Environment variable ${name ?? '(missing)'} is not set`);
  } else {
    pin = await askHidden('New PIN (6–12 digits): ');
    const check = pinSchema.safeParse(pin);
    if (!check.success) throw new Error(check.error.issues[0]!.message);
    const again = await askHidden('Repeat PIN: ');
    if (again !== pin) throw new Error('PINs did not match');
  }

  const handle = openDb(config.dbPath);
  runMigrations(handle.db);
  await setPin(handle.db, pin);
  handle.close();
  console.log(`PIN set for ${config.dbPath}. All existing sessions were signed out.`);
}

main().catch((err: Error) => {
  console.error(err.message);
  process.exitCode = 1;
});
