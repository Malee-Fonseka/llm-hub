import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/lib/api";
import { FULL, PENDING_ENROLL, PENDING_VERIFY, apiError, fakeApi, json, meAs } from "./fake-api";
import { renderAt } from "./render";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const type = (label: RegExp | string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

describe("guards", () => {
  it.each<[string, Me | null, string]>([
    ["logged out", null, "/login"],
    ["password only, no TOTP yet", PENDING_ENROLL, "/login/enroll"],
    ["password only, TOTP on", PENDING_VERIFY, "/login/verify"],
    ["full session", FULL, "/settings"],
  ])("sends %s from /settings to %s", async (_label, me, expected) => {
    fakeApi({ "GET /api/auth/me": meAs(me) });
    const view = renderAt("/settings");
    await waitFor(() => {
      expect(view.path()).toBe(expected);
    });
  });

  it.each<[string, Me | null, string]>([
    ["/login", FULL, "/"],
    ["/login/verify", null, "/login"],
    ["/login/enroll", PENDING_VERIFY, "/login/verify"],
    ["/login", PENDING_ENROLL, "/login/enroll"],
  ])("keeps the login steps in order: %s", async (start, me, expected) => {
    fakeApi({ "GET /api/auth/me": meAs(me) });
    const view = renderAt(start);
    await waitFor(() => {
      expect(view.path()).toBe(expected);
    });
  });

  it("shows a retry when the server cannot be reached", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    renderAt("/");
    expect(await screen.findByText("The server could not be reached.")).toBeDefined();
  });
});

describe("login and verify", () => {
  it("logs in with password, then a TOTP code, and lands on the dashboard", async () => {
    const api = fakeApi({
      "GET /api/auth/me": meAs(null),
      "POST /api/auth/login": () => json({ mfaRequired: true, enrollmentRequired: false }),
      "POST /api/auth/totp/verify": () => json({ mfaPassed: true }),
    });
    const view = renderAt("/login");
    await screen.findByLabelText("Username");
    type("Username", " owner ");
    type("Password", "a-long-enough-password");
    fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
    await waitFor(() => {
      expect(view.path()).toBe("/login/verify");
    });
    expect(api.called("POST /api/auth/login")[0]?.body).toEqual({
      username: "owner",
      password: "a-long-enough-password",
    });

    type("Code", "12a3456");
    expect(screen.getByLabelText<HTMLInputElement>("Code").value).toBe("123456");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(view.path()).toBe("/");
    });
    expect(api.called("POST /api/auth/totp/verify")[0]?.body).toEqual({ code: "123456" });
    expect(await screen.findByRole("navigation", { name: "Main" })).toBeDefined();
  });

  it("verifies with a recovery code", async () => {
    const api = fakeApi({
      "GET /api/auth/me": meAs(PENDING_VERIFY),
      "POST /api/auth/totp/verify": () => json({ mfaPassed: true }),
    });
    const view = renderAt("/login/verify");
    fireEvent.click(await screen.findByRole("button", { name: "Use a recovery code" }));
    type("Recovery code", "abcde-fghij");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => {
      expect(view.path()).toBe("/");
    });
    expect(api.called("POST /api/auth/totp/verify")[0]?.body).toEqual({
      recoveryCode: "abcde-fghij",
    });
  });

  it("shows wrong-password and lockout messages", async () => {
    let answer = apiError(401, "invalid_credentials");
    fakeApi({ "GET /api/auth/me": meAs(null), "POST /api/auth/login": () => answer });
    const view = renderAt("/login");
    await screen.findByLabelText("Username");
    type("Username", "owner");
    type("Password", "wrong");
    fireEvent.click(await screen.findByRole("button", { name: "Log in" }));
    expect(await screen.findByText("That did not match. Check it and try again.")).toBeDefined();
    answer = apiError(429, "locked_out", { "Retry-After": "61" });
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    expect(await screen.findByText("Too many failed attempts. Try again in 2 min.")).toBeDefined();
    expect(view.path()).toBe("/login");
  });
});

describe("enrollment", () => {
  const codes = [
    "aaaaa-bbbbb",
    "ccccc-ddddd",
    "eeeee-fffff",
    "ggggg-hhhhh",
    "iiiii-jjjjj",
    "kkkkk-lllll",
    "mmmmm-nnnnn",
    "ooooo-ppppp",
  ];
  const handlers = () => ({
    "GET /api/auth/me": meAs(PENDING_ENROLL),
    "POST /api/auth/totp/enroll": () =>
      json({
        otpauthUrl:
          "otpauth://totp/llm-hub:owner?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=llm-hub",
        secretBase32: "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP",
      }),
    "POST /api/auth/totp/enroll/confirm": () => json({ recoveryCodes: codes }),
  });

  async function reachCodes() {
    const api = fakeApi(handlers());
    const view = renderAt("/login/enroll");
    fireEvent.click(await screen.findByRole("button", { name: "Set up authenticator" }));
    const img = await screen.findByAltText("QR code for your authenticator app");
    expect(img.getAttribute("src")).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    expect(screen.getByTestId("totp-secret").textContent).toBe(
      "JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP",
    );
    type("Code", "654321");
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor sign-in" }));
    await screen.findByRole("list", { name: "Recovery codes" });
    expect(api.called("POST /api/auth/totp/enroll/confirm")[0]?.body).toEqual({ code: "654321" });
    return view;
  }

  it("shows the codes once and continues only after 'I saved them'", async () => {
    const view = await reachCodes();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(codes);
    const next = screen.getByRole("button", { name: "Continue" });
    expect((next as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "I saved them somewhere safe" }));
    expect((next as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(next);
    await waitFor(() => {
      expect(view.path()).toBe("/");
    });
    expect(screen.queryByText(codes[0] ?? "")).toBeNull();
  });

  it("keeps the codes nowhere after leaving the page", async () => {
    const view = await reachCodes();
    await view.router.navigate("/settings");
    await screen.findByRole("button", { name: "Set up authenticator" });
    expect(view.path()).toBe("/login/enroll");
    expect(screen.queryByText(codes[0] ?? "")).toBeNull();
    const cached = JSON.stringify(
      view.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    );
    const mutations = JSON.stringify(
      view.queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.data),
    );
    for (const secret of ["aaaaa", "JBSWY3DP"]) {
      expect(cached).not.toContain(secret);
      expect(mutations).not.toContain(secret);
    }
    expect(sessionStorage.length + localStorage.length).toBe(0);
  });
});
