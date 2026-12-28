import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Deploy and Update hold the keys of an installation. Their scripts run here as they stand in the files.

const WORKFLOWS = fileURLToPath(new URL("../../../.github/workflows/", import.meta.url).href);
const read = (name: string) => readFileSync(join(WORKFLOWS, name), "utf8").replaceAll("\r\n", "\n");

/** The lines below `start` that are indented deeper than it. */
function block(text: string, start: RegExp): string {
  const lines = text.split("\n");
  const first = lines.findIndex((line) => start.test(line));
  expect(first, String(start)).toBeGreaterThan(-1);
  const indent = (line: string) => line.length - line.trimStart().length;
  const depth = indent(lines[first] ?? "");
  const rest = lines.slice(first + 1);
  const end = rest.findIndex((line) => line.trim() !== "" && indent(line) <= depth);
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

const job = (file: string, name: string) => block(read(file), new RegExp(`^ {2}${name}:$`));

function script(file: string, step: string): string {
  const run = block(block(read(file), new RegExp(`^ {6}- name: ${step}$`)), /^ {8}run: \|$/);
  return run.replaceAll(/^ {10}/gm, "");
}

// On Windows, plain `bash` can be the one of WSL. Git brings its own.
function findBash(): string {
  if (process.platform !== "win32") return "bash";
  const core = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  return join(core, "../../../bin/bash.exe");
}
const BASH = findBash();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "llm-hub-workflows-"));
  writeFileSync(join(dir, "gitconfig"), "[init]\n  defaultBranch = main\n");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

/** Like GitHub: `bash -eo pipefail`, with files for the summary and the outputs. */
function run(text: string, cwd: string, env: Record<string, string>) {
  const file = join(dir, "step.sh");
  const summary = join(dir, "summary.md");
  const output = join(dir, "output");
  writeFileSync(file, text);
  writeFileSync(summary, "");
  writeFileSync(output, "");
  const { status, stdout, stderr } = spawnSync(BASH, ["-eo", "pipefail", file], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
      GIT_CONFIG_NOSYSTEM: "1",
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_OUTPUT: output,
      ...env,
    },
  });
  return {
    status,
    log: stdout + stderr,
    summary: readFileSync(summary, "utf8"),
    output: readFileSync(output, "utf8"),
  };
}

describe("who may start them", () => {
  const FINE = { IS_PRIVATE: "true", GITHUB_REF: "refs/heads/main" };
  const SETTINGS = { HAS_TOKEN: "true", ACCOUNT_ID: "account", APP_URL: "https://example.com" };
  const deploy = script("deploy.yml", "Check the branch and the settings");
  const update = script("update.yml", "Check the repository and the branch");

  it("a private copy with its settings, on main", () => {
    expect(run(deploy, dir, { ...FINE, ...SETTINGS })).toMatchObject({ status: 0, log: "" });
    expect(run(update, dir, FINE)).toMatchObject({ status: 0, log: "" });
  });

  it.each([
    [{ IS_PRIVATE: "false" }, "private cop"],
    [{ IS_PRIVATE: "" }, "private cop"],
    [{ GITHUB_REF: "refs/heads/dev" }, "Only main"],
    [{ GITHUB_REF: "refs/tags/main" }, "Only main"],
  ])("not with %o", (wrong, reason) => {
    for (const result of [
      run(deploy, dir, { ...FINE, ...SETTINGS, ...wrong }),
      run(update, dir, { ...FINE, ...wrong }),
    ]) {
      expect(result.status).toBe(1);
      expect(result.log).toContain(reason);
    }
  });

  it("no deployment without its settings: every missing one is named", () => {
    const { status, log } = run(deploy, dir, {
      ...FINE,
      HAS_TOKEN: "false",
      ACCOUNT_ID: "",
      APP_URL: "",
    });
    expect(status).toBe(1);
    for (const name of ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "APP_URL"]) {
      expect(log).toContain(name);
    }
  });
});

