import type { ComponentProps } from "react";
import { NativeSelect } from "@/components/ui/native-select";
import type { ModelOption } from "@/lib/chat";
import type { Preset } from "@/lib/presets-api";

type SelectProps = Omit<ComponentProps<typeof NativeSelect>, "value" | "onChange" | "children">;

export function ModelPicker({
  value,
  options,
  onChange,
  ...select
}: {
  value: string | undefined;
  options: readonly ModelOption[];
  onChange: (value: string) => void;
} & SelectProps) {
  const known = options.some((o) => o.value === value);
  return (
    <NativeSelect
      {...select}
      value={value ?? ""}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    >
      {known ? null : (
        <option value={value ?? ""} disabled>
          {value === undefined || value === "" ? "No model" : `${value} (not available)`}
        </option>
      )}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </NativeSelect>
  );
}

/** `presets` is undefined while they are not loaded. */
export function PresetPicker({
  value,
  presets,
  onChange,
  ...select
}: {
  value: string | null;
  presets: readonly Preset[] | undefined;
  onChange: (preset: Preset | null) => void;
} & SelectProps) {
  const known = value === null || presets?.some((p) => p.id === value);
  return (
    <NativeSelect
      {...select}
      value={value ?? ""}
      onChange={(event) => {
        onChange(presets?.find((p) => p.id === event.target.value) ?? null);
      }}
    >
      <option value="">No preset</option>
      {known ? null : (
        <option value={value} disabled>
          {presets === undefined ? "…" : "Unknown preset"}
        </option>
      )}
      {presets?.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </NativeSelect>
  );
}
