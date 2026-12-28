import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The files that start the container path (SECURITY §8, §12). `test/image/` starts them.

const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8").replaceAll("\r", "");
const compose = read("infra/server/docker-compose.yml");
const service = (name: string) =>
  new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\n)+)`, "m").exec(compose)?.[1] ?? "";
const settings = (text: string) => text.replace(/^\s*#.*$/gm, "");
const DIGEST = /:[\w.-]+@sha256:[0-9a-f]{64}$/;

it("every image from outside is pinned by digest, and Node is the connector's", () => {
  const images = (path: string) =>
    [...read(path).matchAll(/^FROM (?:--platform=\S+ )?(\S+)/gm)].map((m) => m[1]);
  const [node, ...others] = images("apps/server/Dockerfile");
  expect(node).toMatch(DIGEST);
  expect(others).toEqual([node]);
  expect(images("apps/connector/Dockerfile")).toEqual([node, node]);
  expect(/^ +image: (\S+)/m.exec(service("caddy"))?.[1]).toMatch(DIGEST);
});

it("only Caddy can be reached from outside, on 80 and 443", () => {
  expect(settings(service("app"))).not.toMatch(/ports:|network_mode|outside/);
  expect(service("app")).toContain("networks: [inside]\n");
  expect(compose).toMatch(/^ {2}inside:\n {4}internal: true\n/m);
  const ports = /^ {4}ports:\n((?: {6}.*\n)+)/m.exec(service("caddy"))?.[1] ?? "";
  // With `80:80` it would also listen on IPv6, where Docker hides the visitor's address.
  expect([...ports.matchAll(/^ {6}- (\S+)/gm)].map((m) => m[1])).toEqual([
    "0.0.0.0:80:80",
    "0.0.0.0:443:443",
  ]);
});

it.each(["app", "caddy"])("%s has no rights that it does not need", (name) => {
  const text = service(name);
  expect(text).toContain("read_only: true\n");
  expect(text).toContain("cap_drop: [ALL]\n");
  expect(text).toContain("- no-new-privileges:true\n");
  expect(/cap_add: .*/.exec(text)?.[0]).toBe(
    name === "caddy" ? "cap_add: [NET_BIND_SERVICE]" : undefined,
  );
});

it("the server is not root, and may write to its volumes only", () => {
  const dockerfile = read("apps/server/Dockerfile");
  expect(dockerfile).toMatch(/\nUSER node\nCMD \["node", "dist\/main\.cjs"\]\n$/);
  expect(dockerfile).toMatch(/COPY --from=build --chown=node:node \/volumes\/ \/\n/);
  expect(dockerfile).toMatch(/COPY --from=build --chown=root:root .* dist\n/);
});

it("the proxy believes no visitor, and lets a model stop when its client leaves", () => {
  const caddyfile = settings(read("infra/server/Caddyfile"));
  expect(caddyfile).not.toMatch(/trusted_proxies|flush_interval|header_up/);
  expect(caddyfile).toContain("admin off");
});