describe("taking over a new version", () => {
  const merge = script("update.yml", "Merge the new version");
  const git = (folder: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd: join(dir, folder),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    }).trim();

  function commit(folder: string, message: string, changes: Record<string, string>) {
    for (const [file, text] of Object.entries(changes)) {
      mkdirSync(dirname(join(dir, folder, file)), { recursive: true });
      writeFileSync(join(dir, folder, file), text);
    }
    git(folder, "add", "-A");
    git(folder, "commit", "-q", "-m", message);
    return git(folder, "rev-parse", "HEAD");
  }

  // `public` is the product, `origin` the private copy on GitHub, `work` the folder of the runner.
  beforeEach(() => {
    mkdirSync(join(dir, "public"));
    git("public", "init", "-q");
    commit("public", "first", { "a.txt": "one\n", ".github/workflows/ci.yml": "name: CI\n" });
    git(".", "clone", "-q", "--bare", "public", "origin");
    git(".", "clone", "-q", "origin", "work");
  });

  const update = () => run(merge, join(dir, "work"), { UPSTREAM: join(dir, "public") });
  const origin = (branch: string) =>
    git("origin", "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);

  it("nothing new: nothing happens", () => {
    const result = update();
    expect(result).toMatchObject({ status: 0, output: "" });
    expect(result.summary).toContain("Nothing new");
    expect(origin("update")).toBe("");
  });

  it("without own changes, the copy becomes exactly the new version", () => {
    const before = origin("main");
    const version = commit("public", "fix: a thing", { "a.txt": "two\n" });
    const result = update();
    expect(result).toMatchObject({ status: 0, output: `commit=${version}\n` });
    expect(result.summary).toContain("fix: a thing");
    expect(result.summary).not.toMatch(/backup|connector/);
    expect(origin("update")).toBe(version);
    // `main` moves only after the checks, in another job.
    expect(origin("main")).toBe(before);
  });

  it("keeps own changes, and says what else is to do", () => {
    const own = commit("work", "own", { "own.txt": "mine\n" });
    git("work", "push", "-q", "origin", "main");
    const version = commit("public", "feat: new column", {
      "apps/worker/migrations/0009_new.sql": "SELECT 1;\n",
      "packages/protocol/src/x.ts": "\n",
    });
    const result = update();
    expect(result.status, result.log).toBe(0);
    expect(git("origin", "log", "-1", "--format=%P", "update")).toBe(`${own} ${version}`);
    expect(git("origin", "show", "update:own.txt")).toBe("mine");
    expect(result.summary).toContain("pnpm db:backup --remote");
    expect(result.summary).toContain("build the connector again");
  });

  it("stops at a changed workflow, also a new or a deleted one", () => {
    commit("public", "ci: change", { ".github/workflows/ci.yml": "name: other\n" });
    for (const next of ["changed", "new", "deleted"]) {
      const result = update();
      expect(result.status, next).toBe(1);
      expect(result.summary).toContain("git diff main...upstream/main -- .github/workflows");
      expect(result.output).toBe("");
      expect(origin("update")).toBe("");
      if (next === "changed")
        commit("public", "ci: new", { ".github/workflows/x.yml": "name: x\n" });
      if (next === "new") {
        git("public", "rm", "-q", ".github/workflows/ci.yml", ".github/workflows/x.yml");
        git("public", "commit", "-q", "-m", "ci: delete");
      }
    }
  });

  it("stops at a conflict and names the file", () => {
    commit("work", "own", { "a.txt": "mine\n" });
    commit("public", "fix", { "a.txt": "two\n" });
    const result = update();
    expect(result).toMatchObject({ status: 1, output: "" });
    expect(result.summary).toContain("a.txt");
    expect(origin("update")).toBe("");
    expect(git("work", "status", "--porcelain")).toBe("");
  });

  it("stops at a repository that is not llm-hub", () => {
    rmSync(join(dir, "public"), { recursive: true, force: true, maxRetries: 5 });
    mkdirSync(join(dir, "public"));
    git("public", "init", "-q");
    commit("public", "something else", { "b.txt": "\n" });
    const result = update();
    expect(result).toMatchObject({ status: 1, output: "" });
    expect(result.summary).toContain("no common history");
  });
});

