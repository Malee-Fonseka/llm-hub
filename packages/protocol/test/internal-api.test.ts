import { describe, expect, it } from "vitest";
import {
  CLOSE_CODES,
  closeAction,
  enqueueBody,
  hubEvent,
  hubRejection,
  hubState,
  INTERNAL_CODES,
  opRecord,
  opsBody,
  type EnqueueBody,
  type HubEvent,
} from "../src/index.js";
import { messages, OP_ID, OTHER_ID, options, REQUEST_ID, TS } from "./samples.js";

function paths(result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) {
  return (result.error?.issues ?? []).map((i) => i.path.map(String).join("."));
}

describe("HubEvent", () => {
  const stream: HubEvent[] = [
    { type: "start", requestId: REQUEST_ID, queueMs: 0 },
    { type: "delta", reasoning: "thinking…" },
    { type: "delta", content: "Hel" },
    { type: "delta", content: "lo" },
    {
      type: "done",
      finishReason: "stop",
      usage: { promptTokens: 12, completionTokens: 3 },
      timings: { queueMs: 0, ttftMs: 420, totalMs: 1900, loadMs: 10, evalMs: 80 },
    },
  ];

  it("parses a full stream", () => {
    for (const event of stream) expect(hubEvent.parse(event)).toEqual(event);
  });

  it("parses an error ending", () => {
    const event = { type: "error", code: "NODE_DISCONNECTED", message: "gone", retryable: true };
    expect(hubEvent.parse(event)).toEqual(event);
  });

  it("rejects an empty delta, an unknown type and a bad code", () => {
    expect(hubEvent.safeParse({ type: "delta" }).success).toBe(false);
    expect(hubEvent.safeParse({ type: "progress" }).success).toBe(false);
    expect(
      paths(hubEvent.safeParse({ type: "error", code: "X", message: "", retryable: false })),
    ).toEqual(["code"]);
  });
});

describe("/enqueue body", () => {
  const body: EnqueueBody = {
    requestId: REQUEST_ID,
    priority: "api",
    apiKeyId: OTHER_ID,
    rpmLimit: 60,
    model: "qwen3:1.7b",
    messages,
    options,
    keepAlive: "5m",
    output: { format: "openai-sse", publicModel: "chat-default", includeUsage: true },
    record: { at: TS, source: "api", appId: OP_ID, requestedModel: "chat-default" },
  };

  it("accepts every output format", () => {
    const outputs = [
      { format: "events" },
      { format: "openai-sse", publicModel: "chat-default", includeUsage: false },
      { format: "openai-json", publicModel: "qwen3:1.7b" },
      { format: "chat", messageId: OTHER_ID, truncated: true },
    ];
    for (const output of outputs) {
      expect(enqueueBody.safeParse({ ...body, output }).success).toBe(true);
    }
  });

  it("accepts shorter timeouts, each optional", () => {
    const timeouts = { queueMs: 50, firstTokenMs: 100, idleMs: 20, maxMs: 1_000 };
    expect(enqueueBody.parse({ ...body, timeouts }).timeouts).toStrictEqual(timeouts);
    expect(enqueueBody.safeParse({ ...body, timeouts: { idleMs: 5 } }).success).toBe(true);
  });

  it("accepts a chat record and a body with no record", () => {
    const chat = {
      ...body,
      priority: "interactive",
      output: { format: "chat", messageId: OTHER_ID, truncated: false },
      record: {
        at: TS,
        source: "chat",
        requestedModel: "qwen3:1.7b",
        chat: { conversationId: OP_ID, messageId: OTHER_ID, replyTo: OP_ID },
      },
    };
    expect(enqueueBody.safeParse(chat).success).toBe(true);
    const bare: Record<string, unknown> = { ...body, output: { format: "events" } };
    for (const key of ["record", "apiKeyId", "rpmLimit"]) Reflect.deleteProperty(bare, key);
    expect(enqueueBody.safeParse(bare).success).toBe(true);
  });

  it.each([
    ["an unknown output format", { output: { format: "xml" } }, "output.format"],
    [
      "openai-sse without includeUsage",
      { output: { format: "openai-sse", publicModel: "m" } },
      "output.includeUsage",
    ],
    ["a non-UUID requestId", { requestId: "req-1" }, "requestId"],
    ["a bad priority", { priority: "urgent" }, "priority"],
    ["an rpmLimit of 0", { rpmLimit: 0 }, "rpmLimit"],
    ["an unknown source", { record: { ...body.record, source: "cron" } }, "record.source"],
    [
      "the removed playground",
      { record: { ...body.record, source: "playground" } },
      "record.source",
    ],
    ["a zero timeout", { timeouts: { idleMs: 0 } }, "timeouts.idleMs"],
    ["a fractional timeout", { timeouts: { queueMs: 1.5 } }, "timeouts.queueMs"],
  ])("rejects %s", (_name, patch, path) => {
    expect(paths(enqueueBody.safeParse({ ...body, ...patch }))).toContain(path);
  });
});

