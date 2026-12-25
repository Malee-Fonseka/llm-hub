import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

const SHOWN_MS = 2_000;

/** Copies `text` and says for a moment whether that worked. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => {
      setState("idle");
    }, SHOWN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [state]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed"); // the browser refused
    }
  };

  return (
    <Button variant="ghost" size="xs" onClick={() => void copy()} aria-label={label}>
      {state === "copied" ? <Check /> : <Copy />}
      <span role="status">
        {state === "idle" ? "Copy" : state === "copied" ? "Copied" : "Could not copy"}
      </span>
    </Button>
  );
}
