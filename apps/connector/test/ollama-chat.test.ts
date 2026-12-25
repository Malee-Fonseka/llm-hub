import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EngineError, type EngineChatRequest, type EngineChunk } from "../src/engine/adapter.js";
import { readLines } from "../src/engine/ndjson.js";
import { OllamaAdapter, toOllamaBody } from "../src/engine/ollama/chat.js";
import { classifyEngineError } from "../src/engine/ollama/errors.js";
import { keepAliveValue } from "../src/engine/ollama/http.js";
import {
  captureLogger,
  contentLine,
  finalLine,
  NS,
  sleep,
  startFakeOllama,
  writeLines,
  type FakeOllama,
} from "./helpers.js";

const request: EngineChatRequest = {
  model: "qwen3:1.7b",
  messages: [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hello" },
  ],
  options: { maxTokens: 64, numCtx: 4096 },
  keepAlive: "5m",
};

async function collect(
  chunks: AsyncIterable<EngineChunk>,
): Promise<{ chunks: EngineChunk[]; error?: unknown }> {
  const out: EngineChunk[] = [];
  try {
    for await (const chunk of chunks) out.push(chunk);
    return { chunks: out };
  } catch (error) {
    return { chunks: out, error };
  }
}

async function* bytes(...parts: (string | Uint8Array)[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    yield typeof part === "string" ? new TextEncoder().encode(part) : part;
    await Promise.resolve();
  }
}

async function lines(...parts: (string | Uint8Array)[]): Promise<string[]> {
  const out: string[] = [];
  for await (const line of readLines(bytes(...parts))) out.push(line);
  return out;
}

