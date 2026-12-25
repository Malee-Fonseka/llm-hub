import { useState } from "react";
import { currentOpener, returnFocus } from "@/lib/focus";

/**
 * For a dialog's `onCloseAutoFocus`: gives the focus back to what opened the dialog. Radix does that
 * only for its own trigger buttons, which our dialogs do not have. The component that calls this
 * must exist only while the dialog is open.
 */
export function useReturnFocus(): (event: Event) => void {
  const [opener] = useState(currentOpener);
  return (event) => {
    event.preventDefault();
    returnFocus(opener);
  };
}
