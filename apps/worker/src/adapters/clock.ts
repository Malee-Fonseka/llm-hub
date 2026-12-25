import type { Clock } from "../services/ports.js";

export const systemClock: Clock = {
  now: () => Date.now(),
};
