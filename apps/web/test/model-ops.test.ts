// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  modelNameError,
  openOpOf,
  opProgress,
  opReason,
  opTitle,
  sortOps,
  typedModelName,
} from "../src/lib/model-ops";
import type { ModelOp } from "../src/lib/ops-api";

const op = (change: Partial<ModelOp> = {}): ModelOp => ({
  opId: "1",
  kind: "pull",
  target: "new:1b",
  status: "running",
  startedAt: 1,
  ...change,
});
const failed = (kind: ModelOp["kind"], code: string) =>
  op({ kind, status: "failed", error: { code, message: "engine text" } });

describe("operations", () => {
  it("are sorted: the one the PC works on first, and the newest ended one", () => {
    const newestFirst = [
      op({ opId: "5" }),
      op({ opId: "4", status: "failed" }),
      op({ opId: "3", kind: "load" }),
      op({ opId: "2", status: "succeeded" }),
    ];
    const { open, ended } = sortOps(newestFirst);
    expect(open.map((o) => o.opId)).toEqual(["3", "5"]);
    expect(ended.map((o) => o.opId)).toEqual(["4", "2"]);
    expect(openOpOf(newestFirst, "new:1b")?.opId).toBe("3");
    expect(openOpOf(newestFirst, "other:1b")).toBeUndefined();
  });

  it("have a title for every end", () => {
    expect(opTitle(op())).toBe("Downloading new:1b");
    expect(opTitle(op({ kind: "delete", status: "succeeded" }))).toBe("Deleted new:1b");
    expect(opTitle(failed("load", "op_failed"))).toBe("Could not load new:1b");
    expect(opTitle(failed("pull", "cancelled"))).toBe("Cancelled: download new:1b");
  });

  it.each([
    ["pull", "cancelled", /continue where it stopped/],
    ["pull", "node_disconnected", /connection .* lost.*continue where it stopped/],
    ["load", "node_disconnected", /^The connection to your PC was lost\.$/],
    ["pull", "model_not_found", /no model with this name/],
    ["load", "engine_oom", /not enough GPU memory/],
    ["pull", "op_failed", /^engine text$/],
  ] as const)("explain why a %s ended with %s", (kind, code, text) => {
    expect(opReason(failed(kind, code))).toMatch(text);
  });

  it("need no reason when they worked, or when a load was cancelled", () => {
    expect(opReason(op({ status: "succeeded" }))).toBeUndefined();
    expect(opReason(failed("load", "cancelled"))).toBeUndefined();
  });
});

describe("progress", () => {
  it.each([
    [undefined, undefined, "Starting…"],
    [{}, undefined, "Starting…"],
    [{ completed: 0, total: 0 }, undefined, "Starting…"],
    [{ completed: 299_000_000, total: 1_400_000_000 }, 21, "0.3 GB of 1.4 GB (21%)"],
    [{ completed: 1_399_999_999, total: 1_400_000_000 }, 99, "1.4 GB of 1.4 GB (99%)"],
    [{ completed: 5, total: 5 }, 100, "Checking the files…"],
  ])("%o", (progress, percent, text) => {
    const shown = opProgress(op(progress === undefined ? {} : { progress }));
    expect(shown.text).toBe(text);
    expect(shown.share === undefined ? undefined : Math.floor(shown.share * 100)).toBe(percent);
  });
});

describe("a typed model name", () => {
  it.each([
    [" qwen3:1.7b ", "qwen3:1.7b"],
    ["ollama run qwen3:1.7b", "qwen3:1.7b"],
    ["ollama pull  hf.co/user/model:Q4", "hf.co/user/model:Q4"],
  ])("%s", (text, name) => {
    expect(typedModelName(text)).toBe(name);
    expect(modelNameError(name)).toBeUndefined();
  });

  it("is checked", () => {
    expect(modelNameError("")).toMatch(/Enter a name/);
    expect(modelNameError("two words")).toMatch(/Use letters/);
  });
});
