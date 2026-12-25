import { Pencil, RotateCcw } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { answerStats, failureText, type LiveAnswer } from "@/lib/chat";
import type { Message } from "@/lib/chat-api";
import { MESSAGE_MAX } from "@/lib/limits";

const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-sm text-muted-foreground">{children}</p>
);

const LeftOut = () => <Note>The oldest messages did not fit, so the model did not see them.</Note>;

function Thinking({ text, label }: { text: string; label: string }) {
  return (
    <details className="rounded-md border px-3 py-1 text-sm text-muted-foreground">
      <summary className="cursor-pointer py-1 select-none">{label}</summary>
      <p className="mt-1 mb-1 break-words whitespace-pre-wrap">{text}</p>
    </details>
  );
}

/** The owner's text, as typed. */
export function QuestionBubble({ children }: { children: string }) {
  return (
    <div className="ml-auto max-w-[85%] rounded-xl bg-muted px-4 py-2 break-words whitespace-pre-wrap">
      {children}
    </div>
  );
}

/** `onEdit` only for the last question. */
export function Question({ text, onEdit }: { text: string; onEdit?: (() => void) | undefined }) {
  return (
    <article aria-label="You" className="flex flex-col gap-1">
      <QuestionBubble>{text}</QuestionBubble>
      <div className="flex justify-end">
        <CopyButton text={text} label="Copy message" />
        {onEdit === undefined ? null : (
          <Button variant="ghost" size="xs" onClick={onEdit}>
            <Pencil /> Edit
          </Button>
        )}
      </div>
    </article>
  );
}

export function EditQuestion({
  text: initial,
  disabled,
  onSave,
  onCancel,
}: {
  text: string;
  disabled: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSave(text);
      }}
    >
      <Textarea
        aria-label="Edit your message"
        autoFocus
        value={text}
        maxLength={MESSAGE_MAX}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      <Note>The answer below it will be replaced.</Note>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={disabled || text.trim() === ""}>
          Save and ask again
        </Button>
      </div>
    </form>
  );
}

function Regenerate({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="xs" onClick={onClick}>
      <RotateCcw /> {label}
    </Button>
  );
}

/** A stored answer. `onRegenerate` only for the last one. */
export const Answer = memo(function Answer({
  message,
  onRegenerate,
}: {
  message: Message;
  onRegenerate?: (() => void) | undefined;
}) {
  const { content, reasoning, status, truncated } = message;
  const empty = content.trim() === "";
  return (
    <article aria-label="Answer" className="flex flex-col gap-2">
      {reasoning === null ? null : <Thinking text={reasoning} label="Thinking" />}
      {empty ? null : <Markdown>{content}</Markdown>}
      {status === "error" ? (
        <Note>{`The answer failed. ${failureText(message.stats?.errorCode)}`}</Note>
      ) : status === "cancelled" ? (
        <Note>Stopped.</Note>
      ) : empty ? (
        <Note>The model gave no answer.</Note>
      ) : null}
      {truncated ? <LeftOut /> : null}
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        {empty ? null : <CopyButton text={content} label="Copy answer" />}
        {onRegenerate === undefined ? null : (
          <Regenerate
            label={status === "complete" ? "Regenerate" : "Try again"}
            onClick={onRegenerate}
          />
        )}
        <span className="ml-1">{answerStats(message)}</span>
      </div>
    </article>
  );
});

/** Under a question that never got an answer. */
export function NoAnswer({ onRetry }: { onRetry: (() => void) | undefined }) {
  return (
    <div className="flex items-center gap-2">
      <Note>No answer yet.</Note>
      {onRetry === undefined ? null : <Regenerate label="Try again" onClick={onRetry} />}
    </div>
  );
}

const SLOW_MS = 4_000;

/** Until the first word. */
function Waiting({ started }: { started: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => {
      setSlow(true);
    }, SLOW_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [started]);
  return (
    <p role="status" className="animate-pulse text-sm text-muted-foreground">
      {!started
        ? "Waiting for your PC…"
        : slow
          ? "Loading the model. This can take a minute or more…"
          : "Starting…"}
    </p>
  );
}

/** The answer while the model writes it. */
export function LiveMessage({ live, busy }: { live: LiveAnswer; busy: boolean }) {
  const { content, reasoning } = live;
  return (
    <article aria-label="Answer" aria-busy={busy} className="flex flex-col gap-2">
      {reasoning === "" ? null : (
        <Thinking text={reasoning} label={busy && content === "" ? "Thinking…" : "Thinking"} />
      )}
      {content === "" ? null : <Markdown finished={!busy}>{content}</Markdown>}
      {busy && content === "" && reasoning === "" ? (
        <Waiting started={live.messageId !== undefined} />
      ) : null}
      {live.truncated ? <LeftOut /> : null}
    </article>
  );
}
