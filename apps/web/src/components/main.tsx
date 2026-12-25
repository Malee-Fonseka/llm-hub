import { cn } from "cn";
import type { ReactNode } from "react";
import { CONTENT_ID } from "@/lib/focus";

/** The main part of a page. It can take the focus, but Tab does not stop at it. */
export function Main({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <main id={CONTENT_ID} tabIndex={-1} className={cn("outline-none", className)}>
      {children}
    </main>
  );
}
