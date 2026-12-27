import type { Config } from "./config.js";
import { Dispatcher } from "./dispatcher.js";
import type { EngineAdapter } from "./engine/adapter.js";
import { OllamaAdapter } from "./engine/ollama/chat.js";
import { fetchOllamaVersion } from "./engine/ollama/version.js";
import { HistoryRecorder } from "./history/recorder.js";
import {
  HubClient,
  type HelloPayload,
  type HubClientOptions,
  type HubClientOutcome,
} from "./hub/client.js";
import { InferenceRunner } from "./inference/runner.js";
import { LiveFeed, RecentErrors } from "./local/live.js";
import { loadPage } from "./local/page.js";
import { startLocalServer, type LocalServer } from "./local/server.js";
import type { Logger } from "./log.js";
import { GpuProbe, runNvidiaSmi, type RunNvidiaSmi } from "./metrics/nvidia-smi.js";
import { NodeReporter } from "./metrics/reporter.js";
import { OpQueue } from "./ops/queue.js";
import { unloadAllHandler } from "./ops/unload-all.js";
import packageJson from "../package.json" with { type: "json" };

export const CONNECTOR_VERSION = packageJson.version;

/** While staying down after 4000, remind the owner this often (and keep the process alive). */
export const STAY_DOWN_REMINDER_MS = 60 * 60 * 1000;

export interface ConnectorDeps {
  readonly log: Logger;
  /** The folder with the built local page. */
  readonly pageDir: string;
  /** Test hooks: short timers, deterministic jitter. */
  readonly clientOptions?: Pick<HubClientOptions, "random" | "timings">;
  readonly stayDownReminderMs?: number;
  readonly minReportGapMs?: number;
  /** Test hook: replaces the Ollama adapter. */
  readonly engine?: EngineAdapter;
  /** Test hook: replaces running the real `nvidia-smi`. */
  readonly runNvidiaSmi?: RunNvidiaSmi;
}

export interface RunningConnector {
  readonly client: HubClient;
  readonly dispatcher: Dispatcher;
  readonly runner: InferenceRunner;
  /** Undefined without `LOCAL_PORT`. */
  readonly local: LocalServer | undefined;
  /** Resolves with the process exit code once the connector is finished. */
  readonly done: Promise<number>;
  /** SIGTERM / SIGINT: abort in-flight work, close with 1000, finish with exit code 0. */
  shutdown(signal: string): void;
}

export async function buildHello(
  config: Config,
  log: Logger,
  gpu: Pick<GpuProbe, "read">,
): Promise<HelloPayload> {
  const [version, reading] = await Promise.all([fetchOllamaVersion(config.ollamaUrl), gpu.read()]);
  const gpuInfo =
    reading?.name !== undefined && reading.vramTotalMb !== undefined
      ? { gpu: { name: reading.name, vramTotalMb: reading.vramTotalMb } }
      : {};
  if (!version.ok) {
    log.warn(
      { reason: version.reason },
      "Ollama not reachable; hello reports engine version unknown",
    );
  }
  return {
    nodeId: config.nodeId,
    connectorVersion: CONNECTOR_VERSION,
    engine: { name: "ollama", version: version.ok ? version.version : "unknown" },
    ...gpuInfo,
    maxConcurrency: config.parallelRequests,
  };
}