describe("hub rejection body", () => {
  it("requires logged and accepts retryAfterSec", () => {
    expect(
      hubRejection.safeParse({
        code: "QUEUE_FULL",
        message: "busy",
        retryAfterSec: 10,
        logged: false,
      }).success,
    ).toBe(true);
    expect(paths(hubRejection.safeParse({ code: "QUEUE_TIMEOUT", message: "late" }))).toEqual([
      "logged",
    ]);
  });
});

describe("/state", () => {
  it("accepts the shape before hello (nulls)", () => {
    const state = {
      online: false,
      paused: false,
      nodeInfo: null,
      metrics: null,
      inventory: null,
      queue: { inFlight: 0, waiting: 0 },
      unloadPending: false,
    };
    expect(hubState.parse(state)).toEqual(state);
  });

  it("accepts the shape after hello", () => {
    const state = {
      online: true,
      paused: false,
      nodeInfo: {
        nodeId: "pc-1",
        connectorVersion: "0.1.0",
        protocolVersion: 1,
        engine: { name: "ollama", version: "0.40.22" },
        connectedAt: TS,
      },
      metrics: { loaded: [], receivedAt: TS },
      inventory: { models: [] },
      queue: { inFlight: 1, waiting: 2 },
      unloadPending: true,
    };
    expect(hubState.parse(state)).toEqual(state);
    expect(paths(hubState.safeParse({ ...state, metrics: { loaded: [] } }))).toEqual([
      "metrics.receivedAt",
    ]);
  });
});

describe("/ops", () => {
  it("accepts the four owner ops and rejects unload_all and bad names", () => {
    for (const kind of ["pull", "delete", "unload"]) {
      expect(opsBody.safeParse({ kind, name: "qwen3:1.7b" }).success).toBe(true);
    }
    const load = { kind: "load", name: "qwen3:1.7b", keepAlive: "5m", numCtx: 8192 };
    expect(opsBody.safeParse(load).success).toBe(true);
    expect(paths(opsBody.safeParse({ kind: "load", name: "qwen3:1.7b" }))).toEqual([
      "keepAlive",
      "numCtx",
    ]);
    expect(opsBody.safeParse({ kind: "unload_all", name: "qwen3:1.7b" }).success).toBe(false);
    expect(paths(opsBody.safeParse({ kind: "pull", name: "x y" }))).toEqual(["name"]);
  });

  it("checks the op record rules", () => {
    const running = {
      opId: OP_ID,
      kind: "pull",
      target: "qwen3:1.7b",
      status: "running",
      progress: { status: "downloading", completed: 5, total: 10 },
      startedAt: TS,
    };
    expect(opRecord.safeParse(running).success).toBe(true);
    const failed = {
      ...running,
      status: "failed",
      finishedAt: TS + 1,
      error: { code: "OP_FAILED", message: "x" },
    };
    expect(opRecord.safeParse(failed).success).toBe(true);
    expect(paths(opRecord.safeParse({ ...running, status: "failed" }))).toEqual(["error"]);
    expect(
      paths(opRecord.safeParse({ ...running, status: "succeeded", error: failed.error })),
    ).toEqual(["error"]);
    expect(paths(opRecord.safeParse({ ...running, target: undefined }))).toEqual(["target"]);
  });
});

describe("codes", () => {
  it("lists the 15 internal codes from PROTO §5", () => {
    expect(INTERNAL_CODES).toHaveLength(15);
  });

  it("maps every close code in PROTO §5 to its connector action", () => {
    const table = Object.fromEntries(Object.values(CLOSE_CODES).map((c) => [c.code, c.action]));
    expect(table).toEqual({
      1000: "reconnect",
      4000: "stay_down",
      4400: "reconnect",
      4401: "exit",
      4408: "reconnect",
      4413: "reconnect",
      4426: "exit",
    });
    expect(closeAction(4401)).toBe("exit");
    expect(closeAction(1006)).toBe("reconnect");
  });
});
