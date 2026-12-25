// Where the keyboard focus goes when the element that had it is gone. Without this it falls back to
// the whole page, and the next Tab starts at the very top.

/** The main part of the page (`Main`). */
export const CONTENT_ID = "content";

const isLost = () => document.activeElement === null || document.activeElement === document.body;

export function focusContent(): void {
  document.getElementById(CONTENT_ID)?.focus({ preventScroll: true });
}

/** Never takes the focus from an element that has it, such as a field somebody types in. */
export function focusContentIfLost(): void {
  if (isLost()) focusContent();
}

/** What opened a dialog that is about to open. A menu closes, so then it is the menu's button. */
export function currentOpener(): Element | null {
  const active = document.activeElement;
  const menuButton = active?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
  return menuButton == null ? active : document.getElementById(menuButton);
}

/** After a dialog has closed. `opener` may be gone by now, like the button of a deleted row. */
export function returnFocus(opener: Element | null): void {
  if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  if (!isLost()) return;
  // Perhaps the dialog was opened from another one, which is still open.
  const dialog = [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].at(-1);
  if (dialog === undefined) focusContent();
  else dialog.focus();
}