describe("checking the new version", () => {
  const check = script("update.yml", "Check the new version on its branch");
  const COMMIT = "a".repeat(40);

  /** `gh` answers the start with `id`, and each question about the run with the next of `states` ("" fails). */
  function wait(states: string[], id = "42") {
    writeFileSync(join(dir, "states"), states.map((state) => `${state}\n`).join(""));
    const gh = `gh() {
      echo "$*" >> calls
      case "$*" in *dispatches*) echo "${id}"; return;; esac
      local state; state=$(head -n 1 states); sed -i 1d states
      [ -n "$state" ] && echo "$state"
    }\n`;
    const env = {
      COMMIT,
      PAUSE: "0",
      GITHUB_REPOSITORY: "me/copy",
      GITHUB_SERVER_URL: "https://gh",
    };
    const result = run(gh + check, dir, env);
    return { ...result, calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n") };
  }

  it("starts CI on the branch and waits until it has passed", () => {
    const states = [`${COMMIT} queued null`, "", `${COMMIT} in_progress null`];
    const result = wait([...states, `${COMMIT} completed success`]);
    expect(result).toMatchObject({ status: 0, summary: "" });
    expect(result.log).toContain("https://gh/me/copy/actions/runs/42");
    expect(result.calls[0]).toContain("-X POST repos/me/copy/actions/workflows/ci.yml/dispatches");
    expect(result.calls[0]).toContain("-f ref=update ");
    expect(result.calls.slice(1)).toHaveLength(4);
    expect(result.calls[1]).toContain("repos/me/copy/actions/runs/42 ");
  });

  it.each(["failure", "cancelled", "timed_out", "skipped", "null"])("stops at %s", (conclusion) => {
    const result = wait([`${COMMIT} completed ${conclusion}`]);
    expect(result.status).toBe(1);
    expect(result.summary).toContain(`The checks did not pass (${conclusion}): https://gh/`);
  });

  it("stops when another commit was checked, even if it passed", () => {
    const result = wait([`${"b".repeat(40)} completed success`]);
    expect(result.status).toBe(1);
    expect(result.summary).toContain("has changed meanwhile");
  });

  it.each(["", "null"])("stops when GitHub names no run: '%s'", (id) => {
    const result = wait([], id);
    expect(result.status).toBe(1);
    expect(result.calls).toHaveLength(1);
  });
});

describe("what they may do", () => {
  it("Update never sees a secret, and who runs new code cannot write", () => {
    const update = read("update.yml");
    expect(update).not.toMatch(/secrets\.|secrets:|CLOUDFLARE/);
    expect(update).toMatch(/^permissions: \{\}$/m);
    // It only starts CI and waits. CI itself may only read.
    expect(job("update.yml", "quality")).toMatch(/permissions:\n +actions: write\n +steps:/);
    expect(job("update.yml", "quality")).not.toMatch(/uses:|\b(git|pnpm|npm|npx|node) /);
    expect(read("ci.yml")).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(read("ci.yml")).not.toMatch(/^ {4}permissions:/m);
    for (const name of ["merge", "finish"]) {
      const text = job("update.yml", name);
      expect(text).toMatch(/permissions:\n +contents: write\n/);
      expect(text).not.toMatch(/\b(pnpm|npm|npx|node) (install|run|test|exec)\b/);
    }
    expect(job("update.yml", "finish")).not.toContain("uses:");
  });

  it("only Deploy uses secrets, and its job uses no cache", () => {
    expect(read("ci.yml")).not.toContain("secrets.");
    expect(job("deploy.yml", "deploy")).toContain("secrets.CLOUDFLARE_API_TOKEN");
    expect(job("deploy.yml", "deploy")).not.toMatch(/^ +cache:/m);
  });

  it("CI checks only the commit that started it, so no other code reaches the cache of main", () => {
    const ci = read("ci.yml");
    expect(ci).not.toMatch(/\binputs\b|^ +(ref|repository):/m);
    for (const button of ["ci.yml", "update.yml"]) {
      expect(block(read(button), /^ {2}workflow_dispatch:$/).trim(), button).toBe("");
    }
    // Called from Update, CI would run in the name of `main`.
    expect(read("update.yml")).not.toMatch(/uses: \.\//);
    expect(job("deploy.yml", "quality")).not.toContain("with:");
  });

  it("the two jobs of CI test every package together", () => {
    const tests = (name: string) => /run: pnpm (.*)test$/m.exec(job("ci.yml", name))?.[1]?.trim();
    expect(tests("quality")).toBe('--filter "!@llm-hub/server"');
    expect(tests("container")).toBe("--filter @llm-hub/server");
  });

  it("all actions are pinned to a commit", () => {
    for (const file of ["ci.yml", "deploy.yml", "update.yml"]) {
      for (const [, used = ""] of read(file).matchAll(/uses: (\S+)/g)) {
        expect(used).toMatch(/^\.\/\.github\/workflows\/ci\.yml$|@[0-9a-f]{40}$/);
      }
    }
  });

  it("every file of the folder is known here", () => {
    const files = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "."],
      {
        cwd: WORKFLOWS,
        encoding: "utf8",
      },
    );
    const present = files.split("\n").filter((f) => f !== "" && existsSync(join(WORKFLOWS, f)));
    expect(present.sort()).toEqual(["ci.yml", "deploy.yml", "update.yml"]);
  });
});
