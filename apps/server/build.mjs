// Everything the container needs, in `dist/`: the program in one file, the web app and the migrations.
// Tests choose other folders: `node build.mjs <dist> <web app>`.
import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

const path = (name) => fileURLToPath(new URL(name, import.meta.url));

const [dist = path("dist"), web = path("../web/dist")] = process.argv.slice(2);

rmSync(dist, { recursive: true, force: true });
await build({
  entryPoints: [path("src/main.ts")],
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  outfile: join(dist, "main.cjs"),
  external: ["bufferutil", "utf-8-validate"], // optional parts of ws
  logLevel: "warning",
});
cpSync(web, join(dist, "web"), { recursive: true });
cpSync(path("../worker/migrations"), join(dist, "migrations"), { recursive: true });
