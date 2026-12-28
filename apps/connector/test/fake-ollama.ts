import { once } from "node:events";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in for Ollama. The tests of a running llm-hub use it, too (apps/worker/contract/connector.test.ts).

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** What a scripted `/api/chat` or `/api/pull` handler gets. */
export interface ChatCall {
  readonly body: unknown;
  readonly response: ServerResponse;
  /** Resolves when the client closed the connection before the response ended (an abort). */
  readonly aborted: Promise<void>;
}

/** A scripted JSON answer; `status` defaults to 200. */
export interface JsonReply {
  readonly status?: number;
  readonly body: unknown;
}

export interface FakeOllama {
  readonly url: string;
  /** Bodies of every `/api/chat` request, in order. */
  readonly chatBodies: unknown[];
  /** Model names of every `/api/show` request, in order. */
  readonly showCalls: string[];
  /** Replace to script `/api/chat`. Default: one "Hello" answer. */
  chat: (call: ChatCall) => void | Promise<void>;
  /** Replace to script `GET /api/tags`. Default: `qwen3:1.7b` only. */
  tags: () => JsonReply;
  /** Replace to script `POST /api/show`. Default: details of a qwen3 model. */
  show: (model: string) => JsonReply;
  /** Replace to script `GET /api/ps`. Default: nothing loaded. */
  ps: () => JsonReply;
  /** Bodies of every `/api/generate` request, in order. */
  readonly generateBodies: unknown[];
  /** Replace to script `POST /api/generate`. Default: an unload that worked. */
  generate: (body: { model: string }) => JsonReply | Promise<JsonReply>;
  /** Bodies of every `/api/pull` request, in order. */
  readonly pullBodies: unknown[];
  /** Replace to script `POST /api/pull`. Default: done at once. */
  pull: (call: ChatCall) => void | Promise<void>;
  /** Replace to script `DELETE /api/delete`. Default: an empty 200, like Ollama. */
  remove: (body: { model: string }) => JsonReply;
  close(): Promise<void>;
}

/** An `/api/tags` entry shaped like Ollama 0.40.22's. */
export function tagEntry(
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name,
    model: name,
    modified_at: "2026-12-16T06:58:12.893465406Z",
    size: 1_359_293_444,
    digest: `digest-${name}`,
    details: {
      parent_model: "",
      format: "gguf",
      family: "qwen3",
      families: ["qwen3"],
      parameter_size: "2.0B",
      quantization_level: "Q4_K_M",
    },
    ...extra,
  };
}

/** An `/api/show` answer shaped like Ollama 0.40.22's (trimmed). */
export function showBody(arch = "qwen3", contextLength = 40_960): Record<string, unknown> {
  return {
    license: "Apache License",
    template: "{{ .Prompt }}",
    details: { format: "gguf", family: arch },
    model_info: {
      "general.architecture": arch,
      "general.parameter_count": 2_031_739_904,
      [`${arch}.context_length`]: contextLength,
      [`${arch}.block_count`]: 28,
    },
    capabilities: ["completion", "tools", "thinking"],
    modified_at: "2026-12-16T06:58:12.893465406Z",
  };
}

export const NS = 1_000_000;

/** Writes NDJSON lines; `gapMs` pauses between lines so chunks arrive separately. */
export async function writeLines(
  response: ServerResponse,
  lines: readonly unknown[],
  gapMs = 0,
): Promise<void> {
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  for (const line of lines) {
    if (response.destroyed) return;
    response.write(`${typeof line === "string" ? line : JSON.stringify(line)}\n`);
    if (gapMs > 0) await sleep(gapMs);
  }
  response.end();
}

export function finalLine(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    message: { role: "assistant", content: "" },
    done: true,
    done_reason: "stop",
    prompt_eval_count: 12,
    eval_count: 3,
    total_duration: 1_900 * NS,
    load_duration: 10 * NS,
    prompt_eval_duration: 20 * NS,
    eval_duration: 80 * NS,
    ...extra,
  };
}

export const contentLine = (content: string, thinking?: string): Record<string, unknown> => ({
  message: { role: "assistant", content, ...(thinking === undefined ? {} : { thinking }) },
  done: false,
});

/** Fake Ollama: `/api/version`, and scriptable `/api/chat`, `/api/tags`, `/api/show`, `/api/ps`, `/api/generate`, `/api/pull`, `/api/delete`. */
export async function startFakeOllama(version = "0.40.22", port = 0): Promise<FakeOllama> {
  const chatBodies: unknown[] = [];
  const showCalls: string[] = [];
  const generateBodies: unknown[] = [];
  const pullBodies: unknown[] = [];
  const fake: Omit<FakeOllama, "url" | "close"> = {
    chatBodies,
    showCalls,
    generateBodies,
    pullBodies,
    chat: ({ response }) =>
      writeLines(response, [contentLine("Hel"), contentLine("lo"), finalLine()]),
    tags: () => ({ body: { models: [tagEntry("qwen3:1.7b")] } }),
    show: () => ({ body: showBody() }),
    ps: () => ({ body: { models: [] } }),
    generate: () => ({ body: { response: "", done: true, done_reason: "unload" } }),
    pull: ({ response }) => writeLines(response, [{ status: "success" }]),
    remove: () => ({ body: "" }),
  };
  const reply = (response: ServerResponse, { status = 200, body }: JsonReply) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const server: Server = createServer((request, response) => {
    if (request.url === "/api/version") {
      reply(response, { body: { version } });
      return;
    }
    if (request.url === "/api/tags" && request.method === "GET") {
      reply(response, fake.tags());
      return;
    }
    if (request.url === "/api/ps" && request.method === "GET") {
      reply(response, fake.ps());
      return;
    }
    if (request.url === "/api/show" && request.method === "POST") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const { model } = JSON.parse(Buffer.concat(parts).toString("utf8")) as { model: string };
        showCalls.push(model);
        reply(response, fake.show(model));
      });
      return;
    }
    if (request.url === "/api/generate" && request.method === "POST") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as { model: string };
        generateBodies.push(body);
        void Promise.resolve(fake.generate(body)).then((answer) => {
          reply(response, answer);
        });
      });
      return;
    }
    if (request.url === "/api/delete" && request.method === "DELETE") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(parts).toString("utf8")) as { model: string };
        reply(response, fake.remove(body));
      });
      return;
    }
    const isPull = request.url === "/api/pull";
    if ((isPull || request.url === "/api/chat") && request.method === "POST") {
      const parts: Buffer[] = [];
      request.on("data", (part: Buffer) => parts.push(part));
      request.on("end", () => {
        const body: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
        (isPull ? pullBodies : chatBodies).push(body);
        const aborted = new Promise<void>((resolve) => {
          response.on("close", () => {
            if (!response.writableEnded) resolve();
          });
        });
        void (isPull ? fake.pull : fake.chat)({ body, response, aborted });
      });
      return;
    }
    response.writeHead(404).end();
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address() as AddressInfo;
  return Object.assign(fake, {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  });
}