export function startConnector(config: Config, deps: ConnectorDeps): RunningConnector {
  const { log } = deps;
  const dispatcher = new Dispatcher(log);
  const gpu = new GpuProbe(deps.runNvidiaSmi ?? runNvidiaSmi, log);
  const engine = deps.engine ?? new OllamaAdapter(config.ollamaUrl, log);
  const errors = new RecentErrors();
  const client = new HubClient({
    url: config.hubUrl,
    token: config.nodeToken,
    hello: () => buildHello(config, log, gpu),
    dispatcher,
    log,
    onEnd: (code) => {
      errors.add({ at: Date.now(), source: "hub", code: String(code) });
    },
    ...deps.clientOptions,
  });

  const history =
    config.historyFile === undefined
      ? undefined
      : new HistoryRecorder({ file: config.historyFile, gpu, log });
  gpu.onReading = (reading) => history?.reading(reading);
  history?.start();

  const runner = new InferenceRunner({
    engine,
    send: (frame) => client.send(frame),
    log,
    onEnd: (end) => {
      history?.request(end);
      if (/^[A-Z]/.test(end.outcome)) {
        errors.add({ at: Date.now(), source: "request", code: end.outcome, model: end.model });
      }
    },
  });
  const local =
    config.localPort === undefined
      ? undefined
      : startLocalServer({
          port: config.localPort,
          address: config.localAddress,
          live: new LiveFeed({
            gpu: () => gpu.read(),
            // The reports to the hub log it when Ollama does not answer; the page shows it.
            loaded: () => engine.loadedModels().catch(() => null),
            now: () => ({
              at: Date.now(),
              hub: client.status,
              running: runner.running,
              errors: errors.list,
            }),
          }),
          charts: (days, offsetMin) => history?.charts(days, offsetMin),
          page: loadPage(deps.pageDir, log),
          log,
        });
  dispatcher.on("inference.request", (frame) => {
    runner.handleRequest(frame);
  });
  dispatcher.on("inference.cancel", (frame) => {
    runner.handleCancel(frame);
  });
  dispatcher.onDisconnect(() => {
    runner.abortAll();
  });

  const reporter = new NodeReporter({
    engine,
    gpu,
    send: (frame) => client.send(frame),
    log,
    ...(deps.minReportGapMs === undefined ? {} : { minGapMs: deps.minReportGapMs }),
  });
  dispatcher.on("hello.ack", (frame) => {
    const { metricsIntervalMs, maxConcurrency } = frame.payload.config;
    if (maxConcurrency < config.parallelRequests) {
      log.warn(
        { allowed: maxConcurrency, parallelRequests: config.parallelRequests },
        "the hub runs fewer requests at once than PARALLEL_REQUESTS; update the hub",
      );
    }
    reporter.start(metricsIntervalMs);
  });
  dispatcher.on("node.refresh", () => {
    reporter.refresh();
  });

  const ops = new OpQueue({
    engine,
    send: (frame) => client.send(frame),
    report: () => reporter.report(),
    log,
    modelSources: config.modelSources,
  });
  for (const type of ["model.pull", "model.delete", "model.load", "model.unload"] as const) {
    dispatcher.on(type, (frame) => {
      ops.add(frame);
    });
  }
  dispatcher.on("op.cancel", (frame) => {
    ops.cancel(frame.id);
  });
  dispatcher.on(
    "model.unload_all",
    unloadAllHandler({
      engine,
      cancelLoads: () => ops.cancelLoads(),
      send: (frame) => client.send(frame),
      refresh: () => {
        reporter.refresh();
      },
      log,
    }),
  );
  dispatcher.onDisconnect(() => {
    ops.abortAll();
    reporter.stop();
  });

  let reminder: NodeJS.Timeout | undefined;
  let finish: ((code: number) => void) | undefined;
  const done = new Promise<number>((resolve) => {
    finish = (code) => {
      local?.close();
      history?.stop();
      resolve(code);
    };
  });

  const exitCodeFor = (outcome: HubClientOutcome): number | undefined => {
    switch (outcome.kind) {
      case "exit":
        return 1;
      case "stopped":
        return 0;
      case "stay_down":
        // The interval keeps the process alive, so Docker does not restart it (BACKLOG D1).
        reminder = setInterval(() => {
          log.warn({}, "still replaced by another connector; restart this one to reconnect");
        }, deps.stayDownReminderMs ?? STAY_DOWN_REMINDER_MS);
        return undefined;
    }
  };

  log.info({ nodeId: config.nodeId, version: CONNECTOR_VERSION }, "connector starting");
  client
    .run()
    .then((outcome) => {
      const code = exitCodeFor(outcome);
      if (code !== undefined) finish?.(code);
    })
    .catch((error: unknown) => {
      log.fatal(
        { err: error instanceof Error ? error.message : String(error) },
        "connector crashed",
      );
      finish?.(1);
    });

  return {
    client,
    dispatcher,
    runner,
    local,
    done,
    shutdown(signal: string) {
      log.info({ signal }, "shutting down");
      if (reminder !== undefined) {
        clearInterval(reminder);
        reminder = undefined;
        finish?.(0);
        return;
      }
      client.stop();
    },
  };
}
