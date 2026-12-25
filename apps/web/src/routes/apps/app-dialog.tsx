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
import { Textarea } from "@/components/ui/textarea";
import { useAppMutation } from "@/hooks/use-serving";
import { errorMessage } from "@/lib/api";
import { nameError } from "@/lib/key-form";
import { DESCRIPTION_MAX } from "@/lib/limits";
import { appsApi, type Application } from "@/lib/serving-api";

/** Creates an application, or edits `app`. Render it only while it is open. */
export function AppDialog({
  app,
  onSaved,
  onClose,
}: {
  app?: Application;
  onSaved: (app: Application) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(app?.name ?? "");
  const [description, setDescription] = useState(app?.description ?? "");
  const [touched, setTouched] = useState(false);
  const save = useAppMutation((body: { name?: string; description?: string | null }) =>
    app === undefined
      ? appsApi.create({ name: name.trim(), description: description.trim() || null })
      : appsApi.update(app.id, body),
  );
  const problem = nameError(name);

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (problem !== undefined) return;
    const next = { name: name.trim(), description: description.trim() || null };
    const body = {
      ...(next.name === app?.name ? {} : { name: next.name }),
      ...(next.description === app?.description ? {} : { description: next.description }),
    };
    if (app !== undefined && Object.keys(body).length === 0) onClose();
    else save.mutate(body, { onSuccess: onSaved });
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
          <DialogTitle>{app === undefined ? "New application" : "Edit application"}</DialogTitle>
          <DialogDescription>
            One script or app that uses your models. Each gets its own API keys.
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Field
            id="app-name"
            label="Name"
            autoComplete="off"
            error={touched ? problem : undefined}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          <FormField id="app-description" label="Description (optional)">
            <Textarea
              id="app-description"
              maxLength={DESCRIPTION_MAX}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
              }}
            />
          </FormField>
          {save.isError ? <ErrorMessage>{errorMessage(save.error)}</ErrorMessage> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {app === undefined ? "Create" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
