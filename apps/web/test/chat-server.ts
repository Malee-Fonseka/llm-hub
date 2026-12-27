import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { Conversation, Message } from "@/lib/chat-api";
import type { Preset } from "@/lib/presets-api";
import { FULL, fakeApi, json, meAs, type Call } from "./fake-api";

// A fake server with one chat, for the tests of the chat page.

export const CHAT: Conversation = {
  id: "c1",
  title: "Trip",
  model: "chat-default",
  presetId: null,
  pinned: false,
  updatedAt: 1,
};

export const message = (
  id: string,
  role: "user" | "assistant",
  content: string,
  more: Partial<Message> = {},
): Message => ({
  id,
  role,
  content,
  reasoning: null,
  model: role === "user" ? null : "qwen3:1.7b",
  status: "complete",
  truncated: false,
  stats: null,
  ...more,
});
export const TWO = [message("m1", "user", "Where to?"), message("m2", "assistant", "**Kandy**")];

export const model = (name: string, more: object = {}) => ({
  name,
  installed: true,
  exposed: true,
  family: null,
  parameterSize: null,
  quantization: null,
  sizeBytes: null,
  capabilities: null,
  displayName: null,
  contextLength: 4096,
  maxOutputTokens: 1024,
  defaultParams: {},
  systemPrompt: null,
  loaded: false,
  vramMb: null,
  maxContextLength: null,
  ...more,
});

const bytes = new TextEncoder();

/** An answer that the test writes. */
export class Stream {
  aborted = false;
  private controller: ReadableStreamDefaultController<Uint8Array> | undefined;

  readonly handler = (call: Call): Response => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
    });
    call.signal?.addEventListener("abort", () => {
      this.aborted = true;
      this.controller?.error(new DOMException("Aborted", "AbortError"));
    });
    return new Response(body);
  };

  async send(type: string, data: object): Promise<void> {
    await vi.waitFor(() => {
      if (this.controller === undefined) throw new Error("Nothing was asked yet");
    });
    await act(async () => {
      const text = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
      this.controller?.enqueue(bytes.encode(text));
      await Promise.resolve();
    });
  }
  start = (messageId: string, truncated = false) => this.send("start", { messageId, truncated });
  done = () =>
    this.send("done", {
      finishReason: "stop",
      usage: { promptTokens: 12, completionTokens: 3 },
      timings: { totalMs: 900, tokensPerSec: null },
    });
  /** The connection breaks. */
  drop = () => {
    this.controller?.error(new TypeError("network error"));
  };
}

/** `server` is what it holds; the test can change it at any time. */
export function setup({
  messages = [],
  node = { online: true, paused: false },
  models = [model("qwen3:1.7b"), model("hidden:1b", { exposed: false })],
  handlers = {},
}: {
  messages?: Message[];
  node?: { online: boolean; paused: boolean };
  models?: ReturnType<typeof model>[];
  handlers?: Parameters<typeof fakeApi>[0];
} = {}) {
  const server = { messages, chat: CHAT, presets: [] as Preset[] };
  const stream = new Stream();
  const api = fakeApi({
    "GET /api/auth/me": meAs(FULL),
    "GET /api/models": () => json({ online: true, items: models }),
    "GET /api/aliases": () => json({ items: [{ alias: "chat-default", modelName: "qwen3:1.7b" }] }),
    "GET /api/presets": () => json({ items: server.presets, nextCursor: null }),
    "GET /api/node": () =>
      json({
        ...node,
        unloadPending: false,
        lastSeenAt: null,
        metrics: null,
        loadedModels: [],
        queue: { inFlight: 0, waiting: 0 },
        nodeInfo: null,
      }),
    "GET /api/conversations": () => json({ pinned: [], items: [server.chat], nextCursor: null }),
    "GET /api/conversations/c1": () =>
      json({ conversation: server.chat, messages: server.messages, nextCursor: null }),
    "POST /api/conversations": () => json(server.chat, 201),
    "POST /api/conversations/c1/messages": stream.handler,
    "POST /api/conversations/c1/regenerate": stream.handler,
    "POST /api/conversations/c1/edit-last": stream.handler,
    ...handlers,
  });
  return { server, stream, api };
}
