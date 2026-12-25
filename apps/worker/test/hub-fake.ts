import type { HubClient } from "../src/services/ports.js";

const unexpected = (name: string) => () => Promise.reject(new Error(`${name} not expected`));

/** The base of a fake hub: every call fails until the test replaces it. */
export const unusedHub: HubClient = {
  enqueue: unexpected("enqueue"),
  cancel: unexpected("cancel"),
  state: unexpected("state"),
  setPaused: unexpected("setPaused"),
  startOp: unexpected("startOp"),
  ops: unexpected("ops"),
  op: unexpected("op"),
  cancelOp: unexpected("cancelOp"),
};
