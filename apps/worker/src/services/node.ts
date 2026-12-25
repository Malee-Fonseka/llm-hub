import type { HubState, NodeInfo } from "@llm-hub/protocol";
import type { AuditLog, Clock, HubClient, IdGen } from "./ports.js";

// The owner's PC as the dashboard sees it, and the pause switch (ARCHITECTURE §3 "Pause", ADR-014).

type Metrics = NonNullable<HubState["metrics"]>;

export interface NodeView {
  readonly online: boolean;
  readonly paused: boolean;
  /** Paused, and the PC has not confirmed yet that its models are unloaded. */
  readonly unloadPending: boolean;
  /** Null while offline. */
  readonly connectedAt: number | null;
  /** The last report, up to 30 s old while online; null if the PC has never connected. */
  readonly lastSeenAt: number | null;
  /** The last known details, also while offline. */
  readonly nodeInfo: Omit<NodeInfo, "connectedAt"> | null;
  /** Null when offline or not reported yet: old readings would look current. */
  readonly metrics: { readonly receivedAt: number; readonly gpu: Metrics["gpu"] | null } | null;
  /** Empty while `metrics` is null. */
  readonly loadedModels: Metrics["loaded"];
  readonly queue: HubState["queue"];
}

/** The metrics of the current connection. Those from before it say nothing about now. */
export function currentMetrics({ online, metrics, nodeInfo }: HubState): Metrics | undefined {
  if (!online || metrics === null || nodeInfo === null) return undefined;
  return metrics.receivedAt < nodeInfo.connectedAt ? undefined : metrics;
}

export function nodeView(state: HubState): NodeView {
  const { online, paused, unloadPending, queue } = state;
  const metrics = currentMetrics(state);
  const common = {
    online,
    paused,
    unloadPending,
    metrics:
      metrics === undefined ? null : { receivedAt: metrics.receivedAt, gpu: metrics.gpu ?? null },
    loadedModels: metrics?.loaded ?? [],
    queue,
  };
  if (state.nodeInfo === null) {
    return { ...common, connectedAt: null, lastSeenAt: null, nodeInfo: null };
  }
  const { connectedAt, ...nodeInfo } = state.nodeInfo;
  return {
    ...common,
    connectedAt: online ? connectedAt : null,
    lastSeenAt: Math.max(connectedAt, state.metrics?.receivedAt ?? 0),
    nodeInfo,
  };
}

export interface NodeServiceDeps {
  readonly hub: HubClient;
  readonly audit: AuditLog;
  readonly clock: Clock;
  readonly ids: IdGen;
}

export class NodeService {
  constructor(private readonly deps: NodeServiceDeps) {}

  async status(): Promise<NodeView> {
    return nodeView(await this.deps.hub.state());
  }

  /** Idempotent; audited only when it changed something. Works while the PC is offline too. */
  async setPaused(paused: boolean, ip: string): Promise<NodeView> {
    if (await this.deps.hub.setPaused(paused)) {
      await this.deps.audit.write({
        id: this.deps.ids.newId(),
        at: this.deps.clock.now(),
        action: paused ? "node.pause" : "node.resume",
        ip,
      });
    }
    return this.status();
  }
}
