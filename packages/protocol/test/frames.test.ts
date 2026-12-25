import { describe, expect, it } from "vitest";
import {
  connectorFrames,
  encodeConnectorFrame,
  encodeHubFrame,
  FRAME_MAX_BYTES,
  FrameEncodeError,
  hubFrames,
  parseConnectorFrame,
  parseHubFrame,
  type ParseResult,
} from "../src/index.js";
import {
  connectorSamples,
  hubSamples,
  messages,
  OP_ID,
  options,
  raw,
  REQUEST_ID,
  SECRET_PROMPT,
  TS,
} from "./samples.js";

function issuesOf<F>(result: ParseResult<F>) {
  if (result.kind !== "invalid") throw new Error(`expected invalid, got ${result.kind}`);
  return result.issues;
}

function pathsOf<F>(result: ParseResult<F>): string[] {
  return issuesOf(result).map((i) => i.path);
}

describe("samples cover every type", () => {
  it("has one connector sample per registered type", () => {
    expect(connectorSamples.map((s) => s.type).sort()).toEqual(Object.keys(connectorFrames).sort());
  });
  it("has one hub sample per registered type", () => {
    expect(hubSamples.map((s) => s.type).sort()).toEqual(Object.keys(hubFrames).sort());
  });
});

describe("what the cloud can ask of the PC", () => {
  // Whoever takes over the cloud side can send all of this to somebody's PC. Before you change the
  // list, read SECURITY §1.3 "The cloud side" again, and change it if it is no longer true.
  it("is the list that the threat model was written for", () => {
    const commands = Object.entries(hubFrames).map(([type, { payload }]) => [
      type,
      Object.keys(payload.shape).sort(),
    ]);
    expect(Object.fromEntries(commands)).toEqual({
      "hello.ack": ["config", "hubTime"],
      "inference.request": ["keepAlive", "messages", "model", "options"],
      "inference.cancel": ["reason"],
      "model.pull": ["name"],
      "model.delete": ["name"],
      "model.load": ["keepAlive", "name", "numCtx"],
      "model.unload": ["name"],
      "model.unload_all": [],
      "op.cancel": [],
      "node.refresh": [],
    });
  });
});

describe("encode → parse round trip", () => {
  it.each(connectorSamples)("connector frame $type", (sample) => {
    const text = encodeConnectorFrame(sample, TS);
    expect(JSON.parse(text)).toMatchObject({ v: 1, type: sample.type, ts: TS });
    expect(parseConnectorFrame(text)).toEqual({ kind: "frame", frame: { ...sample, ts: TS } });
  });

  it.each(hubSamples)("hub frame $type", (sample) => {
    const text = encodeHubFrame(sample, TS);
    expect(parseHubFrame(text)).toEqual({ kind: "frame", frame: { ...sample, ts: TS } });
  });

  it("narrows the payload type by frame type", () => {
    const sample = hubSamples.find((s) => s.type === "inference.request");
    if (sample === undefined) throw new Error("missing sample");
    const result = parseHubFrame(encodeHubFrame(sample, TS));
    if (result.kind !== "frame" || result.frame.type !== "inference.request") {
      throw new Error("expected an inference.request frame");
    }
    expect(result.frame.id).toBe(REQUEST_ID);
    expect(result.frame.payload.options.numCtx).toBe(4096);
  });
});

describe("envelope", () => {
  it("recognizes literal ping and pong before JSON parsing", () => {
    expect(parseConnectorFrame("ping")).toEqual({ kind: "ping" });
    expect(parseHubFrame("pong")).toEqual({ kind: "pong" });
  });

  it("rejects text that is not JSON", () => {
    expect(issuesOf(parseConnectorFrame("hello"))).toEqual([
      { path: "", message: "not valid JSON" },
    ]);
  });

  it("rejects a wrong protocol version", () => {
    expect(pathsOf(parseConnectorFrame(raw({ v: 2, type: "hello", payload: {} })))).toEqual(["v"]);
  });

  it("rejects a missing or bad ts", () => {
    const text = JSON.stringify({ v: 1, type: "node.refresh", payload: {} });
    expect(pathsOf(parseHubFrame(text))).toEqual(["ts"]);
    expect(pathsOf(parseHubFrame(raw({ ts: -1, type: "node.refresh", payload: {} })))).toEqual([
      "ts",
    ]);
  });

  it("rejects JSON that is not an object", () => {
    expect(parseHubFrame("[1,2]").kind).toBe("invalid");
    expect(parseHubFrame("null").kind).toBe("invalid");
  });
});

