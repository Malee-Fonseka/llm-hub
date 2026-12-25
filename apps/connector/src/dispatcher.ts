import type { HubFrame, HubFrameType } from "@llm-hub/protocol";
import type { Logger } from "./log.js";

export type HubFrameOf<T extends HubFrameType> = Extract<HubFrame, { type: T }>;
export type HubFrameHandler<T extends HubFrameType> = (
  frame: HubFrameOf<T>,
) => void | Promise<void>;
type AnyHandler = (frame: HubFrame) => void | Promise<void>;

/**
 * Routes valid hub frames to handlers (filled by tasks 1.3, 1.4, 5.1) and runs disconnect hooks,
 * which abort in-flight work when the socket closes (CONNECTOR_PROTOCOL.md §3).
 */
export class Dispatcher {
  private readonly handlers = new Map<HubFrameType, AnyHandler>();
  private readonly disconnectHooks: (() => void)[] = [];

  constructor(private readonly log: Logger) {}

  on<T extends HubFrameType>(type: T, handler: HubFrameHandler<T>): void {
    if (this.handlers.has(type)) throw new Error(`a handler for ${type} is already registered`);
    // Safe: dispatch() only calls the handler stored under `type` with a frame of that type.
    this.handlers.set(type, handler as AnyHandler);
  }

  onDisconnect(hook: () => void): void {
    this.disconnectHooks.push(hook);
  }

  dispatch(frame: HubFrame): void {
    const handler = this.handlers.get(frame.type);
    if (handler === undefined) {
      this.log.debug({ type: frame.type }, "no handler for hub frame");
      return;
    }
    Promise.resolve()
      .then(() => handler(frame))
      .catch((error: unknown) => {
        this.log.error(
          { type: frame.type, err: error instanceof Error ? error.message : String(error) },
          "hub frame handler failed",
        );
      });
  }

  disconnected(): void {
    for (const hook of this.disconnectHooks) {
      try {
        hook();
      } catch (error) {
        this.log.error(
          { err: error instanceof Error ? error.message : String(error) },
          "disconnect hook failed",
        );
      }
    }
  }
}
