import type { NodeStatus, UsageBucket } from "@/lib/dashboard-api";

/** A quiet, connected PC. */
export const NODE: NodeStatus = {
  online: true,
  paused: false,
  unloadPending: false,
  lastSeenAt: 1_797_000_000_000,
  metrics: {
    receivedAt: 1_797_000_000_000,
    gpu: { utilPct: 35, vramUsedMb: 2048, vramTotalMb: 4096, tempC: 51 },
  },
  loadedModels: [{ name: "qwen3:1.7b", vramMb: 1628 }],
  queue: { inFlight: 0, waiting: 0 },
  nodeInfo: { maxConcurrency: 1 },
};

/** No requests. */
export const BUCKET: UsageBucket = {
  key: null,
  requests: 0,
  errors: 0,
  cancelled: 0,
  promptTokens: 0,
  completionTokens: 0,
  coldStarts: 0,
  avgTokensPerSec: null,
};
