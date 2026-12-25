import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FULL, apiError, fakeApi, json, meAs } from "./fake-api";
import { renderAt } from "./render";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

describe("app layout", () => {
  it("shows the six sections and the user", async () => {
    fakeApi({ "GET /api/auth/me": meAs(FULL) });
    renderAt("/settings");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Dashboard", "Apps", "Models", "Logs", "Chat", "Settings"]);
    expect(screen.getByText("owner")).toBeDefined();
  });

  it("logs out, forgets cached data and goes to /login", async () => {
    const api = fakeApi({
      "GET /api/auth/me": meAs(FULL),
      "GET /api/aliases": () => json({ items: [] }),
      "GET /api/models": () => json({ online: true, items: [] }),
      "GET /api/ops": () => json({ items: [] }),
      "POST /api/auth/logout": () => new Response(null, { status: 204 }),
    });
    const view = renderAt("/models");
    await screen.findByRole("heading", { name: "Models" });
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    await waitFor(() => {
      expect(view.path()).toBe("/login");
    });
    expect(api.called("POST /api/auth/logout")).toHaveLength(1);
    expect(view.queryClient.getQueryData(["models"])).toBeUndefined();
    expect(view.queryClient.getQueryData(["auth", "me"])).toBeNull();
  });

  it("goes to /login when any call finds the session gone", async () => {
    fakeApi({
      "GET /api/auth/me": meAs(FULL),
      "POST /api/auth/sessions/revoke-others": () => apiError(401, "unauthenticated"),
    });
    const view = renderAt("/settings");
    fireEvent.click(await screen.findByRole("button", { name: "Sign out other sessions" }));
    await waitFor(() => {
      expect(view.path()).toBe("/login");
    });
  });

  it("shows the 404 page inside the layout", async () => {
    fakeApi({ "GET /api/auth/me": meAs(FULL) });
    renderAt("/no/such/page");
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeDefined();
    expect(screen.getByRole("navigation", { name: "Main" })).toBeDefined();
  });
});

describe("settings", () => {
  it("checks the new password before sending it", async () => {
    const api = fakeApi({ "GET /api/auth/me": meAs(FULL) });
    renderAt("/settings");
    await screen.findByRole("heading", { name: "Settings" });
    type("Current password", "the-current-password");
    type("New password", "too-short");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByText("Use at least 16 characters.")).toBeDefined();
    type("New password", "a-brand-new-password-1");
    type("New password again", "a-brand-new-password-2");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByText("The two new passwords do not match.")).toBeDefined();
    type("New password", "the-current-password");
    type("New password again", "the-current-password");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByText("The new password must differ from the current one.")).toBeDefined();
    expect(api.called("POST /api/auth/password")).toHaveLength(0);
  });

  it("changes the password, or explains a wrong current one", async () => {
    let answer = apiError(401, "invalid_credentials");
    const api = fakeApi({
      "GET /api/auth/me": meAs(FULL),
      "POST /api/auth/password": () => answer,
    });
    renderAt("/settings");
    await screen.findByRole("heading", { name: "Settings" });
    type("Current password", "the-current-password");
    type("New password", "a-brand-new-password-1");
    type("New password again", "a-brand-new-password-1");
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("That did not match. Check it and try again.")).toBeDefined();
    answer = json({ revokedSessions: 2 });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByText("Password changed. 2 other sessions signed out.")).toBeDefined();
    expect(api.called("POST /api/auth/password")[1]?.body).toEqual({
      currentPassword: "the-current-password",
      newPassword: "a-brand-new-password-1",
    });
    expect(screen.getByLabelText<HTMLInputElement>("Current password").value).toBe("");
  });

  it("signs out other sessions and shows how many", async () => {
    fakeApi({
      "GET /api/auth/me": meAs(FULL),
      "POST /api/auth/sessions/revoke-others": () => json({ revokedSessions: 1 }),
    });
    renderAt("/settings");
    fireEvent.click(await screen.findByRole("button", { name: "Sign out other sessions" }));
    expect(await screen.findByText("1 other session signed out.")).toBeDefined();
  });
});
