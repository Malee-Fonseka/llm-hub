import { Field } from "@/components/field";
import { FormField } from "@/components/form-field";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useAliases, useModels } from "@/hooks/use-serving";
import { formatDate } from "@/lib/format";
import { EXPIRIES, isExpiry, type KeyForm, type KeyFormErrors } from "@/lib/key-form";

interface Choice {
  readonly name: string;
  /** What the name is, or why asking for it does not work at the moment. */
  readonly note?: string;
}

/** Aliases and models to choose from, plus entries the key has that no longer exist. */
function useChoices(selected: readonly string[]) {
  const models = useModels();
  const aliases = useAliases();
  const known: Choice[] = [
    ...(aliases.data ?? []).map((a) => ({ name: a.alias, note: `alias for ${a.modelName}` })),
    ...(models.data?.items ?? []).map((m) =>
      !m.installed
        ? { name: m.name, note: "not installed" }
        : m.exposed
          ? { name: m.name }
          : { name: m.name, note: "not exposed" },
    ),
  ];
  const loaded = models.isSuccess && aliases.isSuccess;
  const gone = selected
    .filter((name) => !known.some((c) => c.name === name))
    .map((name) => (loaded ? { name, note: "no longer exists" } : { name }));
  return {
    choices: [...known, ...gone],
    loading: models.isPending || aliases.isPending,
    failed: models.isError || aliases.isError,
  };
}

function ModelChoices({
  selected,
  initial,
  onChange,
}: {
  selected: readonly string[];
  /** Kept in the list even after unticking, so a slip can be undone. */
  initial: readonly string[];
  onChange: (selected: readonly string[]) => void;
}) {
  const { choices, loading, failed } = useChoices([...new Set([...initial, ...selected])]);
  return (
    <div className="flex max-h-44 flex-col gap-3 overflow-y-auto rounded-md border p-3">
      {choices.map(({ name, note }) => (
        <div key={name} className="flex items-center gap-2">
          <Checkbox
            id={`allow-${name}`}
            checked={selected.includes(name)}
            onCheckedChange={(v) => {
              onChange(v === true ? [...selected, name] : selected.filter((s) => s !== name));
            }}
          />
          <Label htmlFor={`allow-${name}`} className="flex-wrap font-normal">
            {name}{" "}
            {note === undefined ? null : <span className="text-muted-foreground">{note}</span>}
          </Label>
        </div>
      ))}
      {loading ? <p className="text-sm text-muted-foreground">Loading models…</p> : null}
      {failed ? <p className="text-sm text-destructive">The models could not be loaded.</p> : null}
      {!loading && !failed && choices.length === 0 ? (
        <p className="text-sm text-muted-foreground">There are no models yet.</p>
      ) : null}
    </div>
  );
}

export function KeyFields({
  form,
  errors,
  initialModels,
  currentExpiry,
  onChange,
}: {
  form: KeyForm;
  errors: KeyFormErrors;
  initialModels: readonly string[];
  currentExpiry: number | null;
  onChange: (change: Partial<KeyForm>) => void;
}) {
  return (
    <>
      <Field
        id="key-name"
        label="Name"
        autoComplete="off"
        hint="Where the key is used, for example “laptop script”."
        error={errors.name}
        value={form.name}
        onChange={(e) => {
          onChange({ name: e.target.value });
        }}
      />
      <fieldset className="flex min-w-0 flex-col gap-3">
        <legend className="mb-3 text-sm leading-none font-medium">Models</legend>
        <div className="flex items-center gap-2">
          <Checkbox
            id="all-models"
            checked={form.allModels}
            onCheckedChange={(v) => {
              onChange({ allModels: v === true });
            }}
          />
          <Label htmlFor="all-models" className="font-normal">
            All exposed models, also ones added later
          </Label>
        </div>
        {form.allModels ? null : (
          <ModelChoices
            selected={form.models}
            initial={initialModels}
            onChange={(models) => {
              onChange({ models });
            }}
          />
        )}
        {errors.models === undefined ? null : (
          <p role="alert" className="text-sm text-destructive">
            {errors.models}
          </p>
        )}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="key-rpm"
          label="Requests per minute"
          inputMode="numeric"
          autoComplete="off"
          error={errors.rpm}
          value={form.rpm}
          onChange={(e) => {
            onChange({ rpm: e.target.value });
          }}
        />
        <Field
          id="key-quota"
          label="Tokens per month"
          inputMode="numeric"
          autoComplete="off"
          placeholder="Unlimited"
          error={errors.quota}
          value={form.quota}
          onChange={(e) => {
            onChange({ quota: e.target.value });
          }}
        />
      </div>
      <FormField id="key-expiry" label="Expires">
        <NativeSelect
          id="key-expiry"
          value={form.expiry}
          onChange={(e) => {
            if (isExpiry(e.target.value)) onChange({ expiry: e.target.value });
          }}
        >
          {currentExpiry === null ? null : (
            <option value="keep">{`${formatDate(currentExpiry)} (no change)`}</option>
          )}
          {EXPIRIES.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </FormField>
      {form.expiry === "date" ? (
        <Field
          id="key-date"
          label="Last day"
          type="date"
          hint="The key works until the end of this day, your time."
          error={errors.date}
          value={form.date}
          onChange={(e) => {
            onChange({ date: e.target.value });
          }}
        />
      ) : null}
    </>
  );
}
