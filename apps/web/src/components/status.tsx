import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export function Loading() {
  return (
    <p className="p-10 text-center text-sm text-muted-foreground" aria-busy="true">
      Loading…
    </p>
  );
}

export function ErrorMessage({ children }: { children: string }) {
  return (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function SuccessMessage({ children }: { children: string }) {
  return (
    <Alert role="status">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

/** A list with nothing in it, and what to do about that. */
export function EmptyState({ children }: { children: string }) {
  return (
    <p className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
      {children}
    </p>
  );
}

/** Something could not be loaded (the user: for another reason than "logged out"). */
export function LoadFailed({
  onRetry,
  message = "The server could not be reached.",
}: {
  onRetry: () => void;
  message?: string;
}) {
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-4 p-10">
      <ErrorMessage>{message}</ErrorMessage>
      <Button variant="outline" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
