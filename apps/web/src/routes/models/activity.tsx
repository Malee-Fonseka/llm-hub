import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useOpMutation } from "@/hooks/use-model-ops";
import { errorMessage } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { opProgress, opReason, opTitle, sortOps } from "@/lib/model-ops";
import { opsApi, type ModelOp } from "@/lib/ops-api";

/** Ended operations shown before "Show all". */
const ENDED_SHOWN = 3;

/** What the PC is doing with its models, and what it did in the last 24 hours. */
export function Activity({ ops }: { ops: readonly ModelOp[] }) {
  const [all, setAll] = useState(false);
  const { open, ended } = sortOps(ops);
  if (ops.length === 0) return null;
  const shown = all ? ended : ended.slice(0, ENDED_SHOWN);

  return (
    <section className="flex flex-col gap-4" aria-labelledby="activity-heading">
      <div className="space-y-1">
        <h2 id="activity-heading" className="text-lg font-semibold">
          Activity
        </h2>
        <p className="text-sm text-muted-foreground">
          The last 24 hours. Your PC does one thing at a time.
        </p>
      </div>
      <ul className="divide-y rounded-lg border">
        {open.map((op, i) => (
          <OpenOp key={op.opId} op={op} waiting={i > 0} />
        ))}
        {shown.map((op) => (
          <EndedOp key={op.opId} op={op} />
        ))}
      </ul>
      {ended.length > shown.length ? (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => {
            setAll(true);
          }}
        >
          {`Show all ${String(ended.length)}`}
        </Button>
      ) : null}
    </section>
  );
}

function OpenOp({ op, waiting }: { op: ModelOp; waiting: boolean }) {
  const cancel = useOpMutation(opsApi.cancel);
  const title = opTitle(op);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4">
      <div className="min-w-0 flex-1 basis-60 space-y-2">
        <p className="font-medium break-words">{title}</p>
        {waiting ? (
          <p className="text-sm text-muted-foreground">Waiting</p>
        ) : op.kind === "pull" ? (
          <Progress op={op} label={title} />
        ) : op.kind === "load" ? (
          <p className="text-sm text-muted-foreground">This can take a minute.</p>
        ) : null}
        {cancel.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(cancel.error)}
          </p>
        ) : null}
      </div>
      {/* It stays open until the PC has stopped, so the button stays off after it worked. */}
      <Button
        variant="outline"
        size="sm"
        aria-label={`Cancel: ${title}`}
        disabled={cancel.isPending || cancel.isSuccess}
        onClick={() => {
          cancel.mutate(op.opId);
        }}
      >
        {cancel.isSuccess ? "Cancelling…" : "Cancel"}
      </Button>
    </li>
  );
}

function Progress({ op, label }: { op: ModelOp; label: string }) {
  const { share, text } = opProgress(op);
  return (
    <>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={text}
        {...(share === undefined ? {} : { "aria-valuenow": Math.floor(share * 100) })}
        className="h-2 overflow-hidden rounded-full bg-chart-1/20"
      >
        <div
          className="h-full rounded-full bg-chart-1 transition-[width]"
          style={{ width: `${String((share ?? 0) * 100)}%` }}
        />
      </div>
      <p className="text-sm text-muted-foreground tabular-nums">{text}</p>
    </>
  );
}

function EndedOp({ op }: { op: ModelOp }) {
  const reason = opReason(op);
  const failed = op.status === "failed" && op.error?.code !== "cancelled";
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 p-4 text-sm">
      <div className="min-w-0 flex-1 basis-60">
        <p className={failed ? "font-medium break-words text-destructive" : "break-words"}>
          {opTitle(op)}
        </p>
        {reason === undefined ? null : (
          <p className="wrap-anywhere text-muted-foreground">{reason}</p>
        )}
      </div>
      {op.finishedAt === undefined ? null : (
        <p className="text-muted-foreground">{formatDateTime(op.finishedAt)}</p>
      )}
    </li>
  );
}
