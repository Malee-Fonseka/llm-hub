import { z } from "zod";
import { epochMs, exceedsFrameLimit, PROTOCOL_VERSION, uuid } from "./limits.js";

// Frame envelope and two-step parsing (CONNECTOR_PROTOCOL.md §4): parse the envelope, then the
// payload with the schema registered for its `type`.

/** One message type: whether it carries a correlation `id` and the schema of its payload. */
export interface FrameSpec {
  readonly id: "required" | "none";
  readonly payload: z.ZodType;
}

export type FrameRegistry = Readonly<Record<string, FrameSpec>>;

type IdPart<S extends FrameSpec> = S["id"] extends "required"
  ? { readonly id: string }
  : { readonly id?: never };

/** A parsed, valid frame: a union discriminated by `type`. */
export type FrameOf<R extends FrameRegistry> = {
  [K in keyof R & string]: {
    readonly type: K;
    readonly ts: number;
    readonly payload: z.output<R[K]["payload"]>;
  } & IdPart<R[K]>;
}[keyof R & string];

/** What a sender passes to an encoder; `v` and `ts` are added. */
export type FrameInputOf<R extends FrameRegistry> = {
  [K in keyof R & string]: {
    readonly type: K;
    readonly payload: z.input<R[K]["payload"]>;
  } & IdPart<R[K]>;
}[keyof R & string];

/** A validation problem: where it is and what is wrong. Never contains the received value. */
export interface FrameIssue {
  readonly path: string;
  readonly message: string;
}

export type ParseResult<F> =
  | { readonly kind: "ping" }
  | { readonly kind: "pong" }
  /** Over 1 MiB: close with 4413. */
  | { readonly kind: "too_large" }
  /** Not JSON, bad envelope, wrong `v`, bad `id`, or bad payload for a known type: close with 4400. */
  | { readonly kind: "invalid"; readonly issues: readonly FrameIssue[] }
  /** Valid envelope, type unknown to this side: log `type` and ignore (forward compatibility). */
  | { readonly kind: "unknown"; readonly type: string }
  | { readonly kind: "frame"; readonly frame: F };

export const envelope = z.object({
  v: z.literal(PROTOCOL_VERSION),
  type: z.string().min(1).max(64),
  id: z.string().optional(),
  ts: epochMs,
  payload: z.unknown(),
});

/** Thrown by encoders: a sender bug (bad payload or id) or a frame over 1 MiB. */
export class FrameEncodeError extends Error {
  override readonly name = "FrameEncodeError";
  constructor(
    readonly reason: "invalid" | "too_large",
    readonly issues: readonly FrameIssue[],
    message: string,
  ) {
    super(message);
  }
}

function toIssues(error: z.ZodError, prefix: readonly PropertyKey[] = []): FrameIssue[] {
  // Only the path and zod's message: the issue's input may hold prompt text, which is never logged.
  return error.issues.map((issue) => ({
    path: [...prefix, ...issue.path].map(String).join("."),
    message: issue.message,
  }));
}

function idProblem(spec: FrameSpec, id: string | undefined): FrameIssue | undefined {
  if (spec.id === "none") {
    return id === undefined ? undefined : { path: "id", message: "this type takes no id" };
  }
  if (id === undefined) return { path: "id", message: "this type requires an id" };
  return uuid.safeParse(id).success ? undefined : { path: "id", message: "id must be a UUID" };
}

function lookup(registry: FrameRegistry, type: string): FrameSpec | undefined {
  // Object.hasOwn: a type such as "toString" or "__proto__" must not reach Object.prototype.
  return Object.hasOwn(registry, type) ? registry[type] : undefined;
}

/** Parses one incoming text message against a direction's registry. Never throws. */
export function parseWith<R extends FrameRegistry>(
  registry: R,
  text: string,
): ParseResult<FrameOf<R>> {
  if (text === "ping") return { kind: "ping" };
  if (text === "pong") return { kind: "pong" };
  if (exceedsFrameLimit(text)) return { kind: "too_large" };

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: "invalid", issues: [{ path: "", message: "not valid JSON" }] };
  }

  const env = envelope.safeParse(json);
  if (!env.success) return { kind: "invalid", issues: toIssues(env.error) };
  const { type, id, ts } = env.data;

  const spec = lookup(registry, type);
  if (spec === undefined) return { kind: "unknown", type };

  const badId = idProblem(spec, id);
  if (badId) return { kind: "invalid", issues: [badId] };

  const payload = spec.payload.safeParse(env.data.payload);
  if (!payload.success) return { kind: "invalid", issues: toIssues(payload.error, ["payload"]) };

  const frame =
    id === undefined
      ? { type, ts, payload: payload.data }
      : { type, id, ts, payload: payload.data };
  // Safe: `type` is a key of `registry`, the id rule for that type was checked above, and the
  // payload was parsed with that type's schema, which is exactly what FrameOf<R> describes.
  return { kind: "frame", frame: frame as FrameOf<R> };
}

/** Builds one outgoing frame. Validates (and strips unknown keys from) the payload. */
export function encodeWith(
  registry: FrameRegistry,
  frame: { readonly type: string; readonly id?: string; readonly payload: unknown },
  now: number,
): string {
  const spec = lookup(registry, frame.type);
  if (spec === undefined) {
    throw new FrameEncodeError(
      "invalid",
      [{ path: "type", message: "unknown type" }],
      "unknown frame type",
    );
  }
  const badId = idProblem(spec, frame.id);
  if (badId) throw new FrameEncodeError("invalid", [badId], `bad id for ${frame.type}`);

  const payload = spec.payload.safeParse(frame.payload);
  if (!payload.success) {
    throw new FrameEncodeError(
      "invalid",
      toIssues(payload.error, ["payload"]),
      `invalid payload for ${frame.type}`,
    );
  }

  const text = JSON.stringify({
    v: PROTOCOL_VERSION,
    type: frame.type,
    ...(frame.id === undefined ? {} : { id: frame.id }),
    ts: now,
    payload: payload.data,
  });
  if (exceedsFrameLimit(text)) {
    throw new FrameEncodeError("too_large", [], `${frame.type} frame is over 1 MiB`);
  }
  return text;
}
