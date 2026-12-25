import { useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TableCell, TableRow } from "@/components/ui/table";
import { useOpMutation } from "@/hooks/use-model-ops";
import { useUpdateModel } from "@/hooks/use-serving";
import { errorMessage } from "@/lib/api";
import { formatMemory } from "@/lib/format";
import { modelDetails, runningWord } from "@/lib/model-ops";
import { opsApi, type ModelOp } from "@/lib/ops-api";
import type { Model } from "@/lib/serving-api";
import { DeleteModelDialog } from "./delete-dialog";
import { ModelSettingsDialog } from "./settings-dialog";

const loadedText = ({ vramMb }: Model): string =>
  vramMb === null ? "Loaded" : `Loaded · ${formatMemory(vramMb)} GPU memory`;

/**
 * One model with its switch and actions. The switch saves at once, except that switching off a model
 * that `aliases` point to asks first.
 */
export function ModelRow({
  model,
  aliases,
  online,
  op,
}: {
  model: Model;
  aliases: readonly string[];
  online: boolean;
  /** What the PC is doing, or will do, with this model. */
  op: ModelOp | undefined;
}) {
  const update = useUpdateModel();
  const [asking, setAsking] = useState(false);
  const close = () => {
    setAsking(false);
    update.reset();
  };

  return (
    <TableRow>
      <TableCell>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium break-all">{model.name}</span>
          {model.displayName === null ? null : (
            <span className="text-muted-foreground">{model.displayName}</span>
          )}
          {model.loaded ? <Badge variant="secondary">{loadedText(model)}</Badge> : null}
          {op === undefined ? null : <Badge variant="outline">{`${runningWord(op)}…`}</Badge>}
        </div>
        <p className="whitespace-normal text-muted-foreground">{modelDetails(model)}</p>
        <ModelActions model={model} aliases={aliases} disabled={!online || op !== undefined} />
        {update.isError && !asking ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(update.error)}
          </p>
        ) : null}
        {asking ? (
          <ConfirmDialog
            title={`Stop serving ${model.name}?`}
            confirmLabel="Stop serving"
            pending={update.isPending}
            error={update.error}
            onConfirm={() => {
              update.mutate(
                { name: model.name, settings: { exposed: false } },
                { onSuccess: close },
              );
            }}
            onClose={close}
          >
            {`Clients that ask for ${aliases.join(" or ")} will get errors too, until you change the alias.`}
          </ConfirmDialog>
        ) : null}
      </TableCell>
      <TableCell className="text-right">
        <Switch
          aria-label={`Expose ${model.name}`}
          checked={model.exposed}
          disabled={update.isPending}
          onCheckedChange={(exposed) => {
            if (!exposed && aliases.length > 0) setAsking(true);
            else update.mutate({ name: model.name, settings: { exposed } });
          }}
        />
      </TableCell>
    </TableRow>
  );
}

function ModelActions({
  model,
  aliases,
  disabled,
}: {
  model: Model;
  aliases: readonly string[];
  /** For what the PC has to do; the settings are stored without it. */
  disabled: boolean;
}) {
  const [open, setOpen] = useState<"settings" | "delete">();
  const close = () => {
    setOpen(undefined);
  };
  const toggle = useOpMutation(model.loaded ? opsApi.unload : opsApi.load);
  const word = model.loaded ? "Unload" : "Load";
  return (
    <>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          aria-label={`Settings for ${model.name}`}
          onClick={() => {
            setOpen("settings");
          }}
        >
          Settings
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-label={`${word} ${model.name}`}
          disabled={disabled || toggle.isPending}
          onClick={() => {
            toggle.mutate(model.name);
          }}
        >
          {word}
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Delete ${model.name}`}
          disabled={disabled}
          onClick={() => {
            setOpen("delete");
          }}
        >
          Delete
        </Button>
      </div>
      {toggle.isError ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {errorMessage(toggle.error)}
        </p>
      ) : null}
      {open === "settings" ? <ModelSettingsDialog model={model} onClose={close} /> : null}
      {open === "delete" ? (
        <DeleteModelDialog model={model} aliases={aliases} onClose={close} />
      ) : null}
    </>
  );
}
