import { NativeSelect } from "@/components/ui/native-select";

export function PeriodSelect({
  label,
  periods,
  value,
  onChange,
}: {
  label: string;
  periods: readonly { readonly days: number; readonly label: string }[];
  value: number;
  onChange: (days: number) => void;
}) {
  return (
    <NativeSelect
      aria-label={label}
      className="w-auto"
      value={value}
      onChange={(event) => {
        onChange(Number(event.target.value));
      }}
    >
      {periods.map((period) => (
        <option key={period.days} value={period.days}>
          {period.label}
        </option>
      ))}
    </NativeSelect>
  );
}
