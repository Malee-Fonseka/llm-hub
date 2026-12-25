import { useState, type SyntheticEvent } from "react";
import { AnswerSettingsFields } from "@/components/answer-settings";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Field } from "@/components/field";
import { FormField } from "@/components/form-field";
import { ModelPicker } from "@/components/pickers";
import { EmptyState, ErrorMessage, LoadFailed, Loading } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDeletePreset, usePresets, useSavePreset } from "@/hooks/use-presets";
import { errorMessage } from "@/lib/api";
import type { ModelOption } from "@/lib/chat";
import {
  parsePresetForm,
  presetFormFor,
  type PresetForm,
  type PresetFormErrors,
} from "@/lib/preset-form";
import type { Preset } from "@/lib/presets-api";

/** Creates, changes and deletes presets. Render it only while it is open. */
export function PresetsDialog({
  options,
  model,
  onClose,
}: {
  options: readonly ModelOption[];
  /** The chat's model: what a new preset starts with. */
  model: string | undefined;
  onClose: () => void;
}) {
  const [form, setForm] = useState<{ preset: Preset | undefined }>();
  const [deleting, setDeleting] = useState<Preset>();
  const showList = () => {
    setForm(undefined);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        {form === undefined ? (
          <PresetList
            onEdit={(preset) => {
              setForm({ preset });
            }}
            onDelete={setDeleting}
          />
        ) : (
          <EditPreset preset={form.preset} options={options} model={model} onClose={showList} />
        )}
        {deleting === undefined ? null : (
          <DeletePreset
            preset={deleting}
            onClose={() => {
              setDeleting(undefined);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PresetList({
  onEdit,
  onDelete,
}: {
  onEdit: (preset: Preset | undefined) => void;
  onDelete: (preset: Preset) => void;
}) {
  const presets = usePresets();
  return (
    <>
      <DialogHeader>
        <DialogTitle>Presets</DialogTitle>
        <DialogDescription>
          A model with its instructions and settings, to use in your chats.
        </DialogDescription>
      </DialogHeader>
      {presets.isPending ? (
        <Loading />
      ) : presets.isError ? (
        <LoadFailed message={errorMessage(presets.error)} onRetry={() => void presets.refetch()} />
      ) : presets.data.length === 0 ? (
        <EmptyState>You have no presets yet.</EmptyState>
      ) : (
        <ul className="divide-y rounded-lg border">
          {presets.data.map((preset) => (
            <li key={preset.id} className="flex items-center gap-2 p-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{preset.name}</p>
                <p className="truncate text-sm text-muted-foreground">{preset.model}</p>
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Edit ${preset.name}`}
                onClick={() => {
                  onEdit(preset);
                }}
              >
                Edit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Delete ${preset.name}`}
                onClick={() => {
                  onDelete(preset);
                }}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      <DialogFooter>
        <Button
          onClick={() => {
            onEdit(undefined);
          }}
        >
          New preset
        </Button>
      </DialogFooter>
    </>
  );
}

function EditPreset({
  preset,
  options,
  model,
  onClose,
}: {
  preset: Preset | undefined;
  options: readonly ModelOption[];
  model: string | undefined;
  onClose: () => void;
}) {
  const [form, setForm] = useState<PresetForm>(() => presetFormFor(preset, model ?? ""));
  /** After the first try to save, mistakes follow what is typed. */
  const [sent, setSent] = useState(false);
  const save = useSavePreset();
  const parsed = parsePresetForm(form);
  const errors: PresetFormErrors = !sent || parsed.ok ? {} : parsed.errors;

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setSent(true);
    if (parsed.ok) save.mutate({ id: preset?.id, fields: parsed.fields }, { onSuccess: onClose });
  };
  const change = (changes: Partial<PresetForm>) => {
    setForm((current) => ({ ...current, ...changes }));
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">
          {preset === undefined ? "New preset" : `Edit ${preset.name}`}
        </DialogTitle>
        <DialogDescription>
          Chats that use it follow a change from their next answer on.
        </DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
        <Field
          id="preset-name"
          label="Name"
          autoComplete="off"
          value={form.name}
          error={errors.name}
          onChange={(event) => {
            change({ name: event.target.value });
          }}
        />
        <FormField id="preset-model" label="Model" error={errors.model}>
          <ModelPicker
            id="preset-model"
            value={form.model}
            options={options}
            onChange={(value) => {
              change({ model: value });
            }}
          />
        </FormField>
        <AnswerSettingsFields id="preset" settings={form} errors={errors} onChange={change} />
        {save.isError ? <ErrorMessage>{errorMessage(save.error)}</ErrorMessage> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={save.isPending}>
            {preset === undefined ? "Create" : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function DeletePreset({ preset, onClose }: { preset: Preset; onClose: () => void }) {
  const remove = useDeletePreset();
  return (
    <ConfirmDialog
      title={`Delete “${preset.name}”?`}
      confirmLabel="Delete"
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => {
        remove.mutate(preset.id, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      Chats that use it are kept, and get the settings of their model.
    </ConfirmDialog>
  );
}
