import { expect, it } from "vitest";
import { readText } from "../src/lib/read-text.js";

/** A body of 100 pieces of 1,000 bytes, that counts how many were asked for. */
function pieces() {
  const read = { count: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (read.count === 100) {
        controller.close();
        return;
      }
      read.count += 1;
      controller.enqueue(new Uint8Array(1_000).fill(97));
    },
    cancel() {
      read.cancelled = true;
    },
  });
  return { read, request: new Request("https://x.test", { method: "POST", body }) };
}

it("stops at the limit, not at the end", async () => {
  const { read, request } = pieces();
  expect(await readText(request, 5_000)).toBeUndefined();
  expect(read.cancelled).toBe(true);
  expect(read.count).toBeLessThan(10);
});

it("reads a body up to the limit, with characters cut in two by the pieces", async () => {
  expect(await readText(pieces().request, 100_000)).toBe("a".repeat(100_000));
  const post = (body: BodyInit | null) => new Request("https://x.test", { method: "POST", body });
  expect(await readText(post("é€😀"), 9)).toBe("é€😀");
  expect(await readText(post("é€😀"), 8)).toBeUndefined();
  expect(await readText(post(null), 0)).toBe("");
});