describe("unknown types", () => {
  it("returns unknown for a type nobody defined", () => {
    expect(parseConnectorFrame(raw({ type: "node.future", payload: { x: 1 } }))).toEqual({
      kind: "unknown",
      type: "node.future",
    });
  });

  it("returns unknown for the other direction's types", () => {
    expect(parseConnectorFrame(raw({ type: "hello.ack", payload: {} })).kind).toBe("unknown");
    expect(parseHubFrame(raw({ type: "hello", payload: {} })).kind).toBe("unknown");
  });

  it("does not look types up on Object.prototype", () => {
    for (const type of ["toString", "__proto__", "constructor", "hasOwnProperty"]) {
      expect(parseHubFrame(raw({ type, payload: {} })).kind).toBe("unknown");
    }
  });
});

describe("correlation id rules", () => {
  it("requires an id on inference and op frames", () => {
    const text = raw({ type: "inference.delta", payload: { content: "x" } });
    expect(issuesOf(parseConnectorFrame(text))).toEqual([
      { path: "id", message: "this type requires an id" },
    ]);
  });

  it("requires the id to be a UUID", () => {
    const text = raw({ type: "op.result", id: "op-1", payload: { ok: true } });
    expect(pathsOf(parseConnectorFrame(text))).toEqual(["id"]);
  });

  it("rejects an id on types that take none", () => {
    const text = raw({ type: "node.refresh", id: OP_ID, payload: {} });
    expect(issuesOf(parseHubFrame(text))).toEqual([
      { path: "id", message: "this type takes no id" },
    ]);
  });
});

describe("payload validation", () => {
  const request = (patch: Record<string, unknown>) =>
    raw({
      type: "inference.request",
      id: REQUEST_ID,
      payload: { model: "qwen3:1.7b", messages, options, keepAlive: "5m", ...patch },
    });

  it.each([
    ["a bad model name", { model: "qwen3; rm -rf /" }, "payload.model"],
    ["a model name over 128 chars", { model: "a".repeat(129) }, "payload.model"],
    ["no messages", { messages: [] }, "payload.messages"],
    ["over 200 messages", { messages: Array(201).fill(messages[1]) }, "payload.messages"],
    ["a bad role", { messages: [{ role: "tool", content: "x" }] }, "payload.messages.0.role"],
    [
      "temperature above 2",
      { options: { ...options, temperature: 2.5 } },
      "payload.options.temperature",
    ],
    ["topP above 1", { options: { ...options, topP: 1.1 } }, "payload.options.topP"],
    [
      "a penalty below -2",
      { options: { ...options, presencePenalty: -3 } },
      "payload.options.presencePenalty",
    ],
    [
      "five stop strings",
      { options: { ...options, stop: ["a", "b", "c", "d", "e"] } },
      "payload.options.stop",
    ],
    ["maxTokens of 0", { options: { ...options, maxTokens: 0 } }, "payload.options.maxTokens"],
    [
      "maxTokens without end",
      { options: { ...options, maxTokens: 131_073 } },
      "payload.options.maxTokens",
    ],
    [
      "a numCtx without end",
      { options: { ...options, numCtx: 131_073 } },
      "payload.options.numCtx",
    ],
    ["a fractional numCtx", { options: { ...options, numCtx: 10.5 } }, "payload.options.numCtx"],
    ["a bad keepAlive", { keepAlive: "5 minutes" }, "payload.keepAlive"],
  ])("rejects %s", (_name, patch, path) => {
    expect(pathsOf(parseHubFrame(request(patch)))).toContain(path);
  });

  it("accepts every keepAlive form", () => {
    for (const keepAlive of ["-1", "0", "30s", "5m", "1h"]) {
      expect(parseHubFrame(request({ keepAlive })).kind).toBe("frame");
    }
  });

  it("rejects an empty delta", () => {
    for (const payload of [{}, { content: "" }, { content: "", reasoning: "" }]) {
      const text = raw({ type: "inference.delta", id: REQUEST_ID, payload });
      expect(parseConnectorFrame(text).kind).toBe("invalid");
    }
    const reasoningOnly = raw({
      type: "inference.delta",
      id: REQUEST_ID,
      payload: { reasoning: "hm" },
    });
    expect(parseConnectorFrame(reasoningOnly).kind).toBe("frame");
  });

  it("rejects an unknown internal code and a missing finishReason", () => {
    const error = raw({
      type: "inference.error",
      id: REQUEST_ID,
      payload: { code: "OOPS", message: "x", retryable: false },
    });
    expect(pathsOf(parseConnectorFrame(error))).toEqual(["payload.code"]);
    const done = raw({
      type: "inference.done",
      id: REQUEST_ID,
      payload: { usage: { promptTokens: 1, completionTokens: 1 }, timings: { totalMs: 1 } },
    });
    expect(pathsOf(parseConnectorFrame(done))).toEqual(["payload.finishReason"]);
  });

  it("accepts metrics with any GPU field missing, and with no GPU", () => {
    for (const gpu of [{}, { vramUsedMb: 100 }, undefined]) {
      const text = raw({ type: "node.metrics", payload: { gpu, loaded: [] } });
      expect(parseConnectorFrame(text).kind).toBe("frame");
    }
  });

  it("checks a failed op.result for a code", () => {
    const ok = raw({
      type: "op.result",
      id: OP_ID,
      payload: { ok: false, code: "OP_FAILED", message: "pull failed" },
    });
    expect(parseConnectorFrame(ok).kind).toBe("frame");
    const bad = raw({ type: "op.result", id: OP_ID, payload: { ok: false, message: "x" } });
    expect(pathsOf(parseConnectorFrame(bad))).toEqual(["payload.code"]);
  });

  it("drops unknown payload fields (forward compatibility)", () => {
    const text = raw({
      type: "inference.cancel",
      id: REQUEST_ID,
      payload: { reason: "timeout", extra: 1 },
    });
    const result = parseHubFrame(text);
    expect(result).toEqual({
      kind: "frame",
      frame: { type: "inference.cancel", id: REQUEST_ID, ts: TS, payload: { reason: "timeout" } },
    });
  });

  it("never puts the received text in issues", () => {
    const text = raw({
      type: "inference.request",
      id: REQUEST_ID,
      payload: {
        model: SECRET_PROMPT,
        messages: [{ role: SECRET_PROMPT, content: SECRET_PROMPT }],
        options,
        keepAlive: SECRET_PROMPT,
      },
    });
    const issues = issuesOf(parseHubFrame(text));
    expect(issues.length).toBeGreaterThan(0);
    expect(JSON.stringify(issues)).not.toContain(SECRET_PROMPT);
  });
});

