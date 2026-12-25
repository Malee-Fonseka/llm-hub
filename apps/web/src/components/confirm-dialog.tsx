import { AlertDialog } from "radix-ui";
import type { ReactNode } from "react";
import { ErrorMessage } from "@/components/status";
import { Button } from "@/components/ui/button";
import {
  contentClass,
  descriptionClass,
  DialogFooter,
  DialogHeader,
  overlayClass,
  titleClass,
} from "@/components/ui/dialog";
import { useReturnFocus } from "@/hooks/use-return-focus";
import { errorMessage } from "@/lib/api";

/**
 * Asks before something that clients will notice. Render it only while it is open. Focus starts on
 * Cancel; it stays open until the action has worked, so an error is seen.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  pending: boolean;
  error: Error | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const onCloseAutoFocus = useReturnFocus();
  return (
    <AlertDialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={overlayClass} />
        <AlertDialog.Content className={contentClass} onCloseAutoFocus={onCloseAutoFocus}>
          <DialogHeader>
            <AlertDialog.Title className={titleClass}>{title}</AlertDialog.Title>
            <AlertDialog.Description className={descriptionClass}>
              {children}
            </AlertDialog.Description>
          </DialogHeader>
          {error === null ? null : <ErrorMessage>{errorMessage(error)}</ErrorMessage>}
          <DialogFooter>
            <AlertDialog.Cancel asChild>
              <Button variant="outline" disabled={pending}>
                Cancel
              </Button>
            </AlertDialog.Cancel>
            <Button variant="destructive" disabled={pending} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
