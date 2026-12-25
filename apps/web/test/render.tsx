import { QueryClientProvider } from "@tanstack/react-query";
import { configure, render } from "@testing-library/react";
import { RouterProvider, createMemoryRouter, type RouteObject } from "react-router";
import { vi } from "vitest";
import { createQueryClient } from "@/lib/query-client";
import { routes } from "@/router";

// One second, the default wait of `findBy…` and `waitFor`, is short for a busy machine.
configure({ asyncUtilTimeout: 4_000 });

// Pages are loaded on demand. In a fresh copy the first import can take many seconds, so it happens here, before the
// tests and their time limits. A page that cannot be loaded fails in the test that opens it (error-pages.test.tsx).
async function loadPages(table: readonly RouteObject[]): Promise<void> {
  await Promise.allSettled(
    table.map(async ({ lazy, children }) => {
      if (typeof lazy === "function") await lazy();
      if (children) await loadPages(children);
    }),
  );
}
await Promise.all([loadPages(routes), import("@/routes/dashboard/usage-chart")]);

/** jsdom has none; Radix measures checkboxes that are inside a form. */
export class FakeResizeObserver {
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
}

/** Renders the real route table at `path`, with the app's QueryClient setup (no retries). */
export function renderAt(path: string) {
  const queryClient = createQueryClient({ retry: false });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, router, queryClient, path: () => router.state.location.pathname };
}

/** The open dialog, of either kind. */
export const openDialog = () =>
  document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
