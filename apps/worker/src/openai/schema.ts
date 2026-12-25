import type { EnqueueBody } from "@llm-hub/protocol";
import { z } from "zod";
import { AppError } from "../errors.js";

// The `POST /v1/chat/completions` body (API.md §1). Errors name the field at fault, never its value.

type Options = EnqueueBody["options"];

/** A valid request, in the hub's terms. Absent fields are left to the model's defaults. */
export interface ChatRequest {
  readonly model: string;
  readonly messages: EnqueueBody["messages"];
  readonly stream: boolean;
  readonly includeUsage: boolean;
  readonly maxTokens: number | undefined;
  readonly options: Partial<
    Pick<Options, "temperature" | "topP" | "stop" | "seed" | "presencePenalty" | "frequencyPenalty">
  >;
}

export const invalidRequest = (message: string, param?: string): AppError =>
  new AppError({
    code: "invalid_request",
    httpStatus: 400,
    message,
    ...(param === undefined ? {} : { param }),
  });

const unsupported = (param: string): AppError =>
  new AppError({
    code: "unsupported_parameter",
    httpStatus: 400,
    message: `Unsupported parameter: '${param}'`,
    param,
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const emptyList = (v: unknown) => Array.isArray(v) && v.length === 0;
const noChoice = (v: unknown) => v === "none" || v === "auto";

/**
 * Parameters this API does not support, each with the values that ask for nothing. Some clients
 * send those by default, so they are accepted, like `null`.
 */
const UNSUPPORTED: Readonly<Record<string, (value: unknown) => boolean>> = {
  tools: emptyList,
  tool_choice: noChoice,
  functions: emptyList,
  function_call: noChoice,
  response_format: (v) => isRecord(v) && v.type === "text",
  logprobs: (v) => v === false,
  top_logprobs: (v) => v === 0,
  // Other values that are not 1 fail the schema.
  n: (v) => typeof v !== "number" || v <= 1,
};

function checkUnsupported(body: Record<string, unknown>): void {
  for (const [name, asksForNothing] of Object.entries(UNSUPPORTED)) {
    const value = body[name];
    if (value !== undefined && value !== null && !asksForNothing(value)) throw unsupported(name);
  }
  if (!Array.isArray(body.messages)) return;
  for (const [i, message] of body.messages.entries()) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue;
    for (const [j, part] of message.content.entries()) {
      if (isRecord(part) && typeof part.type === "string" && part.type !== "text") {
        throw unsupported(`messages[${String(i)}].content[${String(j)}]`);
      }
    }
  }
}

const textPart = z.object({ type: z.literal("text"), text: z.string() });
const content = z.union([
  z.string(),
  z
    .array(textPart)
    .min(1)
    .transform((parts) => parts.map((p) => p.text).join("\n")),
]);
const maxTokens = z.number().int().min(1).nullish();
const penalty = z.number().min(-2).max(2).nullish();
const stopText = z.string().min(1);

// Optional fields may be null, as in OpenAI's own API. Unknown fields are ignored.
const chatBody = z.object({
  model: z.string().min(1).max(128),
  messages: z
    .array(z.object({ role: z.enum(["system", "user", "assistant"]), content }))
    .min(1)
    .max(200),
  stream: z.boolean().nullish(),
  stream_options: z.object({ include_usage: z.boolean().nullish() }).nullish(),
  temperature: z.number().min(0).max(2).nullish(),
  top_p: z.number().min(0).max(1).nullish(),
  max_tokens: maxTokens,
  max_completion_tokens: maxTokens,
  stop: z.union([stopText.transform((s) => [s]), z.array(stopText).max(4)]).nullish(),
  seed: z.number().int().nullish(),
  presence_penalty: penalty,
  frequency_penalty: penalty,
  n: z.literal(1).nullish(),
});

/** `["messages", 0, "content"]` → `messages[0].content`, as OpenAI writes it. */
function paramName(path: readonly PropertyKey[]): string {
  let name = "";
  for (const key of path) {
    if (typeof key === "number") name += `[${String(key)}]`;
    else name += `${name === "" ? "" : "."}${String(key)}`;
  }
  return name;
}

/** Validates a parsed JSON body; throws 400 `unsupported_parameter` or `invalid_request`. */
export function parseChatRequest(json: unknown): ChatRequest {
  if (!isRecord(json)) throw invalidRequest("The body must be a JSON object");
  checkUnsupported(json);
  const parsed = chatBody.safeParse(json);
  if (!parsed.success) {
    const param = paramName(parsed.error.issues[0]?.path ?? []);
    throw invalidRequest(`Missing or invalid value for '${param}'`, param);
  }
  const b = parsed.data;
  const { temperature, top_p: topP, stop, seed } = b;
  const { presence_penalty: presencePenalty, frequency_penalty: frequencyPenalty } = b;
  return {
    model: b.model,
    messages: b.messages,
    stream: b.stream ?? false,
    includeUsage: b.stream_options?.include_usage ?? false,
    // The newer name wins when a client sends both.
    maxTokens: b.max_completion_tokens ?? b.max_tokens ?? undefined,
    options: {
      ...(temperature == null ? {} : { temperature }),
      ...(topP == null ? {} : { topP }),
      ...(stop == null || stop.length === 0 ? {} : { stop }),
      ...(seed == null ? {} : { seed }),
      ...(presencePenalty == null ? {} : { presencePenalty }),
      ...(frequencyPenalty == null ? {} : { frequencyPenalty }),
    },
  };
}
