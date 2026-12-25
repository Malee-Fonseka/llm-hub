import { Main } from "@/components/main";
import { ErrorMessage, LoadFailed } from "@/components/status";
import { Button } from "@/components/ui/button";

/** A page crashed, or its script is gone because a new version was deployed. */
export function RouteError() {
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <ReloadMessage>This page could not be shown. The app may have been updated.</ReloadMessage>
    </div>
  );
}

/** The same where there is no layout around it: a login page, or the layout itself. */
export function AppError() {
  return (
    <Main className="mx-auto max-w-5xl px-6 py-10">
      <RouteError />
    </Main>
  );
}

/** Nothing can be shown yet, because it is not known who is logged in. */
export function StartFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <Main className="px-4 py-10">
      <h1 className="text-center text-lg font-semibold tracking-tight">llm-hub</h1>
      <LoadFailed onRetry={onRetry} />
    </Main>
  );
}

export function ReloadMessage({ children }: { children: string }) {
  return (
    <div className="flex max-w-md flex-col items-start gap-4">
      <ErrorMessage>{children}</ErrorMessage>
      <Button
        variant="outline"
        onClick={() => {
          window.location.reload();
        }}
      >
        Reload
      </Button>
    </div>
  );
}
