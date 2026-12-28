// What the hub needs from the place it runs in. Cloudflare's own objects have these shapes, so a stream
// costs nothing extra there (ADR-015); the container brings its own (ADR-017).

/** `readyState` of an open socket. */
export const SOCKET_OPEN = 1;

/** The hub's end of a connector socket. */
export interface HubSocket {
  readonly readyState: number;
  send(text: string): void;
  close(code: number, reason: string): void;
  /** Keeps a small value with the socket for as long as it is open, also while the hub sleeps. */
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

/** Survives a restart. What is written by one call is stored together or not at all. */
export interface HubStorage {
  get<T>(key: string): Promise<T | undefined>;
  get<T>(keys: string[]): Promise<Map<string, T>>;
  put(key: string, value: unknown): Promise<void>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(key: string): Promise<boolean>;
  delete(keys: string[]): Promise<number>;
  /** Ordered by key. */
  list<T>(options: { prefix: string; reverse?: boolean }): Promise<Map<string, T>>;
  /** There is one alarm: a new time replaces the old one. */
  setAlarm(at: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

/**
 * The hub relies on this order of events: while a handler waits for `storage`, no other event comes in.
 * `S` is the platform's own kind of socket.
 */
export interface HubPlatform<S extends HubSocket> {
  readonly storage: HubStorage;
  /** The connector's sockets that are not closed yet; a replaced one may still be closing. */
  sockets(): S[];
  /** From now on the socket is one of `sockets()`, and its events reach the hub. */
  accept(socket: S): void;
  /** When the socket's last `ping` was answered; null before the first one. */
  lastPingAt(socket: S): number | null;
  /** Lets work finish that nobody waits for. */
  background(work: Promise<unknown>): void;
}
