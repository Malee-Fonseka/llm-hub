import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// The containers on the PC (SECURITY §12).

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const DIGEST = /:[\w.-]+@sha256:[0-9a-f]{64}$/;

it("every image from outside is pinned by digest", () => {
  const compose = [...read("infra/node/docker-compose.yml").matchAll(/^ +image: (\S+)/gm)]
    .map((m) => m[1])
    .filter((image) => image !== "llm-hub-connector:local"); // built here
  const dockerfile = [...read("apps/connector/Dockerfile").matchAll(/^FROM (\S+)/gm)].map(
    (m) => m[1],
  );
  expect([compose.length, dockerfile.length]).toEqual([3, 2]);
  for (const image of [...compose, ...dockerfile]) expect(image).toMatch(DIGEST);
  expect(new Set(dockerfile).size).toBe(1);
});

it("Ollama and the connector get the same number of requests at once", () => {
  const compose = read("infra/node/docker-compose.yml");
  const values = [...compose.matchAll(/^ +(?:OLLAMA_NUM_PARALLEL|PARALLEL_REQUESTS): (\S+)/gm)];
  expect(values.map((m) => m[1])).toEqual(["${PARALLEL_REQUESTS:-1}", "${PARALLEL_REQUESTS:-1}"]);
  expect(read("infra/node/.env.example")).toMatch(/^PARALLEL_REQUESTS=1$/m);
});

it("the history is kept in a volume that the connector may write to", () => {
  const compose = read("infra/node/docker-compose.yml");
  const dockerfile = read("apps/connector/Dockerfile");
  expect(compose).toMatch(/^ {4}read_only: true\n(?: {4}.*\n| {6}.*\n)*? {6}- history:\/data$/m);
  expect(compose).toMatch(/^ {4}name: llm-hub-history$/m);
  // A new volume belongs to root, unless the folder is in the image with another owner.
  expect(dockerfile).toMatch(/chown node:node \/data[^]*HISTORY_FILE=\/data\/[^]*\nUSER node\n/);
});

it("every published port is open to this PC only", () => {
  const compose = read("infra/node/docker-compose.yml");
  const ports = [...compose.matchAll(/^ {4}ports:\n((?: {6}.*\n)+)/gm)].flatMap((m) =>
    [...(m[1] ?? "").matchAll(/^ {6}- (\S+)/gm)].map((port) => port[1]),
  );
  // The long way to write a port would not be found here.
  expect(ports).toEqual([
    "127.0.0.1:${LOCAL_PORT:-8790}:${LOCAL_PORT:-8790}",
    "127.0.0.1:11434:11434",
  ]);
  expect(compose).not.toMatch(/network_mode|host_ip|published:/);
});

it("the local page has a container of its own, so a taken port does not stop the connector", () => {
  const service = (name: string) =>
    new RegExp(`^ {2}${name}:\\n(?:(?: {4}.*)?\\n)+`, "m").exec(
      read("infra/node/docker-compose.yml"),
    )?.[0];
  const connector = service("connector");
  expect(connector).toMatch(/^ {6}LOCAL_PORT: \$\{LOCAL_PORT:-8790\}$/m);
  expect(connector).toMatch(/^ {6}LOCAL_ADDRESS: 0\.0\.0\.0$/m);
  expect(connector).not.toMatch(/^ {4}ports:/m);
  const page = service("local-page");
  expect(page).toMatch(/^ {4}scale: \$\{LOCAL_PAGE:-1\}$/m);
  expect(page).toMatch(/TCP:connector:\$\{LOCAL_PORT:-8790\}$/m);
  expect(read("infra/node/.env.example")).toMatch(/^LOCAL_PAGE=1\nLOCAL_PORT=8790$/m);
});

it("every container runs without special rights", () => {
  const [, services = ""] = read("infra/node/docker-compose.yml").split(
    /^services:\n|^volumes:\n/m,
  );
  const each = services.split(/^ {2}(?=[\w-]+:\n)/m).filter((s) => s.trim() !== "");
  expect(each).toHaveLength(4);
  for (const service of each) {
    expect(service).toMatch(/^ {4}cap_drop: \[ALL\]$/m);
    expect(service).toMatch(/^ {6}- no-new-privileges:true$/m);
    expect(service).not.toMatch(/privileged|cap_add|docker\.sock/);
  }
});
