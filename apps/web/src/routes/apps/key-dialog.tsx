import { useState, type SyntheticEvent } from "react";
import { FormField } from "@/components/form-field";
import { ErrorMessage } from "@/components/status";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAppMutation } from "@/hooks/use-serving";
import { errorMessage } from "@/lib/api";
import {
  changedSettings,
  formFor,
  parseKeyForm,
  type KeyForm,
  type KeyFormErrors,
} from "@/lib/key-form";
import { keysApi, type ApiKey, type KeySettings } from "@/lib/serving-api";
import { KeyFields } from "./key-fields";

function CopyField({ id, label, value }: { id: string; label: string; value: string }) {
  const [result, setResult] = useState<"copied" | "failed">();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setResult("copied");
    } catch {
      setResult("failed"); // no permission, or not a secure page
    }
  };
  return (
    <FormField
      id={id}
      label={label}
      error={result === "failed" ? "Copying did not work. Select the text and copy it." : undefined}
    >
      <div className="flex gap-2">
        <Input
          id={id}
          readOnly
          autoComplete="off"
          value={value}
          className="font-mono"
          onFocus={(e) => {
            e.target.select();
          }}
        />
        <Button
          type="button"
          variant="outline"
          aria-label={result === "copied" ? `${label} copied` : `Copy ${label}`}
          onClick={() => void copy()}
        >
          {result === "copied" ? "Copied" : "Copy"}
        </Button>
      </div>
    </FormField>
  );
}

function NewKey({ value, onClose }: { value: string; onClose: () => void }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Save your API key</DialogTitle>
        <DialogDescription>Use it with any OpenAI-compatible client.</DialogDescription>
      </DialogHeader>
      <Alert>
        <AlertDescription>
          This is the only time the key is shown. Copy it now; if you lose it, create a new one.
        </AlertDescription>
      </Alert>
      <CopyField id="new-key" label="API key" value={value} />
      <CopyField id="base-url" label="Base URL" value={`${window.location.origin}/v1`} />
      <DialogFooter>
        <Button onClick={onClose}>I’ve saved this key</Button>
      </DialogFooter>
    </>
  );
}

/** State of the key form. After the first try to send it, mistakes follow what is typed. */
function useKeyForm(apiKey?: ApiKey) {
  const [form, setForm] = useState<KeyForm>(() => formFor(apiKey));
  /** When it was last sent; the time that expiry dates are checked against. */
  const [sentAt, setSentAt] = useState<number>();
  const currentExpiry = apiKey?.expiresAt ?? null;
  const parsed = sentAt === undefined ? undefined : parseKeyForm(form, currentExpiry, sentAt);
  const errors: KeyFormErrors = parsed === undefined || parsed.ok ? {} : parsed.errors;

  return {
    fields: (
      <KeyFields
        form={form}
        errors={errors}
        initialModels={apiKey?.allowedModels ?? []}
        currentExpiry={currentExpiry}
        onChange={(change) => {
          setForm((current) => ({ ...current, ...change }));
        }}
      />
    ),
    submit: (event: SyntheticEvent, send: (settings: KeySettings) => void) => {
      event.preventDefault();
      const now = Date.now();
      setSentAt(now);
      const sent = parseKeyForm(form, currentExpiry, now);
      if (sent.ok) send(sent.settings);
    },
  };
}

/**
 * Creates a key and shows it once. The plaintext lives only in this component's state: not in the
 * query or mutation cache, nor in storage (SECURITY §5). Render it only while it is open, so
 * closing it forgets the key.
 */
export function CreateKeyDialog({ appId, onClose }: { appId: string; onClose: () => void }) {
  const [plaintext, setPlaintext] = useState<string>();
  const { fields, submit } = useKeyForm();
  // Returns nothing on purpose: TanStack Query keeps what a mutation returns.
  const create = useAppMutation(async (settings: KeySettings) => {
    setPlaintext((await keysApi.create(appId, settings)).key);
  });
  // Closing while the answer is on its way would lose a key that was never shown.
  const locked = create.isPending || plaintext !== undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !locked) onClose();
      }}
    >
      <DialogContent>
        {plaintext !== undefined ? (
          <NewKey value={plaintext} onClose={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>New API key</DialogTitle>
              <DialogDescription>You can change these limits later.</DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(event) => {
                submit(event, (settings) => {
                  create.mutate(settings);
                });
              }}
            >
              {fields}
              {create.isError ? <ErrorMessage>{errorMessage(create.error)}</ErrorMessage> : null}
              <DialogFooter>
                <Button type="button" variant="outline" disabled={locked} onClick={onClose}>
                  Cancel
                </Button>
                <Button type="submit" disabled={locked}>
                  Create key
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function EditKeyDialog({ apiKey, onClose }: { apiKey: ApiKey; onClose: () => void }) {
  const { fields, submit } = useKeyForm(apiKey);
  const save = useAppMutation((patch: Partial<KeySettings>) => keysApi.update(apiKey.id, patch));

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit API key</DialogTitle>
          <DialogDescription>Changes apply from the next request.</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            submit(event, (settings) => {
              const patch = changedSettings(apiKey, settings);
              if (Object.keys(patch).length === 0) onClose();
              else save.mutate(patch, { onSuccess: onClose });
            });
          }}
        >
          {fields}
          {save.isError ? <ErrorMessage>{errorMessage(save.error)}</ErrorMessage> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
