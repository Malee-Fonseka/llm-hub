import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useOpMutation } from "@/hooks/use-model-ops";
import { errorMessage } from "@/lib/api";
import { modelDetails, openOpOf, runningWord } from "@/lib/model-ops";
import { opsApi, type ModelOp } from "@/lib/ops-api";
import type { Model } from "@/lib/serving-api";

/** Models whose settings are kept, although they are no longer on the PC. */
export function RemovedModels({
  models,
  online,
  ops,
}: {
  models: readonly Model[];
  online: boolean;
  ops: readonly ModelOp[];
}) {
  if (models.length === 0) return null;
  return (
    <section className="flex flex-col gap-4" aria-labelledby="removed-heading">
      <div className="space-y-1">
        <h2 id="removed-heading" className="text-lg font-semibold">
          No longer on your PC
        </h2>
        <p className="text-sm text-muted-foreground">
          Their settings are kept. One marked “Exposed” can be used again as soon as it is
          downloaded.
        </p>
      </div>
      <ul className="divide-y rounded-lg border">
        {models.map((model) => (
          <RemovedModel
            key={model.name}
            model={model}
            online={online}
            op={openOpOf(ops, model.name)}
          />
        ))}
      </ul>
    </section>
  );
}

function RemovedModel({
  model,
  online,
  op,
}: {
  model: Model;
  online: boolean;
  op: ModelOp | undefined;
}) {
  const pull = useOpMutation(opsApi.pull);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4 text-sm">
      <div className="min-w-0 flex-1 basis-60">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium break-all">{model.name}</span>
          {model.exposed ? <Badge variant="outline">Exposed</Badge> : null}
          {op === undefined ? null : <Badge variant="outline">{`${runningWord(op)}…`}</Badge>}
        </div>
        <p className="text-muted-foreground">{modelDetails(model)}</p>
        {pull.isError ? (
          <p role="alert" className="text-destructive">
            {errorMessage(pull.error)}
          </p>
        ) : null}
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Download again: ${model.name}`}
        disabled={!online || op !== undefined || pull.isPending}
        onClick={() => {
          pull.mutate(model.name);
        }}
      >
        Download again
      </Button>
    </li>
  );
}
