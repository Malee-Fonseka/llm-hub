import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** The folder with the built program. */
    readonly dist: string;
  }
}

// Once for all tests: the program as `pnpm build` makes it, with a small web app.
export default function setup({ provide }: TestProject): () => void {
  const root = mkdtempSync(join(tmpdir(), "llm-hub-contract-"));
  const web = join(root, "web");
  mkdirSync(web);
  writeFileSync(join(web, "index.html"), "<title>llm-hub</title>");
  const script = fileURLToPath(new URL("../../build.mjs", import.meta.url).href);
  execFileSync(process.execPath, [script, join(root, "dist"), web]);
  provide("dist", join(root, "dist"));
  return () => {
    rmSync(root, { recursive: true, force: true });
  };
}
