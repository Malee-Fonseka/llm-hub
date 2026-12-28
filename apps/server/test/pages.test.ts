import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isAppPath, Pages } from "../src/pages.js";
import { newFile, WEB } from "./site.js";

const pages = new Pages(WEB);
const text = (path: string) => pages.answer("GET", path, null).text();
const repository = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url).href), "utf8");

describe("the web app", () => {
  it("has its files, and one page for all other addresses", async () => {
    expect(await text("/assets/app.js")).toBe("start();");
    for (const path of ["/", "/index.html", "/chat/1", "/api", "/_headers", "/assets"]) {
      expect(await text(path)).toBe("<title>llm-hub</title>");
    }
  });

  it.each(["/../secret.txt", "/..%2fsecret.txt", "/assets/../../secret.txt", "/..\\secret.txt"])(
    "never shows another file: %s",
    async (path) => {
      expect(await text(path)).toBe("<title>llm-hub</title>");
    },
  );

  it("sends the headers that Cloudflare sends", () => {
    const { headers } = pages.answer("GET", "/assets/app.js", null);
    const wanted = repository("web/public/_headers").matchAll(/^ {2}([\w-]+): (.+)$/gm);
    const list = [...wanted].map(([, name = "", value]) => [name, value] as const);
    expect(list).toHaveLength(5);
    for (const [name, value] of list) expect(headers.get(name)).toBe(value);
    expect(headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
  });

  it("does not send again what the browser has", () => {
    const etag = pages.answer("GET", "/", null).headers.get("etag") ?? "";
    for (const known of [etag, `W/${etag}`, `"other", ${etag}`]) {
      expect(pages.answer("GET", "/", known)).toMatchObject({ status: 304, body: null });
    }
    expect(pages.answer("GET", "/assets/app.js", etag).status).toBe(200);
  });

  it("can only be read", () => {
    const head = pages.answer("HEAD", "/assets/app.js", null);
    expect(head).toMatchObject({ status: 200, body: null });
    expect(head.headers.get("content-length")).toBe("8");
    expect(pages.answer("POST", "/", null).status).toBe(405);
  });

  it("must be there at the start", () => {
    expect(() => new Pages(newFile())).toThrow();
  });
});

it("the app answers the same paths as on Cloudflare", () => {
  const [, list = ""] =
    /"run_worker_first": \[(.*)\]/.exec(repository("worker/wrangler.jsonc")) ?? [];
  const patterns = list.split(",").map((part) => part.trim().replaceAll('"', ""));
  expect(patterns).toHaveLength(4);
  for (const pattern of patterns) expect(isAppPath(pattern.replaceAll("*", "x"))).toBe(true);
  for (const path of ["/", "/api", "/apix", "/healthy", "/x/api/"])
    expect(isAppPath(path)).toBe(false);
});
