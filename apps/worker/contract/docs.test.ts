import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";

// A reader follows the documents word by word, so their links and commands have to exist.

const ROOT = fileURLToPath(new URL("../../../", import.meta.url).href);
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.md"],
  { cwd: ROOT, encoding: "utf8" },
)
  .split("\0")
  .filter((file) => file !== "" && existsSync(join(ROOT, file)));

const withoutCode = (text: string) => text.replaceAll(/```.*?```/gs, "");

/** The names that GitHub gives to the headings of a document. */
function anchors(text: string): Set<string> {
  const seen = new Map<string, number>();
  return new Set(
    [...withoutCode(text).matchAll(/^#+ +(.*)$/gm)].map(([, heading = ""]) => {
      const name = heading
        .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
        .toLowerCase()
        .replaceAll(/[^\p{L}\p{N}_\- ]/gu, "")
        .trim()
        .replaceAll(" ", "-");
      const before = seen.get(name) ?? 0;
      seen.set(name, before + 1);
      return before === 0 ? name : `${name}-${String(before)}`;
    }),
  );
}

it("every link between the documents leads somewhere", () => {
  let links = 0;
  const broken = files.flatMap((file) =>
    [...withoutCode(read(file)).matchAll(/\]\(([^)\s]+)\)/g)].flatMap(([, link = ""]) => {
      if (/^[a-z]+:/.test(link)) return [];
      links++;
      const [path = "", anchor] = link.split("#");
      const target = path === "" ? file : posix.normalize(posix.join(dirname(file), path));
      if (target.startsWith("..") || !existsSync(join(ROOT, target))) return [`${file}: ${link}`];
      if (anchor === undefined || !target.endsWith(".md")) return [];
      return anchors(read(target)).has(anchor) ? [] : [`${file}: ${link} (no such heading)`];
    }),
  );
  expect(broken).toEqual([]);
  expect(links).toBeGreaterThan(100);
});

const packageJson = z.object({ license: z.string(), scripts: z.record(z.string(), z.string()) });
const PACKAGES = [
  "",
  "apps/worker/",
  "apps/web/",
  "apps/connector/",
  "apps/server/",
  "packages/protocol/",
];

it("every pnpm command in the guides exists", () => {
  const scripts = (folder: string) =>
    Object.keys(packageJson.parse(JSON.parse(read(`${folder}package.json`))).scripts);
  const known = new Map(
    PACKAGES.map((folder) => [folder === "" ? "" : (folder.split("/")[1] ?? ""), scripts(folder)]),
  );
  const own = new Set(["install", "exec", "audit"]); // pnpm's own
  const guides = files.filter((file) =>
    // Plans, ideas and the archive may name commands that do not exist yet, or no longer.
    /^(README|CONTRIBUTING|CLAUDE)\.md$|^docs\/(?!ROADMAP|BACKLOG|DECISIONS)[A-Z_]+\.md$/.test(
      file,
    ),
  );
  expect(guides.length).toBeGreaterThan(8);

  let commands = 0;
  const missing = guides.flatMap((file) =>
    [
      ...read(file).matchAll(
        /(?:^ *|`|&& )pnpm (?:--filter @llm-hub\/([a-z]+) )?(run )?([a-z][\w:.-]*)/gm,
      ),
    ].flatMap(([text, name = "", run, command = ""]) => {
      commands++;
      const exists =
        known.get(name)?.includes(command) === true || (run === undefined && own.has(command));
      // CLAUDE.md names it to say that it is the wrong one.
      return exists && !(run === undefined && command === "deploy") ? [] : [`${file}: ${text}`];
    }),
  );
  expect(missing.filter((line) => line !== "CLAUDE.md: `pnpm deploy")).toEqual([]);
  expect(commands).toBeGreaterThan(40);
});

it("the licence is the same everywhere", () => {
  expect(read("LICENSE")).toMatch(/^MIT License\n\nCopyright \(c\) 2026 llm-hub contributors\n/);
  for (const folder of PACKAGES) {
    expect(packageJson.parse(JSON.parse(read(`${folder}package.json`))).license, folder).toBe(
      "MIT",
    );
  }
});
