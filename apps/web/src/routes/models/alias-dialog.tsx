import { useState, type SyntheticEvent } from "react";
import { Field } from "@/components/field";
import { FormField } from "@/components/form-field";
import { ErrorMessage } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { useAliasMutation } from "@/hooks/use-serving";
import { errorMessage } from "@/lib/api";
import { ALIAS_PATTERN } from "@/lib/limits";
import { modelsApi, type Alias, type Model } from "@/lib/serving-api";

function aliasProblem(alias: string, existing: readonly Alias[]): string | undefined {
  if (!ALIAS_PATTERN.test(alias)) {
    return "Use 2 to 48 lowercase letters, digits, dots or hyphens, starting with a letter or digit.";
  }
  // The server would point the existing alias to the new model instead of refusing.
  return existing.some((a) => a.alias === alias)
    ? "This alias already exists. Edit it instead."
    : undefined;
}

/** Creates an alias, or points `alias` to another model. Render it only while it is open. */
export function AliasDialog({
  alias,
  aliases,
  models,
  onClose,
}: {
  alias?: Alias;
  aliases: readonly Alias[];
  models: readonly Model[];
  onClose: () => void;
}) {
  const [name, setName] = useState(alias?.alias ?? "");
  const [modelName, setModelName] = useState(
    alias?.modelName ?? (models.find((m) => m.installed && m.exposed) ?? models[0])?.name ?? "",
  );
  const [touched, setTouched] = useState(false);
  const save = useAliasMutation(modelsApi.setAlias);
  const problem = alias === undefined ? aliasProblem(name, aliases) : undefined;

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (problem === undefined) save.mutate({ alias: name, modelName }, { onSuccess: onClose });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{alias === undefined ? "New alias" : `Edit ${alias.alias}`}</DialogTitle>
          <DialogDescription>
            A name that stays the same when you change the model behind it.
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          {alias === undefined ? (
            <Field
              id="alias-name"
              label="Alias"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="chat-default"
              error={touched ? problem : undefined}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          ) : null}
          <FormField id="alias-model" label="Model">
            <NativeSelect
              id="alias-model"
              value={modelName}
              onChange={(e) => {
                setModelName(e.target.value);
              }}
            >
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {`${m.name}${!m.installed ? " (not installed)" : m.exposed ? "" : " (not exposed)"}`}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          {save.isError ? <ErrorMessage>{errorMessage(save.error)}</ErrorMessage> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {alias === undefined ? "Create" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
