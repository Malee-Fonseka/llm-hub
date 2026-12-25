import { useState, type SyntheticEvent } from "react";
import { Field } from "@/components/field";
import { ErrorMessage } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useOpMutation } from "@/hooks/use-model-ops";
import { errorMessage } from "@/lib/api";
import { modelNameError, typedModelName } from "@/lib/model-ops";
import { opsApi } from "@/lib/ops-api";

/** Starts a download; "Activity" on the page shows how far it is. Render it only while it is open. */
export function DownloadDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const pull = useOpMutation(opsApi.pull);
  const name = typedModelName(text);
  const problem = modelNameError(name);

  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (problem === undefined) pull.mutate(name, { onSuccess: onClose });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pull.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Download a model</DialogTitle>
          <DialogDescription>
            Find names in the{" "}
            <a
              href="https://ollama.com/library"
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-4"
            >
              Ollama library
            </a>
            . Models up to about 3 GB fit in your GPU memory. A new model is not exposed until you
            switch it on.
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Field
            id="model-name"
            label="Model name"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="qwen3:1.7b"
            hint="Downloading a model you already have updates it."
            error={touched ? problem : undefined}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
            }}
          />
          {pull.isError ? <ErrorMessage>{errorMessage(pull.error)}</ErrorMessage> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pull.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={pull.isPending}>
              Download
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
