import { NAME_MAX, SYSTEM_PROMPT_MAX } from "@/lib/limits";
import { numberText, optionalDecimal, wholeNumber } from "@/lib/model-form";
import type { Preset, PresetFields } from "@/lib/presets-api";

// The rules of the preset form. Pure. An empty field leaves that setting to the model.

export interface AnswerSettings {
  readonly systemPrompt: string;
  readonly temperature: string;
  readonly topP: string;
  readonly maxTokens: string;
  readonly think: "" | "on" | "off";
}
export type AnswerSettingsErrors = Partial<Record<keyof AnswerSettings, string>>;

export interface PresetForm extends AnswerSettings {
  readonly name: string;
  readonly model: string;
}
export type PresetFormErrors = Partial<Record<keyof PresetForm, string>>;

type Parsed<T, E> =
  { readonly ok: true; readonly fields: T } | { readonly ok: false; readonly errors: E };

/** Without a preset: everything as the model. */
function answerSettingsFor(preset: Preset | undefined): AnswerSettings {
  const { temperature, top_p: topP, max_tokens: maxTokens, think } = preset?.params ?? {};
  return {
    systemPrompt: preset?.systemPrompt ?? "",
    temperature: numberText(temperature),
    topP: numberText(topP),
    maxTokens: numberText(maxTokens),
    think: think === undefined ? "" : think ? "on" : "off",
  };
}

/** `model` is what a new preset starts with. */
export const presetFormFor = (preset: Preset | undefined, model: string): PresetForm => ({
  name: preset?.name ?? "",
  model: preset?.model ?? model,
  ...answerSettingsFor(preset),
});

function parseAnswerSettings(
  form: AnswerSettings,
): Parsed<Pick<PresetFields, "systemPrompt" | "params">, AnswerSettingsErrors> {
  const errors: AnswerSettingsErrors = {};
  const systemPrompt = form.systemPrompt.trim();
  if (systemPrompt.length > SYSTEM_PROMPT_MAX) {
    errors.systemPrompt = `Use at most ${SYSTEM_PROMPT_MAX.toLocaleString()} characters.`;
  }
  const temperature = optionalDecimal(form.temperature, 2);
  if (Number.isNaN(temperature)) errors.temperature = "Enter a number from 0 to 2.";
  const topP = optionalDecimal(form.topP, 1);
  if (Number.isNaN(topP)) errors.topP = "Enter a number from 0 to 1.";
  const maxTokens = wholeNumber(form.maxTokens);
  if (form.maxTokens.trim() !== "" && (maxTokens === undefined || maxTokens < 1)) {
    errors.maxTokens = "Enter a whole number from 1.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    fields: {
      systemPrompt: systemPrompt === "" ? null : systemPrompt,
      params: {
        ...(temperature === undefined ? {} : { temperature }),
        ...(topP === undefined ? {} : { top_p: topP }),
        ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
        ...(form.think === "" ? {} : { think: form.think === "on" }),
      },
    },
  };
}

export function parsePresetForm(form: PresetForm): Parsed<PresetFields, PresetFormErrors> {
  const settings = parseAnswerSettings(form);
  const errors: PresetFormErrors = settings.ok ? {} : settings.errors;
  const name = form.name.trim();
  if (name === "") errors.name = "Enter a name.";
  else if (name.length > NAME_MAX) errors.name = `Use at most ${String(NAME_MAX)} characters.`;
  if (form.model === "") errors.model = "Choose a model.";
  if (!settings.ok || Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, fields: { name, model: form.model, ...settings.fields } };
}