describe("frame size limit", () => {
  // A frame whose JSON text is exactly `bytes` long, padded with `fill` in the delta content.
  function deltaOfSize(bytes: number, fill: string): string {
    const base = raw({ type: "inference.delta", id: REQUEST_ID, payload: { content: "" } });
    const room = bytes - new TextEncoder().encode(base).byteLength;
    const unit = new TextEncoder().encode(fill).byteLength;
    const content = fill.repeat(Math.floor(room / unit)) + "a".repeat(room % unit);
    return raw({ type: "inference.delta", id: REQUEST_ID, payload: { content } });
  }

  it.each([
    ["ASCII", "a"],
    ["3-byte UTF-8", "€"],
    ["4-byte UTF-8", "😀"],
  ])("accepts exactly 1 MiB and rejects one byte more (%s)", (_name, fill) => {
    const exact = deltaOfSize(FRAME_MAX_BYTES, fill);
    expect(new TextEncoder().encode(exact).byteLength).toBe(FRAME_MAX_BYTES);
    expect(parseConnectorFrame(exact).kind).toBe("frame");
    const over = deltaOfSize(FRAME_MAX_BYTES + 1, fill);
    expect(parseConnectorFrame(over)).toEqual({ kind: "too_large" });
  });

  it("refuses to encode a frame over 1 MiB", () => {
    const content = "a".repeat(FRAME_MAX_BYTES);
    expect(() =>
      encodeConnectorFrame({ type: "inference.delta", id: REQUEST_ID, payload: { content } }, TS),
    ).toThrow(expect.objectContaining({ name: "FrameEncodeError", reason: "too_large" }));
  });
});

describe("encoder rejects sender bugs", () => {
  it("throws on an invalid payload with the issue paths", () => {
    try {
      encodeHubFrame({ type: "model.pull", id: OP_ID, payload: { name: "bad name!" } }, TS);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FrameEncodeError);
      expect((error as FrameEncodeError).issues.map((i) => i.path)).toEqual(["payload.name"]);
    }
  });

  it("throws on a bad id", () => {
    expect(() =>
      encodeHubFrame(
        { type: "inference.cancel", id: "not-a-uuid", payload: { reason: "paused" } },
        TS,
      ),
    ).toThrow(FrameEncodeError);
  });

  it("strips unknown keys from the payload it sends", () => {
    const payload = { reason: "paused" as const, secret: "x" };
    const text = encodeHubFrame({ type: "inference.cancel", id: REQUEST_ID, payload }, TS);
    expect(JSON.parse(text)).toEqual({
      v: 1,
      type: "inference.cancel",
      id: REQUEST_ID,
      ts: TS,
      payload: { reason: "paused" },
    });
  });
});
