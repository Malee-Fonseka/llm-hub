import { ConfirmDialog } from "@/components/confirm-dialog";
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
import { opsApi } from "@/lib/ops-api";
import type { Model } from "@/lib/serving-api";

/** Asks before deleting a model from the PC. Render it only while it is open. */
export function DeleteModelDialog({
  model,
  aliases,
  onClose,
}: {
  model: Model;
  /** Aliases that point to the model: the server then refuses to delete it. */
  aliases: readonly string[];
  onClose: () => void;
}) {
  const remove = useOpMutation(opsApi.delete);

  if (aliases.length > 0) {
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{`${model.name} is in use`}</DialogTitle>
            <DialogDescription>
              {`It cannot be deleted while ${aliases.join(" and ")} ${aliases.length === 1 ? "points" : "point"} to it. First change or delete the alias below.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={onClose}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <ConfirmDialog
      title={`Delete ${model.name}?`}
      confirmLabel="Delete"
      pending={remove.isPending}
      error={remove.error}
      onConfirm={() => {
        remove.mutate(model.name, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      {model.exposed
        ? "It is removed from your PC, and clients that ask for it will get errors. Its settings are kept for when you download it again."
        : "It is removed from your PC. Its settings are kept for when you download it again."}
    </ConfirmDialog>
  );
}
