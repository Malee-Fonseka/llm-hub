import { describe, expect, it } from "vitest";
import { apiKeys } from "../src/db/schema.js";
import { errorText } from "../src/log.js";
import { db } from "./db-helpers.js";

describe("errorText", () => {
  it("keeps the database's reason and drops the values of a failed query", async () => {
    const error: unknown = await db()
      .insert(apiKeys)
      .values({
        id: "k",
        appId: "no-such-app",
        name: "private label",
        keyId: "ABCDEFGH1234",
        secretHmac: "SECRET-HMAC",
        last4: "wxyz",
        createdAt: 1,
      })
      .catch((e: unknown) => e);
    expect((error as Error).message).toContain("SECRET-HMAC"); // why errorText exists
    const text = errorText(error, 5000);
    expect(text).toContain("FOREIGN KEY constraint failed");
    expect(text).toContain("Failed query: insert into");
    expect(text).not.toContain("SECRET-HMAC");
    expect(text).not.toContain("private label");
  });

  it("truncates other errors and never prints a non-error", () => {
    expect(errorText(new Error("x".repeat(400)))).toHaveLength(300);
    expect(errorText("a thrown string")).toBe("unknown");
  });
});
