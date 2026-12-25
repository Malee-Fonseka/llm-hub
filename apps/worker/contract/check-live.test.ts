import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkLive, siteUrl } from "../scripts/live.js";
import { startWorker } from "./harness.js";

// `pnpm check:live` against the real Worker. The tests run before the web app is built, so the pages
// come from here, with the headers that Cloudflare takes from `_headers`.

const PAGE = '<html><div id="root"></div><script type="module" src="/assets/index-a1.js"></script>';
const SITE = siteUrl("https://llm-hub.example.workers.dev");

const pageHeaders = Object.fromEntries(
  [
    ...readFileSync(
      fileURLToPath(new URL("../../web/public/_headers", import.meta.url).href),
      "utf8",
    )
      // Every line of the only block, `/*`.
      .matchAll(/^ {2}([\w-]+): (.+?)\r?$/gm),
  ].map(([, name = "", value = ""]) => [name, value]),
);

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
}, 60_000);
afterAll(() => worker.close());

type Change = (url: URL, response: Response) => Response | Promise<Response>;

/** The site as the internet sees it; `change` breaks an answer. */
const site =
  (change: Change = (_, response) => response): typeof fetch =>
  async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const page = (body: string, type: string) =>
      new Response(body, { headers: { ...pageHeaders, "Content-Type": type } });
    // The Worker lets local addresses in, so it cannot refuse this one here (node.test.ts).
    if (url.protocol === "http:") {
      return change(url, Response.json({ error: { code: "https_required" } }, { status: 403 }));
    }
    const answer = /^\/(api|v1|health)/.test(url.pathname)
      ? await fetch(new URL(url.pathname, worker.url), init)
      : url.pathname === "/assets/index-a1.js"
        ? page("1", "text/javascript")
        : page(PAGE, "text/html");
    return change(url, answer);
  };
const problemsWith = (change?: Change, builtPage?: string) =>
  checkLive({
    site: SITE,
    fetch: site(change),
    ...(builtPage === undefined ? {} : { builtPage }),
  });

const without = (header: string, response: Response) => {
  const headers = new Headers(response.headers);
  headers.delete(header);
  return new Response(response.body, { status: response.status, headers });
};
const at =
  (path: string, change: (response: Response) => Response): Change =>
  (url, response) =>
    url.protocol === "https:" && url.pathname === path ? change(response) : response;

describe("check:live", () => {
  it("finds nothing wrong with a working site", async () => {
    expect(Object.keys(pageHeaders)).toHaveLength(5);
    expect(await problemsWith()).toEqual([]);
    expect(await problemsWith(undefined, PAGE)).toEqual([]);
  });

  it("notices that the old version is still there", async () => {
    expect(await problemsWith(undefined, `${PAGE} `)).toEqual([
      "/: not the version that was built",
    ]);
  });

  it.each(["/health", "/", "/api/auth/me", "/v1/models"])(
    "notices a missing header on %s",
    async (path) => {
      const change = at(path, (response) => without("Content-Security-Policy", response));
      expect(await problemsWith(change)).toEqual([
        `${path}: the header Content-Security-Policy is missing or different`,
      ]);
    },
  );

  it("notices answers that a cache could keep", async () => {
    const change = at("/v1/models", (response) => without("Cache-Control", response));
    expect(await problemsWith(change)).toEqual([
      "/v1/models: the header Cache-Control is missing or different",
    ]);
  });

  it("notices a script that is not there", async () => {
    const change = at(
      "/assets/index-a1.js",
      () => new Response(PAGE, { headers: { "Content-Type": "text/html" } }),
    );
    expect(await problemsWith(change)).toEqual([
      "/assets/index-a1.js: the header Content-Type is missing or different",
    ]);
  });

  it.each([
    ["/health", 500, 200],
    ["/login", 404, 200],
    ["/api/auth/me", 200, 401],
    ["/v1/models", 500, 401],
  ])("notices a wrong status, without showing the answer: %s", async (path, status, expected) => {
    const change = at(path, () => new Response("ANSWER-TEXT", { status }));
    expect(await problemsWith(change)).toEqual([
      `${path}: status ${String(status)}, not ${String(expected)}`,
    ]);
  });

  it("notices when another address does not show the app", async () => {
    const change = at("/login", () => new Response("other", { status: 200 }));
    expect(await problemsWith(change)).toEqual(["/login: not the app's page"]);
  });

  it("notices that plain http is let in", async () => {
    const change: Change = (url, response) =>
      url.protocol === "http:" ? new Response("", { status: 401 }) : response;
    expect(await problemsWith(change)).toEqual([
      "http://llm-hub.example.workers.dev/api/auth/me: status 401, not 403",
    ]);
  });

  it("says so when nothing answers", async () => {
    const problems = await problemsWith(() => {
      throw new TypeError("fetch failed: ANSWER-TEXT");
    });
    expect(problems).toContain("/health: no answer (TypeError)");
    expect(problems.join()).not.toContain("ANSWER-TEXT");
  });

  it("takes only the address of a site", () => {
    expect(siteUrl("http://localhost:8787").origin).toBe("http://localhost:8787");
    for (const wrong of ["llm-hub.example", "http://llm-hub.example", "https://a.example/login"]) {
      expect(() => siteUrl(wrong), wrong).toThrow();
    }
  });
});