describe("NDJSON line reader", () => {
  it("joins a line split across chunks and skips blank lines", async () => {
    expect(await lines('{"a":', "1}\n\n", '{"b":2}\n')).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("handles CRLF and a last line without a newline", async () => {
    expect(await lines('{"a":1}\r\n{"b"', ":2}")).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("decodes a multi-byte character split across chunks", async () => {
    const encoded = new TextEncoder().encode('{"c":"€😀"}\n');
    const cut = encoded.indexOf(0xe2) + 1; // inside the 3-byte €
    expect(await lines(encoded.slice(0, cut), encoded.slice(cut))).toEqual(['{"c":"€😀"}']);
  });

  it("rejects a line longer than the limit", async () => {
    const run = async () => {
      const out: string[] = [];
      for await (const line of readLines(bytes("x".repeat(20)), 10)) out.push(line);
      return out;
    };
    await expect(run()).rejects.toThrow("engine line too long");
  });
});

describe("request mapping", () => {
  it("maps every option and sends optional fields only when set", () => {
    expect(toOllamaBody(request)).toEqual({
      model: "qwen3:1.7b",
      messages: request.messages,
      stream: true,
      options: { num_predict: 64, num_ctx: 4096 },
      keep_alive: "5m",
    });
    const full = toOllamaBody({
      ...request,
      options: {
        maxTokens: 10,
        numCtx: 2048,
        temperature: 0.2,
        topP: 0.9,
        stop: ["END"],
        seed: 7,
        presencePenalty: 0.5,
        frequencyPenalty: -0.5,
        think: false,
      },
    });
    expect(full).toMatchObject({
      think: false,
      options: {
        num_predict: 10,
        num_ctx: 2048,
        temperature: 0.2,
        top_p: 0.9,
        stop: ["END"],
        seed: 7,
        presence_penalty: 0.5,
        frequency_penalty: -0.5,
      },
    });
  });

  it("sends -1 and 0 keep-alive values as numbers", () => {
    expect(keepAliveValue("-1")).toBe(-1);
    expect(keepAliveValue("0")).toBe(0);
    expect(keepAliveValue("30s")).toBe("30s");
  });

  it("classifies engine errors", () => {
    expect(classifyEngineError(404, "model 'x' not found").code).toBe("MODEL_NOT_FOUND");
    expect(classifyEngineError(500, "CUDA error: out of memory").code).toBe("ENGINE_OOM");
    expect(classifyEngineError(undefined, "cudaMalloc failed").code).toBe("ENGINE_OOM");
    expect(classifyEngineError(500, "something else").code).toBe("ENGINE_ERROR");
    expect(classifyEngineError(500, "x".repeat(1000)).message).toHaveLength(300);
  });
});

describe("OllamaAdapter", () => {
  let ollama: FakeOllama;
  let adapter: OllamaAdapter;

  beforeEach(async () => {
    ollama = await startFakeOllama();
    adapter = new OllamaAdapter(ollama.url, captureLogger().log);
  });

  afterEach(async () => {
    await ollama.close();
  });

  const chat = (signal = new AbortController().signal) => collect(adapter.chat(request, signal));

  it("streams content and reasoning deltas, then done with ms timings", async () => {
    ollama.chat = ({ response }) =>
      writeLines(response, [
        contentLine("", "Let me think"),
        contentLine(""),
        contentLine("Hel"),
        contentLine("lo", " more"),
        finalLine(),
      ]);
    const result = await chat();
    expect(result.error).toBeUndefined();
    expect(result.chunks).toEqual([
      { type: "delta", reasoning: "Let me think" },
      { type: "delta", content: "Hel" },
      { type: "delta", content: "lo", reasoning: " more" },
      {
        type: "done",
        finishReason: "stop",
        usage: { promptTokens: 12, completionTokens: 3 },
        timings: { totalMs: 1900, loadMs: 10, promptEvalMs: 20, evalMs: 80 },
      },
    ]);
    expect(ollama.chatBodies).toEqual([toOllamaBody(request)]);
  });

  it("parses lines split at arbitrary points across TCP chunks", async () => {
    ollama.chat = async ({ response }) => {
      response.writeHead(200);
      const text = `${JSON.stringify(contentLine("€uro"))}\n${JSON.stringify(finalLine())}\n`;
      const encoded = new TextEncoder().encode(text);
      for (let i = 0; i < encoded.length; i += 7) {
        response.write(encoded.slice(i, i + 7));
        await sleep(1);
      }
      response.end();
    };
    const result = await chat();
    expect(result.chunks[0]).toEqual({ type: "delta", content: "€uro" });
    expect(result.chunks[1]).toMatchObject({ type: "done" });
  });

  it("maps done_reason length and missing counts", async () => {
    ollama.chat = ({ response }) =>
      writeLines(response, [{ done: true, done_reason: "length", total_duration: 1.4 * NS }]);
    expect((await chat()).chunks).toEqual([
      {
        type: "done",
        finishReason: "length",
        usage: { promptTokens: 0, completionTokens: 0 },
        timings: { totalMs: 1 },
      },
    ]);
  });

  it.each([
    [404, '{"error":"model \\"nope\\" not found, try pulling it first"}', "MODEL_NOT_FOUND"],
    [500, '{"error":"CUDA error: out of memory"}', "ENGINE_OOM"],
    [500, '{"error":"llama runner process has terminated"}', "ENGINE_ERROR"],
    [502, "Bad Gateway", "ENGINE_ERROR"],
  ])("maps HTTP %i to %s", async (status, body, code) => {
    ollama.chat = ({ response }) => {
      response.writeHead(status).end(body);
    };
    const { error } = await chat();
    expect(error).toBeInstanceOf(EngineError);
    expect(error).toMatchObject({ code, retryable: false });
  });

  it("maps an error line mid-stream", async () => {
    ollama.chat = ({ response }) =>
      writeLines(response, [contentLine("Hi"), { error: "CUDA error: out of memory" }]);
    const result = await chat();
    expect(result.chunks).toEqual([{ type: "delta", content: "Hi" }]);
    expect(result.error).toMatchObject({ code: "ENGINE_OOM" });
  });

  it("fails on a malformed line (D10)", async () => {
    ollama.chat = ({ response }) =>
      writeLines(response, [contentLine("Hi"), "{not json", finalLine()]);
    expect((await chat()).error).toMatchObject({
      code: "ENGINE_ERROR",
      message: "malformed engine response (not JSON)",
    });
  });

  it("fails on a line with an unexpected shape", async () => {
    ollama.chat = ({ response }) => writeLines(response, [{ message: "hi" }]);
    expect((await chat()).error).toMatchObject({
      message: "malformed engine response (unexpected shape)",
    });
  });

  it("fails when the stream ends without a final chunk", async () => {
    ollama.chat = ({ response }) => writeLines(response, [contentLine("Hi")]);
    expect((await chat()).error).toMatchObject({
      code: "ENGINE_ERROR",
      message: "engine stream ended without a final chunk",
    });
  });

  it("reports an unreachable engine as retryable", async () => {
    adapter = new OllamaAdapter("http://127.0.0.1:9", captureLogger().log);
    const { error } = await chat();
    expect(error).toMatchObject({ code: "ENGINE_ERROR", retryable: true });
  });

  it("aborts the HTTP request when the signal fires", async () => {
    let aborted: Promise<void> | undefined;
    ollama.chat = async (call) => {
      aborted = call.aborted;
      await writeLines(
        call.response,
        Array.from({ length: 200 }, () => contentLine("x")),
        10,
      );
    };
    const controller = new AbortController();
    const iterator = adapter.chat(request, controller.signal)[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toEqual({ type: "delta", content: "x" });
    controller.abort();
    await expect(iterator.next()).rejects.toThrow();
    await expect(aborted).resolves.toBeUndefined();
  });
});
