import { useMutation, useQueryClient } from "@tanstack/react-query";
import { NavLink, Outlet } from "react-router";
import { Main } from "@/components/main";
import { Button } from "@/components/ui/button";
import { setMe } from "@/hooks/use-me";
import { authApi } from "@/lib/api";
import { CONTENT_ID, focusContent } from "@/lib/focus";

export const NAV_ITEMS = [
  { to: "/", label: "Dashboard" },
  { to: "/apps", label: "Apps" },
  { to: "/models", label: "Models" },
  { to: "/logs", label: "Logs" },
  { to: "/chat", label: "Chat" },
  { to: "/settings", label: "Settings" },
] as const;

export function AppLayout({ username }: { username: string }) {
  const queryClient = useQueryClient();
  const logout = useMutation({
    mutationFn: authApi.logout,
    onSettled: () => {
      // Whatever the answer, the user is logged out here. The guard then sends the browser to
      // /login and forgets the session's cached data.
      setMe(queryClient, null);
    },
  });

  return (
    <div className="min-h-svh bg-background text-foreground">
      <a
        href={`#${CONTENT_ID}`}
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:shadow-md"
        onClick={(event) => {
          event.preventDefault(); // the address stays as it is
          focusContent();
        }}
      >
        Skip to content
      </a>
      <header className="border-b">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-3 px-6 py-4">
          <NavLink to="/" className="text-lg font-semibold tracking-tight">
            llm-hub
          </NavLink>
          <nav
            aria-label="Main"
            className="order-last flex w-full flex-wrap gap-1 md:order-none md:w-auto"
          >
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === "/"}
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-sm transition-colors ${
                    isActive
                      ? "bg-muted font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3">
            <span className="text-sm text-muted-foreground">{username}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={logout.isPending}
              onClick={() => {
                logout.mutate();
              }}
            >
              Log out
            </Button>
          </div>
        </div>
      </header>
      <Main className="mx-auto max-w-5xl px-6 py-10">
        <Outlet />
      </Main>
    </div>
  );
}
