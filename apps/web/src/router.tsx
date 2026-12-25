import { Navigate, type RouteObject } from "react-router";
import { Loading } from "@/components/status";
import { LoginPage } from "@/routes/auth/login";
import { VerifyPage } from "@/routes/auth/verify";
import { NotFoundPage } from "@/routes/not-found";
import { RequireFullSession } from "@/routes/require-full-session";
import { Root, titled } from "@/routes/root";
import { AppError, RouteError } from "@/routes/route-error";

/**
 * Route table (React Router data mode). Shared by the browser router and the tests. The login
 * steps choose themselves by the session's state; everything else needs a full session (the
 * Worker enforces the same rule on /api, task 2.5). Pages with `lazy` are scripts of their own,
 * loaded when they are opened. A chat's title is not in the tab's title: it would stay in the
 * browser's history.
 */
export const routes: RouteObject[] = [
  {
    Component: Root,
    // For the pages without a layout, and for the layout itself.
    ErrorBoundary: AppError,
    children: [
      { path: "/login", ...titled("Log in"), Component: LoginPage },
      {
        path: "/login/enroll",
        ...titled("Set up two-factor sign-in"),
        HydrateFallback: Loading,
        lazy: async () => ({ Component: (await import("@/routes/auth/enroll")).EnrollPage }),
      },
      { path: "/login/verify", ...titled("Two-factor check"), Component: VerifyPage },
      {
        path: "/",
        Component: RequireFullSession,
        HydrateFallback: Loading,
        children: [
          {
            // Inside the layout, so the navigation still works when one page fails.
            ErrorBoundary: RouteError,
            children: [
              {
                index: true,
                ...titled("Dashboard"),
                lazy: async () => ({
                  Component: (await import("@/routes/dashboard")).DashboardPage,
                }),
              },
              {
                path: "apps",
                ...titled("Applications"),
                lazy: async () => ({ Component: (await import("@/routes/apps/list")).AppsPage }),
              },
              {
                path: "apps/:appId",
                ...titled("Application"),
                lazy: async () => ({
                  Component: (await import("@/routes/apps/detail")).AppDetailPage,
                }),
              },
              {
                path: "models",
                ...titled("Models"),
                lazy: async () => ({ Component: (await import("@/routes/models")).ModelsPage }),
              },
              {
                path: "logs",
                ...titled("Logs"),
                lazy: async () => ({
                  Component: (await import("@/routes/logs/layout")).LogsLayout,
                }),
                children: [
                  {
                    index: true,
                    lazy: async () => ({
                      Component: (await import("@/routes/logs/requests")).RequestLogPage,
                    }),
                  },
                  {
                    path: "security",
                    ...titled("Security log"),
                    lazy: async () => ({
                      Component: (await import("@/routes/logs/audit")).SecurityLogPage,
                    }),
                  },
                  {
                    path: "changes",
                    ...titled("Changes log"),
                    lazy: async () => ({
                      Component: (await import("@/routes/logs/audit")).ChangesLogPage,
                    }),
                  },
                  {
                    path: "pc",
                    ...titled("PC log"),
                    lazy: async () => ({
                      Component: (await import("@/routes/logs/audit")).PcLogPage,
                    }),
                  },
                  // One list until version 2.
                  { path: "audit", element: <Navigate to="/logs/security" replace /> },
                ],
              },
              {
                // One page for both: it stays open when a new chat gets its address.
                path: "chat/:chatId?",
                ...titled("Chat"),
                lazy: async () => ({ Component: (await import("@/routes/chat")).ChatPage }),
              },
              {
                path: "settings",
                ...titled("Settings"),
                lazy: async () => ({ Component: (await import("@/routes/settings")).SettingsPage }),
              },
              { path: "*", ...titled("Page not found"), Component: NotFoundPage },
            ],
          },
        ],
      },
    ],
  },
];
