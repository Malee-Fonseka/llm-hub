import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { InvalidEnvError, checkEnv, parseEnv } from "../src/env.js";

describe("parseEnv", () => {
  it("accepts the bindings from wrangler.jsonc", () => {
    expect(() => parseEnv(env)).not.toThrow();
  });

  it("names every missing binding, without values", () => {
    const broken = { DB: env.DB, NODE_HUB: "not a namespace" };
    let caught: unknown;
    try {
      parseEnv(broken);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidEnvError);
    const issues = (caught as InvalidEnvError).issues.join("\n");
    expect(issues).toContain("NODE_HUB");
    expect(issues).toContain("ASSETS");
    expect(issues).not.toContain("not a namespace");
  });

  it("ignores the removed DEV_TOKEN, so a leftover secret cannot stop the Worker (task 3.8)", () => {
    for (const value of ["", "short", "x".repeat(40)]) {
      expect(parseEnv({ ...env, DEV_TOKEN: value })).not.toHaveProperty("DEV_TOKEN");
    }
  });

  it("rejects a non-object env", () => {
    expect(() => parseEnv(undefined)).toThrow(InvalidEnvError);
  });
});

describe("checkEnv", () => {
  it("keeps failing for the same broken env (cached result)", () => {
    const broken = {};
    expect(() => checkEnv(broken)).toThrow(InvalidEnvError);
    expect(() => checkEnv(broken)).toThrow(InvalidEnvError);
  });
});

describe("app with invalid configuration", () => {
  it("fails closed with 500 internal", async () => {
    const res = await createApp().request("/health", {}, { DB: env.DB });
    expect(res.status).toBe(500);
    expect(await res.json()).toStrictEqual({
      error: { code: "internal", message: "Internal server error" },
    });
  });
});
