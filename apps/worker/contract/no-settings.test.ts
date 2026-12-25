import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// This repository is for everybody: what belongs to one installation or one person stays out (ADR-018).

const ROOT = fileURLToPath(new URL("../../../", import.meta.url).href);

// Generated files, with ids and addresses of their own.
const GENERATED =
  /^pnpm-lock\.yaml$|^apps\/worker\/(worker-configuration\.d\.ts|migrations\/meta\/.*)$/;
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?)$/;

const KINDS: readonly (readonly [string, RegExp])[] = [
  // Cloudflare's database ids are random UUIDs (version 4). llm-hub's own ids are version 7.
  ["database id", /\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i],
  ["account id", /\b[0-9a-f]{32}\b/i],
  ["address of a site", /[a-z0-9-]+(?<!\bexample)\.workers\.dev\b/i],
  [
    "e-mail address",
    /[\w.+-]+@(?!(?:[\w-]+\.)*(?:example(?:\.\w+)?|test|invalid)\b)(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i,
  ],
  ["folder of a person", /\b[a-z]:[\\/]+(?:users|repos)\b|(?<![\w.])\/(?:Users|home)\/[a-z]/i],
  // The product is described, not who runs it where (ADR-023).
  [
    "somebody's installation",
    /\bmaintainer's (?:own )?(?:pc|laptop|computer|installation|site|account)\b/i,
  ],
];

const found = (text: string) => KINDS.filter(([, kind]) => kind.test(text)).map(([name]) => name);

describe("nothing of one installation in the repository", () => {
  it("recognises them", () => {
    // Put together here, so that this file does not contain one itself.
    expect(found(["3f2b8c1d", "9a7e", "4c5d", "8e6f", "0123456789ab"].join("-"))).toEqual([
      "database id",
    ]);
    expect(found("0123456789abcdef".repeat(2))).toEqual(["account id"]);
    expect(found(["https://llm-hub.somebody", "workers.dev/"].join("."))).toEqual([
      "address of a site",
    ]);
    expect(found(["somebody", "mail.com"].join("@"))).toEqual(["e-mail address"]);
    expect(found(["D:", "repos", "x"].join("\\"))).toEqual(["folder of a person"]);
    expect(found(["", "home", "somebody"].join("/"))).toEqual(["folder of a person"]);
    expect(found(["the maintainer's", "PC"].join(" "))).toEqual(["somebody's installation"]);
    for (const fine of [
      "0193b7f2-6c1e-7a3b-8c4d-000000000000",
      "0123456789abcdef".repeat(4),
      "https://llm-hub.<account>.workers.dev",
      "wss://llm-hub.example.workers.dev/node",
      "somebody@example.com",
      "@cloudflare/vitest-plugin@1.11.3",
    ]) {
      expect(found(fine), fine).toEqual([]);
    }
  });

  it("finds none in any file", () => {
    // New files, too; not the ones that git ignores.
    const files = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: ROOT, encoding: "utf8" },
    )
      .split("\0")
      .filter((file) => file !== "" && !GENERATED.test(file) && !BINARY.test(file))
      .filter((file) => existsSync(join(ROOT, file))); // deleted, but not committed yet
    expect(files.length).toBeGreaterThan(100);
    // Says where, not what: the output of CI is public.
    const places = files.flatMap((file) =>
      readFileSync(join(ROOT, file), "utf8")
        .split("\n")
        .flatMap((line, i) => found(line).map((kind) => `${file}:${String(i + 1)}: ${kind}`)),
    );
    expect(places).toEqual([]);
  });

  it("the database is found by its name", () => {
    const config = readFileSync(join(ROOT, "apps/worker/wrangler.jsonc"), "utf8");
    expect(config).toMatch(/^ +"database_name": "[\w-]+",$/m);
    expect(config).not.toMatch(/^\s*"(database_id|preview_database_id|account_id)"/m);
  });
});
