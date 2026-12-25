import {
  hubRejection,
  hubState,
  opList,
  opRecord,
  opsAccepted,
  pauseResponse,
  type CancelBody,
  type EnqueueBody,
  type HubState,
  type OpRecord,
  type OpsBody,
} from "@llm-hub/protocol";
import type { z } from "zod";
import { HubError, internalError, type AppError } from "../errors.js";
import { errorText, log } from "../log.js";
import { publicError, publicMessage } from "../openai/errors.js";
import type { HubClient, HubStream } from "../services/ports.js";
import { HUB_ORIGIN, hubStub } from "./hub.js";

/** Turns an `/enqueue` rejection into the `AppError` the error middleware maps for the client. */
export async function rejectionError(response: Response): Promise<AppError> {
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    json = undefined;
  }
  const parsed = hubRejection.safeParse(json);
  if (!parsed.success) {
    log("error", "hub.bad_rejection", { status: response.status });
    return internalError();
  }
  const { code, message, retryAfterSec, logged } = parsed.data;
  if (code === "PROTOCOL_ERROR" && response.status !== publicError(code).httpStatus) {
    // The Worker sent something the hub refused: a bug on our side, not the client's. With the
    // public status (502) it came from the connector, after the hub had accepted the request.
    log("error", "hub.protocol_error", { status: response.status, message: message.slice(0, 200) });
    return internalError();
  }
  const mapped = publicError(code);
  return new HubError({
    code: mapped.code,
    httpStatus: mapped.httpStatus,
    message: publicMessage(code, message),
    logged,
    retryable: retryAfterSec !== undefined,
    ...(retryAfterSec === undefined ? {} : { retryAfterSec }),
  });
}

async function opsAnswer<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(response.ok ? await response.json() : undefined);
  if (parsed.success) return parsed.data;
  log("error", "hub.bad_ops_answer", { status: response.status });
  throw internalError();
}

/** `HubClient` over the NodeHub Durable Object stub (PROTO §9). */
export class DurableHubClient implements HubClient {
  constructor(private readonly env: Pick<Env, "NODE_HUB">) {}

  async enqueue(body: EnqueueBody, signal?: AbortSignal): Promise<HubStream> {
    let response: Response;
    try {
      response = await hubStub(this.env).fetch(`${HUB_ORIGIN}/enqueue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        ...(signal === undefined ? {} : { signal }),
      });
    } catch (error) {
      if (signal?.aborted !== true) throw error;
      // The client is gone: not a failure, and nobody reads this answer. If the hub has the
      // request, it logs the cancel.
      const { code, httpStatus } = publicError("CANCELLED");
      throw new HubError({ code, httpStatus, message: "Request cancelled", logged: true });
    }
    if (response.ok && response.body !== null) {
      return {
        contentType: response.headers.get("content-type") ?? "application/octet-stream",
        // A Response body is always a byte stream; the runtime types it as ReadableStream<any>.
        body: response.body as ReadableStream<Uint8Array>,
      };
    }
    throw await rejectionError(response);
  }

  async cancel(requestId: string): Promise<void> {
    try {
      const response = await hubStub(this.env).fetch(`${HUB_ORIGIN}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId } satisfies CancelBody),
      });
      if (!response.ok) log("error", "hub.cancel_failed", { requestId, status: response.status });
    } catch (error) {
      log("warn", "hub.cancel_failed", { requestId, errorMessage: errorText(error) });
    }
  }

  async state(): Promise<HubState> {
    const response = await hubStub(this.env).fetch(`${HUB_ORIGIN}/state`);
    const parsed = hubState.safeParse(response.ok ? await response.json() : undefined);
    if (!parsed.success) {
      log("error", "hub.bad_state", { status: response.status });
      throw internalError();
    }
    return parsed.data;
  }

  async setPaused(paused: boolean): Promise<boolean> {
    const path = paused ? "/pause" : "/resume";
    const response = await hubStub(this.env).fetch(`${HUB_ORIGIN}${path}`, { method: "POST" });
    const parsed = pauseResponse.safeParse(response.ok ? await response.json() : undefined);
    if (!parsed.success || parsed.data.paused !== paused) {
      log("error", "hub.bad_pause_answer", { status: response.status });
      throw internalError();
    }
    return parsed.data.changed;
  }

  async startOp(body: OpsBody): Promise<string> {
    const response = await hubStub(this.env).fetch(`${HUB_ORIGIN}/ops`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw await rejectionError(response);
    return (await opsAnswer(response, opsAccepted)).opId;
  }

  async ops(): Promise<OpRecord[]> {
    const response = await hubStub(this.env).fetch(`${HUB_ORIGIN}/ops`);
    return (await opsAnswer(response, opList)).items;
  }

  async op(opId: string): Promise<OpRecord | undefined> {
    const response = await hubStub(this.env).fetch(`${HUB_ORIGIN}/ops/${opId}`);
    return response.status === 404 ? undefined : opsAnswer(response, opRecord);
  }

  async cancelOp(opId: string): Promise<boolean> {
    const response = await hubStub(this.env).fetch(`${HUB_ORIGIN}/ops/${opId}/cancel`, {
      method: "POST",
    });
    if (response.status === 404) return false;
    if (response.ok) return true;
    log("error", "hub.bad_ops_answer", { status: response.status });
    throw internalError();
  }
}
