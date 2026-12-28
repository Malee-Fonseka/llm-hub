import { createInterface } from "node:readline/promises";

/** Reads input lines: from the terminal with prompts, or from a pipe without them. */
export class Input {
  private readonly piped: Promise<string[]> | undefined;
  private index = 0;

  constructor() {
    this.piped = process.stdin.isTTY ? undefined : readAll();
  }

  get interactive(): boolean {
    return this.piped === undefined;
  }

  async line(prompt: string): Promise<string> {
    if (this.piped !== undefined) return (await this.piped)[this.index++] ?? "";
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(prompt);
    } finally {
      rl.close();
    }
  }

  /** Like `line`, but a terminal shows nothing while typing. */
  async secret(prompt: string): Promise<string> {
    if (this.piped !== undefined) return (await this.piped)[this.index++] ?? "";
    return hiddenLine(prompt);
  }

  /** Shows a secret to the person at the terminal. Not on stdout, which may be kept in a file. */
  show(text: string): void {
    process.stderr.write(`${text}\n`);
  }
}

async function readAll(): Promise<string[]> {
  let text = "";
  for await (const chunk of process.stdin) text += String(chunk);
  return text.split(/\r?\n/);
}

function hiddenLine(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.removeListener("data", onData);
          process.stdout.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130); // Ctrl-C
        }
        if (ch === "\u007f" || ch === "\b") value = Array.from(value).slice(0, -1).join("");
        else if (ch >= " ") value += ch;
      }
    };
    stdin.on("data", onData);
  });
}
