import { CONTEXT_MAX, CONTEXT_MIN, NAME_MAX, SYSTEM_PROMPT_MAX } from "@/lib/limits";
import type { Model, ModelSettings } from "@/lib/serving-api";

// The rules of the model settings form. Pure.

export interface ModelForm {
  readonly displayName: string;
  readonly contextLength: string;
  readonly maxOutputTokens: string;
  /** Empty: the engine's own default, also for `topP` and `seed`. */
  readonly temperature: string;
  readonly topP: string;
  readonly seed: string;
  readonly think: boolean;
  readonly systemPrompt: string;
}

export type ModelFormErrors = Partial<Record<Exclude<keyof ModelForm, "think">, string>>;

/** False only when the PC says what the model can do, and thinking is not part of it. */
export const canThink = ({ capabilities }: Model): boolean =>
  capabilities?.includes("thinking") ?? true;

export const numberText = (value: number | undefined): string =>
  value === undefined ? "" : String(value);

export function modelFormFor(model: Model): ModelForm {
  const { temperature, top_p: topP, seed, think } = model.defaultParams;
  return {
    displayName: model.displayName ?? "",
    contextLength: String(model.contextLength),
    maxOutputTokens: String(model.maxOutputTokens),
    temperature: numberText(temperature),
    topP: numberText(topP),
    seed: numberText(seed),
    // The server refuses it for a model that cannot, and the form does not show it then.
    think: think === true && canThink(model),
    systemPrompt: model.systemPrompt ?? "",
  };
}

/** A longer context than this rarely fits in a small GPU together with the model. */
const LONG_CONTEXT = 8_192;

export const isLongContext = (contextLength: string): boolean =>
  Number(contextLength) > LONG_CONTEXT;

export const wholeNumber = (text: string): number | undefined =>
  /^\d{1,9}$/.test(text.trim()) ? Number(text) : undefined;

/** `undefined` for an empty field, NaN for something that is not a number from 0 to `max`. */
export function optionalDecimal(text: string, max: number): number | undefined {
  const typed = text.trim().replace(",", ".");
  if (typed === "") return undefined;
  const value = /^\d+(\.\d+)?$/.test(typed) ? Number(typed) : NaN;
  return value <= max ? value : NaN;
}

function optionalSeed(text: string): number | undefined {
  const typed = text.trim();
  if (typed === "") return undefined;
  const value = /^-?\d+$/.test(typed) ? Number(typed) : NaN;
  return Number.isSafeInteger(value) ? value : NaN;
}

type Params = Model["defaultParams"];

const sameParams = (a: Params, b: Params): boolean =>
  a.temperature === b.temperature &&
  a.top_p === b.top_p &&
  a.seed === b.seed &&
  a.think === b.think;

export type ParsedModelForm =
  | { readonly ok: true; readonly changes: ModelSettings }
  | { readonly ok: false; readonly errors: ModelFormErrors };

/** The settings that differ from the model's, for `PATCH`. */
export function parseModelForm(form: ModelForm, model: Model): ParsedModelForm {
  const errors: ModelFormErrors = {};

  const displayName = form.displayName.trim();
  if (displayName.length > NAME_MAX) {
    errors.displayName = `Use at most ${String(NAME_MAX)} characters.`;
  }
  const systemPrompt = form.systemPrompt.trim();
  if (systemPrompt.length > SYSTEM_PROMPT_MAX) {
    errors.systemPrompt = `Use at most ${SYSTEM_PROMPT_MAX.toLocaleString()} characters.`;
  }

  const contextLength = wholeNumber(form.contextLength);
  // The stored value may be over the model's own limit (the default is for every model). It is only
  // checked when it changes, like on the server.
  const contextMax =
    contextLength === model.contextLength
      ? CONTEXT_MAX
      : Math.min(CONTEXT_MAX, model.maxContextLength ?? CONTEXT_MAX);
  if (contextLength === undefined || contextLength < CONTEXT_MIN || contextLength > contextMax) {
    errors.contextLength = `Enter a whole number from ${CONTEXT_MIN.toLocaleString()} to ${contextMax.toLocaleString()}.`;
  }
  const maxOutputTokens = wholeNumber(form.maxOutputTokens);
  if (maxOutputTokens === undefined || maxOutputTokens < 1) {
    errors.maxOutputTokens = "Enter a whole number from 1.";
  } else if (
    contextLength !== undefined &&
    errors.contextLength === undefined &&
    maxOutputTokens > contextLength
  ) {
    errors.maxOutputTokens = "This cannot be more than the context length.";
  }

  const temperature = optionalDecimal(form.temperature, 2);
  if (Number.isNaN(temperature)) errors.temperature = "Enter a number from 0 to 2.";
  const topP = optionalDecimal(form.topP, 1);
  if (Number.isNaN(topP)) errors.topP = "Enter a number from 0 to 1.";
  const seed = optionalSeed(form.seed);
  if (Number.isNaN(seed)) errors.seed = "Enter a whole number.";

  if (
    Object.keys(errors).length > 0 ||
    contextLength === undefined ||
    maxOutputTokens === undefined
  ) {
    return { ok: false, errors };
  }

  const before = model.defaultParams;
  // Not set means off too: leave it as it is stored, so that nothing looks changed.
  const think = form.think ? true : before.think === true ? undefined : before.think;
  const params: Params = {
    ...(temperature === undefined ? {} : { temperature }),
    ...(topP === undefined ? {} : { top_p: topP }),
    ...(seed === undefined ? {} : { seed }),
    ...(think === undefined ? {} : { think }),
  };
  return {
    ok: true,
    changes: {
      ...(displayName === (model.displayName ?? "")
        ? {}
        : { displayName: displayName === "" ? null : displayName }),
      ...(contextLength === model.contextLength ? {} : { contextLength }),
      ...(maxOutputTokens === model.maxOutputTokens ? {} : { maxOutputTokens }),
      ...(sameParams(params, before) ? {} : { defaultParams: params }),
      ...(systemPrompt === (model.systemPrompt ?? "")
        ? {}
        : { systemPrompt: systemPrompt === "" ? null : systemPrompt }),
    },
  };
}
