import { ALLOWLIST_MAX, NAME_MAX, QUOTA_MAX, RPM_DEFAULT, RPM_MAX } from "@/lib/limits";
import type { ApiKey, KeySettings } from "@/lib/serving-api";

// The rules of the application and key forms. Pure.

/** The choices for "Expires"; numbers are days from now. */
export const EXPIRIES = [
  ["never", "Never"],
  ["30", "In 30 days"],
  ["90", "In 90 days"],
  ["365", "In 1 year"],
  ["date", "On a date…"],
] as const;

/** `keep` is the key's current expiry, offered only when it has one. */
export type Expiry = "keep" | (typeof EXPIRIES)[number][0];

export const isExpiry = (value: string): value is Expiry =>
  value === "keep" || EXPIRIES.some(([choice]) => choice === value);

export interface KeyForm {
  readonly name: string;
  readonly allModels: boolean;
  readonly models: readonly string[];
  readonly rpm: string;
  /** Empty: no quota. */
  readonly quota: string;
  readonly expiry: Expiry;
  /** `YYYY-MM-DD`, for `expiry: "date"`. */
  readonly date: string;
}

export type KeyFormErrors = Partial<Record<"name" | "models" | "rpm" | "quota" | "date", string>>;

export function formFor(key?: ApiKey): KeyForm {
  return {
    name: key?.name ?? "",
    allModels: (key?.allowedModels ?? null) === null,
    models: key?.allowedModels ?? [],
    rpm: String(key?.rpmLimit ?? RPM_DEFAULT),
    quota: key?.monthlyTokenQuota == null ? "" : String(key.monthlyTokenQuota),
    expiry: key?.expiresAt == null ? "never" : "keep",
    date: "",
  };
}

export function nameError(name: string): string | undefined {
  const length = name.trim().length;
  if (length === 0) return "Enter a name.";
  return length > NAME_MAX ? `Use at most ${String(NAME_MAX)} characters.` : undefined;
}

/** A whole number from 1 to `max`, typed with digits only. */
function wholeNumber(text: string, max: number): number | undefined {
  const value = /^\d+$/.test(text.trim()) ? Number(text) : NaN;
  return value >= 1 && value <= max ? value : undefined;
}

/** The last moment of a local calendar day, or undefined for something that is not a date. */
export function endOfDay(date: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const end = new Date(year, month - 1, day, 23, 59, 59, 999);
  return end.getMonth() === month - 1 && end.getDate() === day ? end.getTime() : undefined;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Undefined when the chosen date is missing or over. */
export function expiresAt(
  form: Pick<KeyForm, "expiry" | "date">,
  current: number | null,
  now: number,
): number | null | undefined {
  switch (form.expiry) {
    case "keep":
      return current;
    case "never":
      return null;
    case "date": {
      const end = endOfDay(form.date);
      return end !== undefined && end > now ? end : undefined;
    }
    default:
      return now + Number(form.expiry) * DAY_MS;
  }
}

export type ParsedKeyForm =
  | { readonly ok: true; readonly settings: KeySettings }
  | { readonly ok: false; readonly errors: KeyFormErrors };

export function parseKeyForm(form: KeyForm, current: number | null, now: number): ParsedKeyForm {
  const errors: KeyFormErrors = {};
  const name = nameError(form.name);
  if (name !== undefined) errors.name = name;
  if (!form.allModels && form.models.length === 0) {
    errors.models = "Choose at least one, or allow all exposed models.";
  } else if (!form.allModels && form.models.length > ALLOWLIST_MAX) {
    errors.models = `Choose at most ${String(ALLOWLIST_MAX)}.`;
  }
  const rpmLimit = wholeNumber(form.rpm, RPM_MAX);
  if (rpmLimit === undefined) errors.rpm = `Enter a whole number from 1 to ${String(RPM_MAX)}.`;
  const monthlyTokenQuota = form.quota.trim() === "" ? null : wholeNumber(form.quota, QUOTA_MAX);
  if (monthlyTokenQuota === undefined) {
    errors.quota = "Enter a whole number from 1 to 1,000,000,000, or leave it empty.";
  }
  const expiry = expiresAt(form, current, now);
  if (expiry === undefined) errors.date = "Choose today or a later day.";
  if (
    Object.keys(errors).length > 0 ||
    rpmLimit === undefined ||
    monthlyTokenQuota === undefined ||
    expiry === undefined
  ) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    settings: {
      name: form.name.trim(),
      allowedModels: form.allModels ? null : [...form.models],
      rpmLimit,
      monthlyTokenQuota,
      expiresAt: expiry,
    },
  };
}

const sameModels = (a: readonly string[] | null, b: readonly string[] | null): boolean =>
  a === null || b === null ? a === b : a.length === b.length && a.every((m) => b.includes(m));

/** Only the settings that differ from the key's, for `PATCH`. */
export function changedSettings(key: ApiKey, next: KeySettings): Partial<KeySettings> {
  return {
    ...(next.name === key.name ? {} : { name: next.name }),
    ...(sameModels(key.allowedModels, next.allowedModels)
      ? {}
      : { allowedModels: next.allowedModels }),
    ...(next.rpmLimit === key.rpmLimit ? {} : { rpmLimit: next.rpmLimit }),
    ...(next.monthlyTokenQuota === key.monthlyTokenQuota
      ? {}
      : { monthlyTokenQuota: next.monthlyTokenQuota }),
    ...(next.expiresAt === key.expiresAt ? {} : { expiresAt: next.expiresAt }),
  };
}
