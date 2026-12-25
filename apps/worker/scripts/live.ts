import { SECURITY_HEADERS } from "../src/lib/security-headers.js";

const TIMEOUT_MS = 10_000;
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

export interface LiveCheck {
  /** The site, for example `https://llm-hub.<account>.workers.dev`. */
  readonly site: URL;
  /** The page as it was built. Given after a deployment, so that the old version does not pass. */
  readonly builtPage?: string;
  readonly fetch?: typeof fetch;
}

/** The address of the site. Throws when it is not one. */
export function siteUrl(text: string): URL {
  const site = new URL(text);
  if (site.protocol !== "https:" && !(site.protocol === "http:" && LOCAL.has(site.hostname))) {
    throw new Error("The address must start with https://");
  }
  if (site.href !== `${site.origin}/`) throw new Error("Give the address without a path");
  return site;
}

/**
 * Looks at the site from outside, without logging in, and returns what is wrong. It only reads, and
 * its messages have no content of an answer.
 */
export async function checkLive({ site, builtPage, fetch: get = fetch }: LiveCheck) {
  const problems: string[] = [];
  /** `more` adds what else is wrong with an answer that has the right status. */
  const check = async (
    target: string | URL,
    status: number,
    more: (response: Response, body: string) => readonly string[] = () => [],
  ): Promise<string> => {
    const url = new URL(target, site);
    const name = url.protocol === site.protocol ? url.pathname : url.href;
    try {
      const response = await get(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const body = await response.text();
      if (response.status !== status) {
        problems.push(`${name}: status ${String(response.status)}, not ${String(status)}`);
        return "";
      }
      problems.push(...more(response, body).map((problem) => `${name}: ${problem}`));
      return body;
    } catch (error) {
      const { name: kind } = error instanceof Error ? error : { name: "Error" };
      problems.push(`${name}: no answer (${kind})`);
      return "";
    }
  };

  await check("/health", 200, (response, body) => [
    ...wrongHeaders(response, SECURITY_HEADERS),
    ...(body === '{"status":"ok"}' ? [] : ["not the expected answer"]),
  ]);

  const page = await check("/", 200, (response, body) => [
    ...wrongHeaders(response, SECURITY_HEADERS),
    ...(body.includes('<div id="root">') ? [] : ["not the app's page"]),
    ...(builtPage === undefined || body === builtPage ? [] : ["not the version that was built"]),
  ]);
  const script = /<script[^>]* src="(\/assets\/[^"]+\.js)"/.exec(page)?.[1];
  if (script !== undefined) {
    // A missing file would be answered with the page itself.
    await check(script, 200, (response) =>
      wrongHeaders(response, { "Content-Type": /javascript/ }),
    );
  } else if (page !== "") problems.push("/: the page loads no script");
  await check("/login", 200, (_, body) => (body === page ? [] : ["not the app's page"]));

  // Without a login or a key. 500 here means that a secret of the Worker is missing.
  const closed = { ...SECURITY_HEADERS, "Cache-Control": "no-store" };
  for (const path of ["/api/auth/me", "/v1/models"]) {
    await check(path, 401, (response) => wrongHeaders(response, closed));
  }

  if (site.protocol === "https:") {
    await check(`http://${site.host}/api/auth/me`, 403, (_, body) =>
      body.includes('"https_required"') ? [] : ["refused for another reason"],
    );
  }
  return problems;
}

function wrongHeaders(
  { headers }: Response,
  expected: Readonly<Record<string, string | RegExp>>,
): string[] {
  return Object.entries(expected)
    .filter(([name, value]) => {
      const actual = headers.get(name);
      return typeof value === "string" ? actual !== value : !value.test(actual ?? "");
    })
    .map(([name]) => `the header ${name} is missing or different`);
}
