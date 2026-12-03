import readline from 'node:readline';

/** Asks a question on the terminal, masking what's typed (PINs, tokens). */
export function askHidden(question: string): Promise<string> {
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

/** Asks a question on the terminal and returns the answer. */
export function ask(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/** Asks for a new PIN twice. */
export async function askNewPin(validate: (pin: string) => string | null): Promise<string> {
  const pin = await askHidden('New PIN (6–12 digits): ');
  const problem = validate(pin);
  if (problem) throw new Error(problem);
  const again = await askHidden('Repeat PIN: ');
  if (again !== pin) throw new Error('PINs did not match');
  return pin;
}

/** The value after `--flag`, if given. */
export function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}
