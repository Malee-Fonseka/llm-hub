import { QueryClientProvider } from "@tanstack/react-query";
import { configure, render } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router";
import { vi } from "vitest";
import { createQueryClient } from "@/lib/query-client";
import { routes } from "@/router";

// Pages are loaded on demand, and the first import can take over a second on a busy machine, which is
// the default wait of `findBy…` and `waitFor`.
configure({ asyncUtilTimeout: 4_000 });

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
