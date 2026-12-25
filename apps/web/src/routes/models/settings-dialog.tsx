import { useState, type SyntheticEvent } from "react";
import { Field } from "@/components/field";
import { ErrorMessage } from "@/components/status";
import { SystemPromptField } from "@/components/system-prompt-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useUpdateModel } from "@/hooks/use-serving";
import { errorMessage } from "@/lib/api";
import {
  canThink,
  isLongContext,
  modelFormFor,
  parseModelForm,
  type ModelForm,
  type ModelFormErrors,
} from "@/lib/model-form";
import type { Model } from "@/lib/serving-api";

/** Changes the owner's settings of a model. Render it only while it is open. */
export function ModelSettingsDialog({ model, onClose }: { model: Model; onClose: () => void }) {
  const [form, setForm] = useState<ModelForm>(() => modelFormFor(model));
  /** After the first try to save, mistakes follow what is typed. */
  const [sent, setSent] = useState(false);
  const update = useUpdateModel();
  const parsed = parseModelForm(form, model);
  const errors: ModelFormErrors = !sent || parsed.ok ? {} : parsed.errors;

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setSent(true);
    if (!parsed.ok) return;
    if (Object.keys(parsed.changes).length === 0) onClose();
    else update.mutate({ name: model.name, settings: parsed.changes }, { onSuccess: onClose });
  };
  const text = (key: Exclude<keyof ModelForm, "think">) => ({
    id: `model-${key}`,
    autoComplete: "off",
    value: form[key],
    error: errors[key],
    onChange: (event: { target: { value: string } }) => {
      setForm((current) => ({ ...current, [key]: event.target.value }));
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !update.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="break-all">{`Settings for ${model.name}`}</DialogTitle>
          <DialogDescription>They apply from the next request.</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
          <Field
            {...text("displayName")}
            label="Display name (optional)"
            hint="Shown in the dashboard. Clients still use the model's name."
          />
          <Field
            {...text("contextLength")}
            label="Context length (tokens)"
            inputMode="numeric"
            hint={
              isLongContext(form.contextLength)
                ? "A long context needs more GPU memory. When it does not fit, the model gets much slower."
                : contextHint(model)
            }
          />
          <Field
            {...text("maxOutputTokens")}
            label="Longest answer (tokens)"
            inputMode="numeric"
            hint="A request that asks for more gets this much."
          />
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-2 text-sm text-muted-foreground">
              For requests that do not set their own. Empty: the model’s own default.
            </legend>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field {...text("temperature")} label="Temperature" inputMode="decimal" />
              <Field {...text("topP")} label="Top P" inputMode="decimal" />
              <Field {...text("seed")} label="Seed" />
            </div>
          </fieldset>
          {canThink(model) ? (
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Checkbox
                  id="model-think"
                  checked={form.think}
                  onCheckedChange={(v) => {
                    setForm((current) => ({ ...current, think: v === true }));
                  }}
                />
                <Label htmlFor="model-think">Think before answering</Label>
              </div>
              <p className="text-sm text-muted-foreground">
                Better answers, but slower. The thinking counts towards the longest answer.
              </p>
            </div>
          ) : null}
          <SystemPromptField
            id="model-systemPrompt"
            hint="For your chats, unless their preset has one. API clients send their own."
            value={form.systemPrompt}
            error={errors.systemPrompt}
            onChange={(systemPrompt) => {
              setForm((current) => ({ ...current, systemPrompt }));
            }}
          />
          {update.isError ? <ErrorMessage>{errorMessage(update.error)}</ErrorMessage> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={update.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={update.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function contextHint({ maxContextLength }: Model): string {
  const start = "How much text the model can consider at once, with its answer.";
  return maxContextLength === null
    ? start
    : `${start} This model can handle ${maxContextLength.toLocaleString()}.`;
}
