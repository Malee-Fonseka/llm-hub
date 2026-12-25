import { describe, expect, it } from "vitest";
import { sourceProblem } from "../src/ops/sources.js";

describe("sourceProblem", () => {
  it.each([
    "qwen3:1.7b",
    "qwen3",
    "someone/model:latest",
    "registry.ollama.ai/library/qwen3:1.7b",
    "ollama.com/library/qwen3:1.7b",
    "hf.co/someone/Model-GGUF:Q4_K_M",
    "HuggingFace.co/someone/Model-GGUF:latest",
  ])("lets %s through", (name) => {
    expect(sourceProblem(name, [])).toBeUndefined();
  });

  it.each([
    "192.168.1.1/a/b:latest",
    "router.home:9000/a/b:latest",
    "hf.co.evil.example/a/b:latest",
    "hf.co:8080/a/b:latest",
    "evil.example/hf.co/b:latest",
    "http://192.168.1.1/a/b:latest",
    "https://hf.co/a/b:latest",
    "http://hf.co/a:latest",
    "router.home:9000/x:latest",
    "router:9000/a:latest",
    "//a/b:latest",
    "/a/b:latest",
    "a//b:latest",
    "../a:latest",
    "a/../b:latest",
    "a:b:c",
    "a/b/",
    ":latest",
  ])("refuses %s", (name) => {
    expect(sourceProblem(name, [])).toBeTypeOf("string");
  });

  it("adds the places from the settings of the PC, with their port", () => {
    const own = ["models.home:5000"];
    expect(sourceProblem("Models.home:5000/a/b:1", own)).toBeUndefined();
    expect(sourceProblem("models.home/a/b:1", own)).toContain(
      "does not download from models.home.",
    );
    expect(sourceProblem("hf.co/a/b:1", own)).toBeUndefined();
  });
});
