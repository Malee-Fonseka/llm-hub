import { useState, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ErrorMessage, LoadFailed, Loading } from "@/components/status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useNode, usePauseSwitch } from "@/hooks/use-dashboard";
import { errorMessage } from "@/lib/api";
import { memoryText, NONE, pauseProgress, queueText, unloadText } from "@/lib/dashboard";
import type { Gpu, NodeStatus } from "@/lib/dashboard-api";
import { formatDateTime, formatMemory, formatTime } from "@/lib/format";

/** The PC: connection, GPU, loaded models and queue, with the pause switch. */
export function NodeCard() {
  const node = useNode();
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Your PC</h2>
        </CardTitle>
        {node.data === undefined ? null : (
          <CardAction>
            <PauseSwitch paused={node.data.paused} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {node.data !== undefined ? (
          <>
            {node.isError ? (
              <ErrorMessage>
                {`Not updated since ${formatTime(node.dataUpdatedAt)}. ${errorMessage(node.error)}`}
              </ErrorMessage>
            ) : null}
            <Status node={node.data} now={node.dataUpdatedAt} />
          </>
        ) : node.isError ? (
          <LoadFailed message={errorMessage(node.error)} onRetry={() => void node.refetch()} />
        ) : (
          <Loading />
        )}
      </CardContent>
    </Card>
  );
}

function Status({ node, now }: { node: NodeStatus; now: number }) {
  const gpu: Gpu = node.metrics?.gpu ?? {};
  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={node.online ? "default" : "destructive"}>
            {node.online ? "Online" : "Offline"}
          </Badge>
          {node.paused ? <Badge variant="secondary">Paused</Badge> : null}
          <span className="text-sm text-muted-foreground">{lastReport(node)}</span>
        </div>
        {node.paused ? <p className="text-sm">{pauseProgress(node)}</p> : null}
      </div>
      {node.online ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4">
          <Reading label="GPU use">
            {gpu.utilPct === undefined ? NONE : `${String(Math.round(gpu.utilPct))}%`}
            <Meter label="GPU use" value={gpu.utilPct} max={100} />
          </Reading>
          <Reading label="GPU memory">
            {memoryText(gpu.vramUsedMb, gpu.vramTotalMb)}
            <Meter label="GPU memory" value={gpu.vramUsedMb} max={gpu.vramTotalMb} />
          </Reading>
          <Reading label="Temperature">
            {gpu.tempC === undefined ? NONE : `${String(Math.round(gpu.tempC))} °C`}
          </Reading>
          <Reading label="Queue">{queueText(node.queue)}</Reading>
          <div className="col-span-2 lg:col-span-4">
            <dt className="text-sm text-muted-foreground">Loaded models</dt>
            <dd className="mt-1 text-sm">
              <LoadedModels node={node} now={now} />
            </dd>
          </div>
        </dl>
      ) : null}
    </>
  );
}

function lastReport({ online, lastSeenAt, metrics }: NodeStatus): string {
  if (lastSeenAt === null) return "It has not connected yet.";
  if (!online) return `Last seen ${formatDateTime(lastSeenAt)}`;
  return metrics === null
    ? "Waiting for its first report"
    : `Last report ${formatTime(metrics.receivedAt)}`;
}

function LoadedModels({ node, now }: { node: NodeStatus; now: number }) {
  if (node.metrics === null) return NONE; // not reported yet, so unknown
  if (node.loadedModels.length === 0) {
    return node.paused ? "None" : "None. The next request loads one first.";
  }
  return (
    <ul className="flex flex-col gap-1">
      {node.loadedModels.map((model) => (
        <li key={model.name}>
          <span className="font-medium break-all">{model.name}</span>
          <span className="text-muted-foreground">
            {[formatMemory(model.vramMb), unloadText(model.expiresAt, now)]
              .filter((text) => text !== null)
              .map((text) => ` · ${text}`)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Reading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-semibold">{children}</dd>
    </div>
  );
}

/** A bar for a value of a known maximum. The text beside it says the same. */
function Meter({
  label,
  value,
  max,
}: {
  label: string;
  value: number | undefined;
  max: number | undefined;
}) {
  if (value === undefined || max === undefined || max <= 0) return null;
  const share = Math.min(1, Math.max(0, value / max));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
      className="mt-2 h-2 overflow-hidden rounded-full bg-chart-1/20"
    >
      <div
        className="h-full rounded-full bg-chart-1"
        style={{ width: `${String(share * 100)}%` }}
      />
    </div>
  );
}

function PauseSwitch({ paused }: { paused: boolean }) {
  const [asking, setAsking] = useState(false);
  const pause = usePauseSwitch("pause");
  const resume = usePauseSwitch("resume");

  if (paused) {
    return (
      <div className="flex flex-col items-end gap-2">
        <Button
          size="sm"
          disabled={resume.isPending}
          onClick={() => {
            setAsking(false);
            resume.mutate();
          }}
        >
          Resume
        </Button>
        {resume.isError ? (
          <p role="alert" className="max-w-48 text-right text-sm text-destructive">
            {errorMessage(resume.error)}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          pause.reset();
          resume.reset();
          setAsking(true);
        }}
      >
        Pause
      </Button>
      {asking ? (
        <ConfirmDialog
          title="Pause your PC?"
          confirmLabel="Pause"
          pending={pause.isPending}
          error={pause.error}
          onConfirm={() => {
            pause.mutate(undefined, {
              onSuccess: () => {
                setAsking(false);
              },
            });
          }}
          onClose={() => {
            setAsking(false);
          }}
        >
          New and waiting requests are refused until you resume. A running request finishes first,
          then the models are unloaded to free the GPU memory.
        </ConfirmDialog>
      ) : null}
    </>
  );
}
