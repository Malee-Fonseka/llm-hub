import { Field } from "@/components/field";
import { FormField } from "@/components/form-field";
import { SystemPromptField } from "@/components/system-prompt-field";
import { NativeSelect } from "@/components/ui/native-select";
import type { AnswerSettings, AnswerSettingsErrors } from "@/lib/preset-form";

/** Instructions and settings of an answer, for a preset. */
export function AnswerSettingsFields({
  id,
  settings,
  errors,
  onChange,
}: {
  /** The start of every field's id. */
  id: string;
  settings: AnswerSettings;
  errors: AnswerSettingsErrors;
  onChange: (changes: Partial<AnswerSettings>) => void;
}) {
  const text = (key: "temperature" | "topP" | "maxTokens") => ({
    id: `${id}-${key}`,
    autoComplete: "off",
    value: settings[key],
    error: errors[key],
    onChange: (event: { target: { value: string } }) => {
      onChange({ [key]: event.target.value });
    },
  });
  return (
    <>
      <SystemPromptField
        id={`${id}-systemPrompt`}
        hint="What the model should know or do in every answer."
        value={settings.systemPrompt}
        error={errors.systemPrompt}
        onChange={(systemPrompt) => {
          onChange({ systemPrompt });
        }}
      />
      <fieldset className="flex flex-col gap-4">
        <legend className="mb-2 text-sm text-muted-foreground">Empty: as the model.</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field {...text("temperature")} label="Temperature" inputMode="decimal" />
          <Field {...text("topP")} label="Top P" inputMode="decimal" />
          <Field {...text("maxTokens")} label="Longest answer" inputMode="numeric" />
        </div>
        <FormField id={`${id}-think`} label="Think before answering">
          <NativeSelect
            id={`${id}-think`}
            value={settings.think}
            onChange={(event) => {
              const { value } = event.target;
              onChange({ think: value === "on" || value === "off" ? value : "" });
            }}
          >
            <option value="">As the model</option>
            <option value="on">Yes, if the model can</option>
            <option value="off">No</option>
          </NativeSelect>
        </FormField>
      </fieldset>
    </>
  );
}
