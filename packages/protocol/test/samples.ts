import type { ConnectorFrameInput, HubFrameInput } from "../src/index.js";

export const REQUEST_ID = "0193b7f2-6c1e-7a3b-8c4d-1e2f3a4b5c6d";
export const OP_ID = "0193b7f2-6c1e-7a3b-9c4d-1e2f3a4b5c6e";
export const OTHER_ID = "0193b7f2-6c1e-7a3b-ac4d-1e2f3a4b5c6f";
export const TS = 1_765_584_000_000;

/** A prompt-like string that must never appear in parse issues. */
export const SECRET_PROMPT = "my private prompt about the quarterly numbers";

export const options = {
  temperature: 0.7,
  topP: 0.9,
  maxTokens: 512,
  stop: ["\n\n"],
  seed: 42,
  presencePenalty: 0,
  frequencyPenalty: 0.5,
  numCtx: 4096,
  think: false,
};

export const messages = [
  { role: "system" as const, content: "Be brief." },
  { role: "user" as const, content: "Hello" },
];

/** One valid frame per connector → hub type. */
export const connectorSamples: ConnectorFrameInput[] = [
  {
    type: "hello",
    payload: {
      nodeId: "pc-1",
      connectorVersion: "0.1.0",
      engine: { name: "ollama", version: "0.40.22" },
      gpu: { name: "NVIDIA GeForce GTX 1650", vramTotalMb: 4096 },
      maxConcurrency: 2,
    },
  },
  {
    type: "node.inventory",
    payload: {
      models: [
        {
          name: "qwen3:1.7b",
          sizeBytes: 1_400_000_000,
          family: "qwen3",
          parameterSize: "2.0B",
          quantization: "Q4_K_M",
          contextLength: 40960,
          capabilities: ["completion", "thinking"],
          modifiedAt: TS,
        },
      ],
    },
  },
  {
    type: "node.metrics",
    payload: {
      gpu: { utilPct: 35, vramUsedMb: 1745, vramTotalMb: 4096, tempC: 61 },
      loaded: [{ name: "qwen3:1.7b", vramMb: 1745, expiresAt: TS + 300_000 }],
    },
  },
  { type: "inference.delta", id: REQUEST_ID, payload: { content: "Hel" } },
  {
    type: "inference.done",
    id: REQUEST_ID,
    payload: {
      finishReason: "stop",
      usage: { promptTokens: 12, completionTokens: 3 },
      timings: { loadMs: 10, promptEvalMs: 20, evalMs: 80, totalMs: 120 },
    },
  },
  {
    type: "inference.error",
    id: REQUEST_ID,
    payload: { code: "ENGINE_OOM", message: "CUDA out of memory", retryable: true },
  },
  {
    type: "op.progress",
    id: OP_ID,
    payload: { status: "pulling manifest", completed: 10, total: 100 },
  },
  { type: "op.result", id: OP_ID, payload: { ok: true } },
];

/** One valid frame per hub → connector type. */
export const hubSamples: HubFrameInput[] = [
  {
    type: "hello.ack",
    payload: { hubTime: TS, config: { metricsIntervalMs: 30_000, maxConcurrency: 1 } },
  },
  {
    type: "inference.request",
    id: REQUEST_ID,
    payload: { model: "qwen3:1.7b", messages, options, keepAlive: "5m" },
  },
  { type: "inference.cancel", id: REQUEST_ID, payload: { reason: "client_disconnected" } },
  { type: "model.pull", id: OP_ID, payload: { name: "qwen3:1.7b" } },
  { type: "model.delete", id: OP_ID, payload: { name: "qwen3:1.7b" } },
  { type: "model.unload", id: OP_ID, payload: { name: "qwen3:1.7b" } },
  { type: "model.unload_all", id: OP_ID, payload: {} },
  {
    type: "model.load",
    id: OP_ID,
    payload: { name: "qwen3:1.7b", keepAlive: "-1", numCtx: 8192 },
  },
  { type: "op.cancel", id: OP_ID, payload: {} },
  { type: "node.refresh", payload: {} },
];

/** Builds a raw frame text the way a (possibly buggy) peer would. */
export function raw(frame: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, ts: TS, ...frame });
}
