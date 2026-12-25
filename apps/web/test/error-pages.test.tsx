import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FULL, PENDING_ENROLL, fakeApi, json, meAs } from "./fake-api";
import { renderAt } from "./render";

// After a deployment the scripts of the old version are gone, so opening a page can fail.

const gone = vi.hoisted(
  () => () => Promise.reject(new TypeError("Failed to fetch dynamically imported module")),
);
vi.mock("@/routes/auth/enroll", gone);
vi.mock("@/routes/settings", gone);
const layout = vi.hoisted(() => ({ crashes: false }));
vi.mock("@/routes/app-layout", async (original) => {
  const { AppLayout } = await original<typeof import("@/routes/app-layout")>();
  return {
    AppLayout: (props: { username: string }) => {
      if (layout.crashes) throw new Error("SECRET-DETAIL");
      return <AppLayout {...props} />;
    },
  };
});

afterEach(() => {
  layout.crashes = false;
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const open = async (path: string) => {
  vi.spyOn(console, "error").mockImplementation(() => undefined); // React Router reports it there
  renderAt(path);
  const main = await screen.findByRole("main");
  expect(await within(main).findByRole("heading", { level: 1 })).toHaveProperty(
    "textContent",
    "Something went wrong",
  );
  expect(within(main).getByRole("alert").textContent).toBe(
    "This page could not be shown. The app may have been updated.",
  );
  expect(within(main).getByRole("button", { name: "Reload" })).toBeDefined();
  expect(document.body.textContent).not.toMatch(/Unexpected|Failed to fetch|SECRET/);
};

describe("a page that cannot be shown", () => {
  it("says so on a login page", async () => {
    fakeApi({ "GET /api/auth/me": meAs(PENDING_ENROLL) });
    await open("/login/enroll");
  });

  it("says so inside the layout, which goes on working", async () => {
    fakeApi({ "GET /api/auth/me": meAs(FULL) });
    await open("/settings");
    expect(screen.getByRole("navigation", { name: "Main" })).toBeDefined();
  });

  it("says so when the layout itself fails", async () => {
    layout.crashes = true;
    fakeApi({ "GET /api/auth/me": () => json(FULL) });
    await open("/apps");
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
  });
});
