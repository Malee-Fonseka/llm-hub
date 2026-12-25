import { ArrowUp, Square } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatCount } from "@/lib/format";
import { MESSAGE_MAX } from "@/lib/limits";

/** On a touch keyboard Enter starts a new line: it has no Shift+Enter. */
const hasTouchKeyboard = () =>
  "matchMedia" in window && window.matchMedia("(pointer: coarse)").matches;

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  busy,
  notice,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  /** Why nothing can be sent now. */
  notice: string | undefined;
}) {
  const tooLong = value.length - MESSAGE_MAX;
  const ready = !busy && notice === undefined && value.trim() !== "" && tooLong <= 0;

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // `isComposing`: Enter chooses a word in an input method.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    if (hasTouchKeyboard()) return;
    event.preventDefault();
    if (ready) onSend();
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSend();
      }}
    >
      {notice === undefined ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {tooLong > 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {`${formatCount(tooLong)} characters too long.`}
        </p>
      ) : null}
      <div className="flex items-end gap-2">
        <Textarea
          aria-label="Message"
          placeholder="Write a message"
          className="max-h-60 min-h-11 bg-background"
          rows={1}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          onKeyDown={onKeyDown}
        />
        {busy ? (
          <Button type="button" size="icon-lg" aria-label="Stop" onClick={onStop}>
            <Square />
          </Button>
        ) : (
          <Button type="submit" size="icon-lg" aria-label="Send" disabled={!ready}>
            <ArrowUp />
          </Button>
        )}
      </div>
    </form>
  );
}
