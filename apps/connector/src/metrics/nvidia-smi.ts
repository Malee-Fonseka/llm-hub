import { execFile } from "node:child_process";
import { FailureLog, type Logger } from "../log.js";

/** The fixed query from CONNECTOR_PROTOCOL.md §8. No shell, no input from frames. */
export const NVIDIA_SMI_ARGS = [
  "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw",
  "--format=csv,noheader,nounits",
] as const;

export const NVIDIA_SMI_TIMEOUT_MS = 5_000;

export interface GpuReading {
  readonly name?: string;
  readonly utilPct?: number;
  readonly vramUsedMb?: number;
  readonly vramTotalMb?: number;
  readonly tempC?: number;
  readonly powerW?: number;
}

/** Runs `nvidia-smi` and returns its stdout. Injectable for tests. */
export type RunNvidiaSmi = () => Promise<string>;

export const runNvidiaSmi: RunNvidiaSmi = () =>
  new Promise((resolve, reject) => {
    execFile(
      "nvidia-smi",
      [...NVIDIA_SMI_ARGS],
      { timeout: NVIDIA_SMI_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) {
          // Keep the errno code (ENOENT = not installed) for the log; nothing else is needed.
          reject(Object.assign(new Error(error.message), { code: error.code }));
          return;
        }
        resolve(stdout);
      },
    );
  });

/** A number in `[min, max]`, or undefined for `[N/A]`, `[Not Supported]` or anything else. */
function reading(value: string | undefined, min: number, max: number): number | undefined {
  if (value === undefined || value === "") return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
}

/**
 * Parses the first GPU's line. Fields that are not numbers (laptops often report `[N/A]`) or are
 * out of range are left out. Returns undefined when there is no usable line.
 */
export function parseNvidiaSmi(output: string): GpuReading | undefined {
  const line = output.split(/\r?\n/).find((l) => l.trim() !== "");
  if (line === undefined) return undefined;
  const fields = line.split(",").map((f) => f.trim());
  if (fields.length < 6) return undefined;
  const [name, util, used, total, temp, power] = fields;
  const gpuName = name !== undefined && name !== "" && !name.startsWith("[") ? name : undefined;
  const utilPct = reading(util, 0, 100);
  const vramUsed = reading(used, 0, 1_000_000);
  const vramTotal = reading(total, 0, 1_000_000);
  const tempC = reading(temp, -50, 150);
  const powerW = reading(power, 0, 10_000);
  return {
    ...(gpuName === undefined ? {} : { name: gpuName.slice(0, 256) }),
    ...(utilPct === undefined ? {} : { utilPct }),
    ...(vramUsed === undefined ? {} : { vramUsedMb: Math.round(vramUsed) }),
    ...(vramTotal === undefined ? {} : { vramTotalMb: Math.round(vramTotal) }),
    ...(tempC === undefined ? {} : { tempC }),
    ...(powerW === undefined ? {} : { powerW }),
  };
}

/** Reads the GPU, logging a missing or broken `nvidia-smi` once rather than on every read. */
export class GpuProbe {
  private readonly failures: FailureLog;
  /** Gets every reading that worked. Must not throw. */
  onReading: ((reading: GpuReading) => void) | undefined;

  constructor(
    private readonly run: RunNvidiaSmi,
    log: Logger,
  ) {
    this.failures = new FailureLog(log);
  }

  /** Never throws; undefined means "no GPU data". */
  async read(): Promise<GpuReading | undefined> {
    let output: string;
    try {
      output = await this.run();
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      this.failures.fail(
        "nvidia-smi",
        { code: typeof code === "string" ? code : undefined },
        code === "ENOENT" ? "nvidia-smi not found; sending no GPU metrics" : "nvidia-smi failed",
      );
      return undefined;
    }
    const parsed = parseNvidiaSmi(output);
    if (parsed === undefined) {
      this.failures.fail("nvidia-smi", {}, "nvidia-smi output not understood");
      return undefined;
    }
    this.failures.ok("nvidia-smi", "nvidia-smi works again");
    this.onReading?.(parsed);
    return parsed;
  }
}
