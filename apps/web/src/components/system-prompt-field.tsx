import { FormField } from "@/components/form-field";
import { Textarea } from "@/components/ui/textarea";

export function SystemPromptField({
  id,
  hint,
  value,
  error,
  onChange,
}: {
  id: string;
  hint: string;
  value: string;
  error: string | undefined;
  onChange: (value: string) => void;
}) {
  return (
    <FormField id={id} label="System prompt (optional)" error={error}>
      <Textarea
        id={id}
        className="max-h-60"
        aria-invalid={error !== undefined}
        aria-describedby={`${id}-hint`}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {hint}
      </p>
    </FormField>
  );
}
