/**
 * Liveness (CONNECTOR_PROTOCOL.md §2): send the literal `ping` every `intervalMs`; the hub runtime
 * answers `pong` without waking the hub. If no `pong` arrives within `timeoutMs` of the first
 * unanswered ping, the connection is considered dead.
 */
export interface HeartbeatOptions {
  readonly intervalMs: number;
  readonly timeoutMs: number;
  readonly sendPing: () => void;
  readonly onTimeout: () => void;
}

export class Heartbeat {
  private interval: NodeJS.Timeout | undefined;
  private watchdog: NodeJS.Timeout | undefined;

  constructor(private readonly options: HeartbeatOptions) {}

  start(): void {
    this.stop();
    this.interval = setInterval(() => {
      this.ping();
    }, this.options.intervalMs);
  }

  /** Call on every `pong`. */
  pong(): void {
    clearTimeout(this.watchdog);
    this.watchdog = undefined;
  }

  stop(): void {
    clearInterval(this.interval);
    clearTimeout(this.watchdog);
    this.interval = undefined;
    this.watchdog = undefined;
  }

  private ping(): void {
    this.options.sendPing();
    // Armed by the first unanswered ping; later pings do not push the deadline back.
    this.watchdog ??= setTimeout(() => {
      this.stop();
      this.options.onTimeout();
    }, this.options.timeoutMs);
  }
}
